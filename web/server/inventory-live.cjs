'use strict';
// Items added to or taken from a connected player while the game runs, without a restart.
// Checked on the running game, build 27247824, with one player online:
//   count   BP_GetItemClassAmount on the inventory of the player; remove  BP_RemoveItem on the inventory; add  AddItem on the CHARACTER.
//   AddItem is all or nothing and never says so: when the whole amount does not fit, nothing enters and the answer is the same. So the
//   amount is counted again after every call, and an amount that did not enter is tried again in halves, down to one.
//   An item nobody carries is not in the memory of the server: its class is loaded first, otherwise adding it does nothing.
// ServerAddItem, DebugAddItems and BP_DebugAddItem are refused by the game or do nothing: never used.
// Only the calls of ALLOWED are sent, one at a time through the queue of the live reader.

const PAWN = /^\/Game\/Chimera\/Maps\/ChimeraMain\/ChimeraMain\.ChimeraMain:PersistentLevel\.BP_PlayerCharacter_C_\d+$/;
// Plain items only: materials, food, ammunition. Weapons, their mods and the L.E.M. modules were never tried live: they go through the save.
const PLAIN = /^\/Game\/Chimera\/(?:Items|Weapons\/AmmoTypes)\/([\w-]+)\.\1_C$/;
const KISMET = '/Script/Engine.Default__KismetSystemLibrary';
const INVENTORY = '.InventoryComponent';
const MAX_AMOUNT = 10000, MAX_CHANGES = 128;
const ALLOWED = (objectPath, fn) => (objectPath === KISMET && fn === 'LoadClassAsset_Blocking')
  || (PAWN.test(objectPath) && fn === 'AddItem')
  || (objectPath.endsWith(INVENTORY) && PAWN.test(objectPath.slice(0, -INVENTORY.length)) && (fn === 'BP_GetItemClassAmount' || fn === 'BP_RemoveItem'));

class InventoryLiveError extends Error { constructor(code) { super(code); this.code = code; } }

/** Default object of a class: /Game/.../I_X.I_X_C -> /Game/.../I_X.Default__I_X_C. */
const defaultObject = (cls) => cls.replace(/\.(?=[^.]+$)/, '.Default__');
const isPlain = (cls) => typeof cls === 'string' && PLAIN.test(cls);

/**
 * What a change of cells means in amounts: [{item, add} | {item, remove}], or null when it is more than amounts (an item that leaves a
 * cell and enters another one was moved). cells: those of the editor of the save, with had, the amount the page showed in the cell.
 */
function amountsOf(cells) {
  const up = new Map(), down = new Map();
  const count = (item, n) => { const m = n > 0 ? up : down; if (n) m.set(item, (m.get(item) || 0) + Math.abs(n)); };
  for (const { from, had, item, amount } of cells) {
    if (from !== null && !(Number.isInteger(had) && had >= 1 && had <= 1e6)) return null;
    if (item !== null && item === from) count(item, amount - had);
    else { if (from !== null) count(from, -had); if (item !== null) count(item, amount); }
  }
  if ([...up.keys()].some((item) => down.has(item)) || !(up.size + down.size)) return null;
  return [...[...down].map(([item, remove]) => ({ item, remove })), ...[...up].map(([item, add]) => ({ item, add }))];
}

