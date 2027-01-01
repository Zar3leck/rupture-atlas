'use strict'
// Inventory of a player, live. The game does not let its cells be read, only how many of an item a player carries
// (BP_GetItemClassAmount). The cells come from the last save, their amounts follow the game. Shown only once proved for that player:
// right after a save, every amount read must be the one of the save; until then the page keeps the save.
const {stacks} = require('../../assets/data/item-stacks.json')
const SLICE = 5   // items read in a turn: the other reads keep their pace

const totals = items => { const by = new Map(); for (const i of items) by.set(i.id, (by.get(i.id) || 0) + i.n); return by }

// Cells of the save with the amounts of the game: what was used leaves the last cells, what was found fills them, then the free ones.
function follow(inventory, amounts) {
  const {columns, rows} = inventory, items = inventory.items.map(i => ({...i}))
  const saved = totals(items)
  // An item given since the save (told below) has no cell yet: it takes the free ones.
  for (const id of amounts.keys()) if (!saved.has(id)) saved.set(id, 0)
  for (const [id, had] of saved) {
    let more = (amounts.get(id) ?? had) - had
    const cells = items.filter(i => i.id === id), size = Math.max(stacks[id] || 1, ...cells.map(i => i.n))
    for (const i of [...cells].reverse()) {
      const n = Math.max(0, Math.min(size, i.n + more))
      more -= n - i.n; i.n = n
    }
    for (let k = 0; more > 0 && k < columns * rows; k++) {
      const c = k % columns, r = Math.floor(k / columns)
      if (items.some(i => i.n > 0 && i.c === c && i.r === r)) continue
      const n = Math.min(size, more)
      items.push({c, r, id, n}); more -= n
    }
  }
  return {...inventory, items: items.filter(i => i.n > 0).sort((a, b) => a.r - b.r || a.c - b.c)}
}

// ctx: control, now, every, game; scope: the running world, or null.
function createBag({control, now, every, game, scope}) {
  const {call, soft} = control
  const bags = new Map()
  async function tick() {
    if (!scope() || !(game().players > 0)) { bags.clear(); return }
    for (const [id, b] of bags) if (now() - b.askedAt > 20000) bags.delete(id)
    const due = [...bags.values()].filter(b => b.left.length || b.at === null || now() - b.at >= every(6000)).sort((a, b) => (a.turn ?? -1) - (b.turn ?? -1))[0]
    if (!due) return
    due.turn = now()
    if (!due.left.length) { due.left = [...due.classes]; due.round = new Map(); due.from = now() }
    for (const [id, cls] of due.left.splice(0, SLICE)) {
      const n = await soft(async () => (await call(due.pawn + '.InventoryComponent', 'BP_GetItemClassAmount', {InItemClass: cls})).ReturnValue)
      if (!Number.isInteger(n) || n < 0) { due.left = []; due.round = null; due.at = now(); return }
      due.round.set(id, n)
    }
    if (due.left.length) return
    due.at = now()
    // The first round after a save is its proof; a player who moves things meanwhile only delays it to the next save.
    if (due.check) { due.check = false; if (due.round.size && [...totals(due.saved.items)].every(([id, n]) => due.round.get(id) === n)) due.proved = true }
    due.amounts = due.round
  }
  // saved: inventory of the save; classes: {item: class of the game}; stamp: the save they come from.
  function view(player, world, since, saved, classes, stamp) {
    if (!player?.id || !player.pawn || !saved?.items?.length || !classes || !scope() || scope() !== JSON.stringify([world, since])) return null
    let b = bags.get(player.id)
    if (!b || b.pawn !== player.pawn) { b = {pawn: player.pawn, proved: false, stamp: null, turn: null}; bags.set(player.id, b) }
    b.askedAt = now()
    if (b.stamp !== stamp) {
      // Amounts read before this save are kept for it: its items may be new, the missing ones keep the amount of the save.
      Object.assign(b, {stamp, saved, classes: Object.entries(classes), left: [], round: null, at: null, check: true, amounts: null, told: null})
    }
    return b.proved && b.amounts ? follow(saved, b.amounts) : b.told ? follow(saved, b.told) : null
  }
  // Amounts counted by a change made from the interface (inventory-live.cjs): shown at once, and followed like the others.
  // items: [{item, cls, total}].
  function told(id, items) {
    const b = bags.get(id)
    if (!b?.classes) return
    b.told ||= new Map()
    for (const {item, cls, total} of items) {
      if (!Number.isInteger(total)) continue
      if (!b.classes.some(([known]) => known === item)) b.classes.push([item, cls])
      // The player no longer has what the save says: the reading in progress is no proof.
      b.check = false
      for (const m of [b.told, b.amounts, b.round]) m?.set(item, total)
    }
  }
  return {tick, reset: () => bags.clear(), view, told}
}

module.exports = {createBag, follow}
