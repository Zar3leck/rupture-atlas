'use strict';
// Administrator actions on the enemies, with functions the game itself offers on its control service (127.0.0.1 only).
// Nothing in the game is changed: these functions ship with the game and the control service opens them (BlueprintCallable and
// public, AiFunctionLibrary of the MassAIPrototypeEnemyRuntime module). Proved on build 27247824, on a test world,
// 17 December 2026:
//  - DebugSetZeroHPForAllEnemies(WorldContext) sets to 0 the health of every enemy of the map (GetAllEntities of the enemy grid,
//    no distance), with or without a body on the server, and skips the neutral animals. It credits no player: the combat
//    experience stayed the same. Enemies created later (an attack, a wave) are not touched: the loop calls it again every 2 s.
//  - DealDamageToEntityAtProjectileHitLocation(ProjectileActor, ProjectileHitTransform, ..., AiDamageEffect, ..., EntitySearchExtents,
//    BuildingSearchExtents) hits the enemies within a radius of a point (DealDamageToEntitiesInSphere). The point is the
//    ProjectileHitTransform: without it the sphere is at the origin of the world. The effect is the one of the panic button
//    (GE_PanicButtonAIDamage, 9,999,999 damage); no effect on the players, no damage to the buildings.
// One call at a time: every call goes through the queue of the live reader (never two calls at once on the control service).
// Only the calls listed in ALLOWED are ever sent.

const WORLD = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain';
const LIB = '/Script/MassAIPrototypeEnemyRuntime.Default__AiFunctionLibrary';
const PANIC = '/Game/Chimera/Weapons/Grenade/Weapon/GE_PanicButtonAIDamage.GE_PanicButtonAIDamage_C';
const PAWN = /^\/Game\/Chimera\/Maps\/ChimeraMain\/ChimeraMain\.ChimeraMain:PersistentLevel\.BP_PlayerCharacter_C_\d+$/;
const RADIUS = { min: 5, max: 500, default: 30 }; // metres
const ALLOWED = (objectPath, fn) => (objectPath === LIB && (fn === 'DebugSetZeroHPForAllEnemies' || fn === 'DealDamageToEntityAtProjectileHitLocation'))
  || (PAWN.test(objectPath) && fn === 'K2_GetActorLocation');

class EnemiesError extends Error { constructor(code) { super(code); this.code = code; } }

/**
 * options:
 *   call(objectPath, functionName, parameters) the queued call of the live reader: resolves the answer ({ReturnValue}) or throws
 *   gate() async: {online, since} of the game (supervisor), never a game read
 *   log(text), now(), loopMs (2000), maxFailures (5)
 */