/** options: call (queued call of the live reader), gate (async {online}), log. */
function createInventoryLive({ call, gate = null, log = () => {} } = {}) {
  if (typeof call !== 'function') throw new TypeError('call is required');
  let busy = false;
  const send = async (objectPath, fn, parameters) => {
    if (!ALLOWED(objectPath, fn)) throw new InventoryLiveError('not_allowed');
    try { return await call(objectPath, fn, parameters); } catch { throw new InventoryLiveError('game_error'); }
  };
  async function count(pawn, cls) {
    const n = (await send(pawn + INVENTORY, 'BP_GetItemClassAmount', { InItemClass: cls }))?.ReturnValue;
    if (!Number.isInteger(n) || n < 0) throw new InventoryLiveError('game_error');
    return n;
  }

  /** One item. r is filled as the game answers, so that an interrupted change still says what was done. */
  async function change(pawn, { cls, add, remove }, r) {
    const loaded = (await send(KISMET, 'LoadClassAsset_Blocking', { AssetClass: cls }))?.ReturnValue;
    r.total = await count(pawn, cls);
    if (remove === 'all') r.asked = r.total;
    const InItem = defaultObject(cls);
    /** One call that changes the inventory, then the amount again, even when the call failed: it may have been done. */
    const step = async (objectPath, fn, parameters) => {
      r.sent = true;
      let failed = null;
      try { await send(objectPath, fn, parameters); } catch (e) { failed = e; }
      const before = r.total;
      r.total = null;
      r.total = await count(pawn, cls);
      const n = Math.max(0, Math.min(parameters.Count ?? parameters.Amount, fn === 'AddItem' ? r.total - before : before - r.total));
      r.got += n;
      if (failed) throw failed;
      return n;
    };
    if (add === undefined) {
      const Amount = Math.min(r.asked, r.total);
      if (Amount) await step(pawn + INVENTORY, 'BP_RemoveItem', { InItem, Amount });
      return;
    }
    if (typeof loaded !== 'string' || !loaded || loaded === 'None') return;
    for (let size = r.asked; size >= 1 && r.got < r.asked;) {
      size = Math.min(size, r.asked - r.got);
      if (!await step(pawn, 'AddItem', { InItem, Count: size })) size = Math.floor(size / 2);
    }
  }

  const told = (r) => `${r.action === 'add' ? 'added' : 'removed'} ${r.got}${r.got < r.asked ? ` of ${r.asked}` : ''} ${r.name}`;
  return {
    /**
     * changes: [{item, name, cls, add: number} | {item, name, cls, remove: number | 'all'}]; what is removed goes first, to make room.
     * Returns {items: [{item, action, asked, got, total}], interrupted}: total is what the player carries now (null when not read),
     * interrupted is true when the game stopped answering on the way. Throws InventoryLiveError when nothing was changed.
     */
    async apply({ pawn, changes } = {}) {
      if (typeof pawn !== 'string' || !PAWN.test(pawn)) throw new InventoryLiveError('player_offline');
      const amount = (n) => Number.isInteger(n) && n >= 1 && n <= MAX_AMOUNT;
      if (!Array.isArray(changes) || !changes.length || changes.length > MAX_CHANGES
        || !changes.every((c) => isPlain(c.cls) && (c.add === undefined ? c.remove === 'all' || amount(c.remove) : c.remove === undefined && amount(c.add)))) throw new InventoryLiveError('not_allowed');
      if (busy) throw new InventoryLiveError('busy');
      busy = true;
      try {
        let g = null;
        try { g = gate ? await gate() : { online: true }; } catch { g = null; }
        if (!g || !g.online) throw new InventoryLiveError('game_offline');
        const list = [...changes.filter((c) => c.add === undefined), ...changes.filter((c) => c.add !== undefined)];
        const results = list.map((c) => ({ item: c.item, name: c.name || c.item, action: c.add === undefined ? 'remove' : 'add', asked: c.add ?? (c.remove === 'all' ? 0 : c.remove), got: 0, total: null, sent: false }));
        let interrupted = false;
        for (let i = 0; i < list.length && !interrupted; i++) {
          try { await change(pawn, list[i], results[i]); } catch (e) {
            if (!results.some((r) => r.sent)) throw e;
            interrupted = true;
          }
        }
        const lines = results.slice(0, 10).map(told).join(', ') + (results.length > 10 ? `, and ${results.length - 10} more` : '');
        log(`Inventory of a player changed in the running game, without a restart: ${lines}${interrupted ? '. The game stopped answering on the way' : results.some((r) => r.action === 'add' && r.got < r.asked) ? '. The rest did not fit' : ''}`);
        return { items: results.map(({ item, action, asked, got, total }) => ({ item, action, asked, got, total })), interrupted };
      } finally { busy = false; }
    },
  };
}

module.exports = { createInventoryLive, InventoryLiveError, amountsOf, defaultObject, isPlain, MAX_AMOUNT };
