'use strict';
// Gauges of a connected player changed while the game runs, without a restart.
// Checked on the running game, build 27247824, with one player online:
//   heal    the effect that sets the health to its maximum. Never HealPlayer: it is the medical tool itself, and it
//           empties its charge, which only comes back by killing, gathering or being hurt.
//   others  an effect of the game applied to the ability system of the character: each application moves the gauge by 10 points, a
//           bigger change repeats it. An effect nobody uses is not in the memory of the server: its class is loaded first.
// Without effect, so never offered: hydration down, health up by steps, ApplyDamage. DebugSetSurvivalAttribute is refused by the game.
// Only the calls of ALLOWED are sent, with the effects of EFFECTS, one at a time through the queue of the live reader.

const PAWN = /^\/Game\/Chimera\/Maps\/ChimeraMain\/ChimeraMain\.ChimeraMain:PersistentLevel\.BP_PlayerCharacter_C_\d+$/;
const ABILITIES = /^\/Game\/Chimera\/Maps\/ChimeraMain\/ChimeraMain\.ChimeraMain:PersistentLevel\.\w+\.AbilitySystem$/;
const KISMET = '/Script/Engine.Default__KismetSystemLibrary';
const STEP = 10, MAX_STEPS = 20, MAX_AMOUNT = STEP * MAX_STEPS;
const effect = (file) => `/Game/Chimera/GameplayEffects/SurvivalAttributes/${file}.${file.split('/').pop()}_C`;
// What each gauge accepts. Health goes up only to its maximum (action heal), hydration never goes down.
const EFFECTS = {
  health: { heal: effect('Health/GE_HealthInstantSetMax'), remove: effect('Health/GE_HealthInstantDecrease') },
  shield: { add: effect('Shield/GE_ShieldInstantIncrease'), remove: effect('Shield/GE_ShieldInstantDecrease') },
  calories: { add: effect('Cheats/GE_CheatCaloriesInstantIncrease'), remove: effect('Cheats/GE_CheatCaloriesInstantDecrease') },
  hydration: { add: effect('Hydration/GE_HydrationInstantIncrease') },
  toxicity: { add: effect('Cheats/GE_CheatToxicityInstantIncrease'), remove: effect('Cheats/GE_CheatToxicityInstantDecrease') },
};
const CLASSES = new Set(Object.values(EFFECTS).flatMap((e) => Object.values(e)));
const ALLOWED = (objectPath, fn, p = {}) => (objectPath === KISMET && fn === 'LoadClassAsset_Blocking' && CLASSES.has(p.AssetClass))
  || (PAWN.test(objectPath) && fn === 'GetAbilitySystemComponent')
  || (ABILITIES.test(objectPath) && fn === 'BP_ApplyGameplayEffectToSelf' && CLASSES.has(p.GameplayEffectClass) && p.Level === 1);

class VitalsLiveError extends Error { constructor(code) { super(code); this.code = code; } }

const effectOf = (gauge, action) => (Object.hasOwn(EFFECTS, gauge) && Object.hasOwn(EFFECTS[gauge], action) ? EFFECTS[gauge][action] : null);
/** heal is for health alone and has no amount; the others go by steps of 10 points. */
const isChange = ({ gauge, action, amount }) => (action === 'heal' ? gauge === 'health' && amount === undefined
  : typeof gauge === 'string' && typeof action === 'string' && Boolean(effectOf(gauge, action)) && Number.isInteger(amount) && amount >= STEP && amount <= MAX_AMOUNT && amount % STEP === 0);

/**
 * options: call (queued call of the live reader), read (async (player, gauge): the value now as the live reader reads it, or null),
 * gate (async {online}), log, gapMs (pause between two applications), sleep.
 */