function createEnemies({ call, gate, log = () => {}, now = Date.now, loopMs = 2000, maxFailures = 5 } = {}) {
  if (typeof call !== 'function') throw new TypeError('call is required');
  const send = async (objectPath, fn, parameters) => {
    if (!ALLOWED(objectPath, fn)) throw new EnemiesError('not_allowed');
    try { return await call(objectPath, fn, parameters); } catch { throw new EnemiesError('game_error'); }
  };
  async function online() {
    let g = null;
    try { g = gate ? await gate() : { online: true, since: '' }; } catch { g = null; }
    if (!g || !g.online) throw new EnemiesError('game_offline');
    return g;
  }
  const killAllOnce = () => send(LIB, 'DebugSetZeroHPForAllEnemies', { WorldContext: WORLD });

  // ---- Loop: every loopMs while the same game start runs. Two scopes:
  //  - all: every enemy of the map ("enemies off");
  //  - around: the enemies within a radius of one player, wherever the player goes ("protected player"). The player is looked
  //    up again at each pass (resolve), so a respawn or a new body is followed; the protection ends when the player leaves.
  // One loop at a time: starting one replaces the other.
  let loop = null; // {since (ms), session, calls, failures, timer, busy, scope, around: {resolve, radius, name} | null}
  function stopLoop(reason) {
    if (!loop) return false;
    clearInterval(loop.timer);
    const { calls, scope, around } = loop;
    loop = null;
    const what = scope === 'around' ? 'The protection around a player ended' : 'Enemies are back';
    if (reason === 'game') log(`${what}: the game stopped or restarted (${calls} passes).`);
    else if (reason === 'player') log(`${what}: the player left the game (${calls} passes).`);
    else if (reason === 'errors') log(`${what}: the game did not answer several times in a row.`);
    else if (reason !== 'replaced') log(`${what}: turned off from the web interface (${calls} passes).`);
    return true;
  }
  async function aroundOnce(pawn, radius) {
    const l = (await send(pawn, 'K2_GetActorLocation', {}))?.ReturnValue;
    if (!l || ![l.X, l.Y, l.Z].every(Number.isFinite)) throw new EnemiesError('player_offline');
    await send(LIB, 'DealDamageToEntityAtProjectileHitLocation', {
      ProjectileActor: pawn,
      ProjectileHitTransform: { Rotation: { X: 0, Y: 0, Z: 0, W: 1 }, Translation: { X: l.X, Y: l.Y, Z: l.Z }, Scale3D: { X: 1, Y: 1, Z: 1 } },
      AiDamageEffect: PANIC, BuildingInfectionDamage: 0, EntitySearchExtents: Math.round(radius * 100), BuildingSearchExtents: 0,
    });
  }
  async function tick() {
    const l = loop;
    if (!l || l.busy) return;
    l.busy = true;
    try {
      let g = null;
      try { g = gate ? await gate() : { online: true, since: l.session }; } catch { g = null; }
      if (loop !== l) return;
      if (!g || !g.online || (g.since || '') !== l.session) { stopLoop('game'); return; }
      try {
        if (l.scope === 'around') {
          let who = null;
          try { who = await l.around.resolve(); } catch { who = null; }
          if (loop !== l) return;
          if (!who || typeof who.pawn !== 'string' || !PAWN.test(who.pawn)) { stopLoop('player'); return; }
          await aroundOnce(who.pawn, l.around.radius);
        } else await killAllOnce();
        l.calls++; l.failures = 0;
      } catch { l.failures++; if (l.failures >= maxFailures && loop === l) stopLoop('errors'); }
    } finally { l.busy = false; }
  }
  async function start(scope, around) {
    const g = await online();
    if (loop) stopLoop('replaced');
    loop = { since: now(), session: g.since || '', calls: 0, failures: 0, busy: false, timer: null, scope, around };
    loop.timer = setInterval(() => { tick().catch(() => {}); }, loopMs);
    if (loop.timer.unref) loop.timer.unref();
    tick().catch(() => {});
    return true;
  }

  return {
    RADIUS,
    /** Kills every enemy of the map once. Throws EnemiesError (game_offline, game_error). */
    async killAll() {
      await online();
      await killAllOnce();
      log('All the enemies of the map were killed from the web interface (no player is credited).');
    },
    /** Kills the enemies within radius metres of a player (pawn path of the live reader). Throws EnemiesError. */
    async killAround({ pawn, radius } = {}) {
      const r = Number(radius);
      if (!Number.isFinite(r) || r < RADIUS.min || r > RADIUS.max) throw new EnemiesError('bad_radius');
      if (typeof pawn !== 'string' || !PAWN.test(pawn)) throw new EnemiesError('player_offline');
      await online();
      await aroundOnce(pawn, r);
      log(`The enemies within ${Math.round(r)} m of a player were killed from the web interface (no player is credited).`);
    },
    /** Turns the enemies off on the whole map (replaces a protection around a player). Throws EnemiesError. */
    async startLoop() {
      if (loop && loop.scope === 'all') return false;
      await start('all', null);
      log('Enemies are off: every enemy of the map is killed every 2 seconds until the protection is turned off or the game stops (no player is credited).');
      return true;
    },
    /**
     * Protects one player wherever the player goes: the enemies within radius metres die every 2 s. resolve() gives
     * {pawn, name} of that player now, or null when the player left. Replaces any other loop. Throws EnemiesError.
     */
    async protect({ resolve, radius, name } = {}) {
      const r = Number(radius);
      if (!Number.isFinite(r) || r < RADIUS.min || r > RADIUS.max) throw new EnemiesError('bad_radius');
      if (typeof resolve !== 'function') throw new EnemiesError('player_offline');
      const who = await resolve();
      if (!who || typeof who.pawn !== 'string' || !PAWN.test(who.pawn)) throw new EnemiesError('player_offline');
      const label = name || who.name || null;
      await start('around', { resolve, radius: Math.round(r), name: label ? String(label).slice(0, 64) : null });
      log(`Enemies within ${Math.round(r)} m of a player are killed every 2 seconds, wherever the player goes, until it is turned off, the player leaves or the game stops (no player is credited).`);
      return true;
    },
    stopLoop: () => stopLoop('admin'),
    /** {off, scope ('all' | 'around'), since (ISO) or null, passes, player, radius}: instant, never a game read. */
    status() {
      if (!loop) return { off: false, scope: null, since: null, passes: 0, player: null, radius: null };
      return { off: true, scope: loop.scope, since: new Date(loop.since).toISOString(), passes: loop.calls,
        player: loop.scope === 'around' ? loop.around.name : null, radius: loop.scope === 'around' ? loop.around.radius : null };
    },
    tick,
    close() { if (loop) { clearInterval(loop.timer); loop = null; } },
  };
}

module.exports = { createEnemies, EnemiesError, RADIUS };
