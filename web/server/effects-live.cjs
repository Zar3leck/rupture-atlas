'use strict';
// Effects of a connected player added and removed while the game runs, and the maximum of their health and shield.
// Checked on the running game, build 27247824, with one player online:
//   add      BP_ApplyGameplayEffectToSelf on the ability system of the character, its class loaded first. Handle -1: the game refused it.
//   remove   RemoveActiveGameplayEffectBySourceEffect takes away every effect of that class. Right for food and protections, FORBIDDEN for
//            the effects of the L.E.M. modules: the player carries their own ones, which would go too.
//   maximum  one effect of a L.E.M. module more, whose amount is set by its own handle (UpdateActiveGameplayEffectSetByCallerMagnitude): it
//            is added to the maximum, below 0 too. Cancelled by an amount of 0, never by a removal. It ends when the player disconnects.
// Never used: GE_Max...InstantIncrease / Decrease (the game then counts the bonuses twice), GE_CheatImmunityToAll (it applies eight other
// effects that its removal leaves). Only the calls of ALLOWED are sent, one at a time through the queue of the live reader.
const { EFFECTS, GEMS, nameOf, known } = require('./effects.cjs');

const PAWN = /^\/Game\/Chimera\/Maps\/ChimeraMain\/ChimeraMain\.ChimeraMain:PersistentLevel\.BP_PlayerCharacter_C_\d+$/;
const ABILITIES = /^\/Game\/Chimera\/Maps\/ChimeraMain\/ChimeraMain\.ChimeraMain:PersistentLevel\.\w+\.AbilitySystem$/;
const KISMET = '/Script/Engine.Default__KismetSystemLibrary';
const LIB = '/Script/GameplayAbilities.Default__AbilitySystemBlueprintLibrary';
const TAG = 'SetByCaller.Magnitude';
const MAX_DOWN = -100, MAX_UP = 500;
// What a change always leaves of a maximum: what the game does with a maximum of 0 was not checked.
const LEFT = 10;
// Food that multiplies the maximum health: without it, the maximum is the base and what is added.
const HEALTH_FOOD = { GE_Sulbon: 1.25, GE_RefinedVulpirEgg: 1.5 };

const CLASSES = new Set(Object.values(EFFECTS).map((e) => e.cls)), GEM_CLASSES = new Set(Object.values(GEMS));
const isHandle = (h) => Number.isInteger(h?.Handle) && h.Handle > 0;
const isAmount = (n) => Number.isInteger(n) && n >= MAX_DOWN && n <= MAX_UP;
const ALLOWED = (objectPath, fn, p = {}) => {
  if (objectPath === KISMET) return fn === 'LoadClassAsset_Blocking' && (CLASSES.has(p.AssetClass) || GEM_CLASSES.has(p.AssetClass));
  if (objectPath === LIB) return fn === 'GetActiveGameplayEffectDebugString' && isHandle(p.ActiveHandle);
  if (PAWN.test(objectPath)) return ['GetAbilitySystemComponent', 'GetHealthValue', 'GetMaxHealthValue'].includes(fn);
  if (!ABILITIES.test(objectPath)) return false;
  if (fn === 'BP_ApplyGameplayEffectToSelf') return (CLASSES.has(p.GameplayEffectClass) || GEM_CLASSES.has(p.GameplayEffectClass)) && p.Level === 1;
  if (fn === 'GetGameplayEffectCount') return CLASSES.has(p.SourceGameplayEffect);
  if (fn === 'RemoveActiveGameplayEffectBySourceEffect') return CLASSES.has(p.GameplayEffect);
  return fn === 'UpdateActiveGameplayEffectSetByCallerMagnitude' && isHandle(p.ActiveHandle) && p.SetByCallerTag?.TagName === TAG && isAmount(p.NewValue);
};

class EffectsLiveError extends Error { constructor(code) { super(code); this.code = code; } }