function createVitalsLive({ call, read, gate = null, log = () => {}, gapMs = 250, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (typeof call !== 'function' || typeof read !== 'function') throw new TypeError('call and read are required');
  let busy = false;
  const send = async (objectPath, fn, parameters) => {
    if (!ALLOWED(objectPath, fn, parameters)) throw new VitalsLiveError('not_allowed');
    try { return await call(objectPath, fn, parameters); } catch { throw new VitalsLiveError('game_error'); }
  };
  const value = async (player, gauge) => { try { const v = await read(player, gauge); return Number.isFinite(v) ? v : null; } catch { return null; } };

  /** r is filled as the game answers, so that an interrupted change still says what was done. */
  async function change(player, steps, r) {
    const { pawn } = player;
    const cls = effectOf(r.gauge, r.action);
    const loaded = (await send(KISMET, 'LoadClassAsset_Blocking', { AssetClass: cls }))?.ReturnValue;
    if (typeof loaded !== 'string' || !loaded || loaded === 'None') throw new VitalsLiveError('effect_missing');
    const abilities = (await send(pawn, 'GetAbilitySystemComponent', {}))?.ReturnValue;
    if (typeof abilities !== 'string' || !ABILITIES.test(abilities)) throw new VitalsLiveError('game_error');
    for (let i = 0; i < steps; i++) {
      if (i) await sleep(gapMs);
      // Health never goes down to 0: what the game does with a character brought there this way was not checked. Read again before
      // every step, the player may be hurt meanwhile.
      if (r.gauge === 'health' && r.action === 'remove') {
        const now = i ? await value(player, 'health') : r.before;
        if (now === null) throw new VitalsLiveError('game_error');
        if (now <= STEP) return;
      }
      r.sent = true;
      await send(abilities, 'BP_ApplyGameplayEffectToSelf', { GameplayEffectClass: cls, Level: 1, EffectContext: {} });
      r.applied += 1;
    }
  }
  /** The value once the game has made the change: read until it has moved the right way (twice the same after a heal), 2 s at most. */
  async function settled(player, { gauge, action, before }) {
    let last = null;
    for (let i = 0; i < 5; i++) {
      await sleep(400);
      const now = await value(player, gauge);
      if (now === null) return last;
      const moved = before === null || (action === 'remove' ? now < before : now > before);
      if (moved && (action !== 'heal' || now === last)) return now;
      last = now;
    }
    return last;
  }

  return {
    /**
     * player: {pawn, state} of the live reader; change: {gauge, action: 'heal'} or {gauge, action: 'add' | 'remove', amount}.
     * Returns {gauge, action, asked, applied, before, after, interrupted}: asked in points (null for heal), applied the number of calls
     * the game accepted, before and after null when not read. Throws VitalsLiveError when nothing was changed.
     */
    async apply({ player, gauge, action, amount } = {}) {
      if (typeof player?.pawn !== 'string' || !PAWN.test(player.pawn)) throw new VitalsLiveError('player_offline');
      if (!isChange({ gauge, action, amount })) throw new VitalsLiveError('not_allowed');
      if (busy) throw new VitalsLiveError('busy');
      busy = true;
      try {
        let g = null;
        try { g = gate ? await gate() : { online: true }; } catch { g = null; }
        if (!g || !g.online) throw new VitalsLiveError('game_offline');
        // A character without health is down: nothing was checked on one.
        const health = await value(player, 'health');
        if (health === null) throw new VitalsLiveError('game_error');
        if (health <= 0) throw new VitalsLiveError('player_down');
        const r = { gauge, action, asked: amount ?? null, applied: 0, before: gauge === 'health' ? health : await value(player, gauge), after: null, sent: false };
        // Nothing is taken from an empty gauge.
        const steps = action === 'heal' ? 1 : Math.min(amount / STEP, action === 'remove' && r.before !== null ? Math.ceil(r.before / STEP) : MAX_STEPS);
        let interrupted = false;
        if (steps > 0) {
          try { await change(player, steps, r); } catch (e) {
            if (!r.sent) throw e;
            interrupted = true;
          }
        }
        r.after = !r.sent ? r.before : interrupted ? await value(player, gauge) : await settled(player, r);
        if (r.sent) log(`Gauge of a player changed in the running game: ${action === 'heal' ? 'healed' : `${gauge} ${action === 'add' ? 'up' : 'down'}, ${r.applied} x ${STEP} points`}${interrupted ? '. The game stopped answering on the way' : ''}`);
        return { gauge, action, asked: r.asked, applied: r.applied, before: r.before, after: r.after, interrupted };
      } finally { busy = false; }
    },
  };
}

module.exports = { createVitalsLive, VitalsLiveError, ALLOWED, EFFECTS, isChange, STEP, MAX_AMOUNT };