const isEffectChange = ({ effect, action }) => (action === 'add' || action === 'remove') && known(effect);
/** amount: points added to the maximum, below 0 to lower it, 0 to cancel. */
const isMaxChange = ({ gauge, amount }) => typeof gauge === 'string' && Object.hasOwn(GEMS, gauge) && isAmount(amount);

/** options: call (queued call of the live reader), readMax (async (player, gauge): maximum of the shield now, or null), gate (async {online, since}), log, sleep. */
function createEffectsLive({ call, readMax = async () => null, gate = null, log = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (typeof call !== 'function') throw new TypeError('call is required');
  let busy = false;
  // Settings in place: identifier of the player -> {pawn, since, gauges: {health | shield: {handle, value}}}. One character, one start of
  // the game: forgotten with either, since the effect went with it.
  const settings = new Map();
  const send = async (objectPath, fn, parameters = {}) => {
    if (!ALLOWED(objectPath, fn, parameters)) throw new EffectsLiveError('not_allowed');
    try { return (await call(objectPath, fn, parameters))?.ReturnValue; } catch { throw new EffectsLiveError('game_error'); }
  };
  const number = async (pawn, fn) => { const v = await send(pawn, fn); if (!Number.isFinite(v)) throw new EffectsLiveError('game_error'); return v; };
  const load = async (cls) => { const loaded = await send(KISMET, 'LoadClassAsset_Blocking', { AssetClass: cls }); if (typeof loaded !== 'string' || !loaded || loaded === 'None') throw new EffectsLiveError('effect_missing'); };
  const count = (abilities, cls) => send(abilities, 'GetGameplayEffectCount', { SourceGameplayEffect: cls, OptionalInstigatorFilterComponent: null, bEnforceOnGoingCheck: false });
  async function put(abilities, cls) {
    const handle = await send(abilities, 'BP_ApplyGameplayEffectToSelf', { GameplayEffectClass: cls, Level: 1, EffectContext: {} });
    if (!Number.isInteger(handle?.Handle)) throw new EffectsLiveError('game_error');
    if (!isHandle(handle)) throw new EffectsLiveError('effect_refused');
    return handle;
  }
  const settingsOf = (player, since) => { const s = settings.get(player?.id); return s && s.pawn === player.pawn && s.since === (since || '') ? s.gauges : {}; };

  /** What both kinds of change check first. run(abilities, since). */
  async function guarded(player, run) {
    if (typeof player?.pawn !== 'string' || !PAWN.test(player.pawn)) throw new EffectsLiveError('player_offline');
    if (busy) throw new EffectsLiveError('busy');
    busy = true;
    try {
      let g = null;
      try { g = gate ? await gate() : { online: true }; } catch { g = null; }
      if (!g || !g.online) throw new EffectsLiveError('game_offline');
      // A character without health is down: nothing was checked on one.
      if (await number(player.pawn, 'GetHealthValue') <= 0) throw new EffectsLiveError('player_down');
      const abilities = await send(player.pawn, 'GetAbilitySystemComponent');
      if (typeof abilities !== 'string' || !ABILITIES.test(abilities)) throw new EffectsLiveError('game_error');
      return await run(abilities, g.since || '');
    } finally { busy = false; }
  }

  return {
    /**
     * player: {id, pawn} of the live reader; change: {effect: name of effects.cjs, action: 'add' | 'remove'}.
     * Returns {effect, action, done, handle, interrupted}: done false when there was nothing to remove, handle of what was added,
     * interrupted when the game stopped answering once asked (perhaps done). Throws EffectsLiveError when nothing was changed.
     */
    async apply({ player, effect, action } = {}) {
      if (!isEffectChange({ effect, action })) throw new EffectsLiveError('not_allowed');
      const { cls } = EFFECTS[effect];
      return guarded(player, async (abilities) => {
        const r = { effect, action, done: false, handle: null, interrupted: false };
        await load(cls);
        try {
          if (action === 'add') { r.handle = await put(abilities, cls); r.done = true; }
          else {
            const n = await count(abilities, cls).catch(() => null);
            if (n === 0) return r;
            await send(abilities, 'RemoveActiveGameplayEffectBySourceEffect', { GameplayEffect: cls, InstigatorAbilitySystemComponent: null, StacksToRemove: -1 });
            r.done = true;
          }
        } catch (e) { if (e.code !== 'game_error') throw e; r.interrupted = true; }
        log(`Effect of a player ${action === 'add' ? 'added' : 'removed'} in the running game: ${effect.slice(3)}${r.interrupted ? '. The game stopped answering on the way' : ''}`);
        return r;
      });
    },
    /**
     * Maximum of the health or shield of a player: amount added to it (0 cancels). A second setting takes the place of the first, by the
     * same handle. Returns {gauge, amount, before, after, interrupted}: the maximum before and after, null when it
     * was not read (shield, console commands off).
     */
    async setMax({ player, gauge, amount } = {}) {
      if (!isMaxChange({ gauge, amount })) throw new EffectsLiveError('not_allowed');
      return guarded(player, async (abilities, since) => {
        const cls = GEMS[gauge], health = gauge === 'health', gauges = settingsOf(player, since);
        let mine = gauges[gauge] || null;
        // The game says what is behind the handle: nothing any more, and it is forgotten.
        if (mine && nameOf(await send(LIB, 'GetActiveGameplayEffectDebugString', { ActiveHandle: mine.handle })) !== nameOf(`Default__${cls.split('.').pop()}`)) { delete gauges[gauge]; mine = null; }
        const maximum = async () => { if (health) return number(player.pawn, 'GetMaxHealthValue'); const v = await readMax(player, gauge).catch(() => null); return Number.isFinite(v) ? v : null; };
        const r = { gauge, amount, before: await maximum(), after: null, interrupted: false };
        const step = amount - (mine?.value || 0);
        if (!step) { r.after = r.before; return r; }
        if (r.before !== null && step < 0) {
          let times = 1;
          if (health) for (const [name, by] of Object.entries(HEALTH_FOOD)) { await load(EFFECTS[name].cls); if (await count(abilities, EFFECTS[name].cls) !== 0) times *= by; }
          if (r.before / times + step < LEFT) throw new EffectsLiveError('max_too_low');
        }
        if (!mine) {
          await load(cls);
          // Kept before its amount is set: whatever comes next, the same one is used again.
          mine = { handle: await put(abilities, cls), value: 0 };
          settings.set(player.id, { pawn: player.pawn, since, gauges: { ...gauges, [gauge]: mine } });
        }
        const was = mine.value;
        mine.value = amount;
        try {
          await send(abilities, 'UpdateActiveGameplayEffectSetByCallerMagnitude', { ActiveHandle: mine.handle, SetByCallerTag: { TagName: TAG }, NewValue: amount });
          for (let i = 0; r.before !== null && i < 5; i++) {
            await sleep(400);
            r.after = await maximum();
            if (r.after !== r.before) break;
          }
        } catch {
          // Perhaps done. After a cancellation that got no answer the setting is still said to be there: it can be cancelled again.
          if (!amount) mine.value = was;
          r.interrupted = true;
        }
        log(`Maximum ${gauge} of a player ${amount ? `changed by ${amount > 0 ? '+' : ''}${amount} points` : 'back to normal'} in the running game${r.interrupted ? '. The game stopped answering on the way' : ''}`);
        return r;
      });
    },
    /** Settings in place for this character: {health | shield: {handle: number, value}}; value 0 once cancelled. */
    maxima: (player, since) => Object.fromEntries(Object.entries(settingsOf(player, since)).map(([k, m]) => [k, { handle: m.handle.Handle, value: m.value }])),
  };
}

module.exports = { createEffectsLive, EffectsLiveError, ALLOWED, isEffectChange, isMaxChange, MAX_DOWN, MAX_UP };
