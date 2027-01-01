'use strict'
// Live reads of the game: the background cycle, and what the API may ask (instant answers, never a game read on demand except the
// players). One subject, one file, in live/:
//   control       the control service of the game: single calls, one at a time, fixed console reads
//   places        points of interest and their state
//   wave          fire wave
//   cores         infection of the base cores near a player
//   base-attack   attack of a base core, levels of the cores
//   corporations  data points, levels, reputation
//   geoscanners   state of the Geo Scanners, charge in progress
//   found         abandoned bases searched, gatherables depleted for good (caves visited)
//   reactor       Forgotten Engine and its sequence
//   character     own gauges and equipment of a signed-in player
//   effects       active effects of a player, with their time left
//   hazards       toxicity, radiation, corrosion, infection, drain of every player looked at
//   maxima        highest value of the shield, calories and hydration of a player
//   map           markers of the map of the game, radiation
//   monsters      monsters around the players
//   bag           amounts of the inventory of a player
//   recipes       recipes of the game, once per build
//   players       connected players
// To read something new: a file with tick() (reads when its interval has passed), reset() and view(), then its line in `readers`.
// No method throws; they answer {available: true, ...} or {available: false, error}. Nothing is written to the game.
const {createControl, WORLD} = require('./live/control.cjs')
const {createPlaces} = require('./live/places.cjs')
const {createWave} = require('./live/wave.cjs')
const {createCores} = require('./live/cores.cjs')
const {createBaseAttack} = require('./live/base-attack.cjs')
const {createCorporations} = require('./live/corporations.cjs')
const {createGeoscanners} = require('./live/geoscanners.cjs')
const {createFound} = require('./live/found.cjs')
const {createReactor} = require('./live/reactor.cjs')
const {createCharacter} = require('./live/character.cjs')
const {createEffects} = require('./live/effects.cjs')
const {createMaxima} = require('./live/maxima.cjs')
const {createHazards} = require('./live/hazards.cjs')
const {createMap} = require('./live/map.cjs')
const {createMonsters} = require('./live/monsters.cjs')
const {createBag} = require('./live/bag.cjs')
const {createRecipes} = require('./live/recipes.cjs')
const {createPlayers, fail} = require('./live/players.cjs')
const {gauge, MAXIMA} = require('./character-map-live.cjs')
const {EFFECTS} = require('./effects.cjs')

/**
 * options: port, fetchImpl, timeout,
 *   cacheFile   path of the fixed fields cache (Web/cache/pois.json), none when absent
 *   recipesFile path of the recipes read in the game (Web/cache/recipes.json), not read when absent
 *   waveLogFile path of the wave record (Web/cache/wave-log.jsonl): one line at each change of stage or
 *               substage seen in the live reads, to learn the real timing of natural waves. Read-only on the game.
 *   gate        async () => {online, players, since, build}: state of the game (supervisor), never a game read
 *   stateIntervalMs (180000), waveIntervalMs (10000), waveCloseMs (4000, a paused wave), tickMs (5000), gapMs (10, pause between two calls), retryMs (30000), now
 *   statesIntervalMs (60000), nearIntervalMs (5000): states of all the places in one console read, and of those near a player
 *   pace        () => factor applied to every interval (1 by default)
 *   coresIntervalMs (10000), coresListMs (60000): infection of the base cores the game has loaded (near a player)
 *   The intervals of each reader are in its file.
 */
function createLive(options = {}) {
  const {gate = null, tickMs = 2500, retryMs = 30000, now = Date.now, pace = () => 1} = options
  // Pace of all the reads (setting of the interface): below 1 they come more often, above 1 less often. The reads
  // stay one at a time: when the game cannot follow, they only come later.
  const every = ms => ms * Math.min(10, Math.max(0.25, Number(pace()) || 1))
  const control = createControl(options)
  let retryAt = 0, running = false, stopped = false, timer = null
  let game = null    // last answer of gate
  let attackScope = null
  let scope = null   // running world and start of the game: the snapshots belong to it
  let near = {at: 0, list: []}  // positions of the players at their last reading
  const ctx = {control, now, every, near: () => near, game: () => game, stopped: () => stopped, scope: () => scope}

  const places = createPlaces(ctx, {...options, refresh})
  const wave = createWave(ctx, options), cores = createCores(ctx, options), attack = createBaseAttack({...ctx, lostNear: cores.lost}, options)
  const corporations = createCorporations(ctx, options), hazards = createHazards(ctx), character = createCharacter({...ctx, hazards}), effects = createEffects(ctx), maxima = createMaxima(ctx), map = createMap(ctx), monsters = createMonsters(ctx), bag = createBag(ctx)
  const recipes = createRecipes(ctx, options)
  // The Forgotten Engine has just started: it uncovers the map, whose places and markers are read again at once.
  const reactor = createReactor(ctx, {started() { places.again(); map.again() }})
  const geoscanners = createGeoscanners(ctx, options)
  // Long answers: never during an attack nor a charge, whose own reads come first.
  const found = createFound({...ctx, hot: () => attack.busy() || geoscanners.busy()}, options)
  const players = createPlayers(ctx, {seen(p) { near = p; places.seen(p); geoscanners.moved() }})

  // Order of the reads in a turn: each one decides whether it is due.
  const readers = [wave.tick, cores.tick, attack.tick, corporations.tick, character.tick, hazards.tick, effects.tick, maxima.tick, map.tick, reactor.tick, geoscanners.tick, found.tick, monsters.tick, bag.tick, recipes.tick, places.near]
  async function refresh() { for (const read of readers) await read() }

  function setScope(g) {
    const next = g?.online && !g.mode && g.world ? JSON.stringify([g.world, g.since]) : null
    if (scope === next) return
    scope = next
    for (const r of [character, hazards, effects, maxima, map, reactor, geoscanners, found, monsters, bag]) r.reset()
    // The attack and the cores of another start of the game, even when the stop between them was not seen.
    if (next) { if (attackScope && attackScope !== next) attack.reset(); attackScope = next }
  }

  // One cycle: never throws, never overlaps another one (one long read at a time).
  async function cycle() {
    if (running || stopped || now() < retryAt) return false
    running = true
    try {
      let g = null
      try { g = gate ? await gate() : {online: true, players: 1, since: 'start', build: ''} } catch { g = null }
      game = g
      setScope(g)
      if (!g || !g.online) {
        places.forget()
        for (const r of [wave, cores, attack]) r.reset()
        await corporations.tick()
        return false
      }
      const {passed, again} = await places.turn(g)
      // The places do not cost their turn to the other reads.
      if (!passed || again) await refresh()
      return passed
    } catch { places.forget(); retryAt = now() + retryMs; return false } finally { running = false }
  }

  const mine = (world, since) => scope !== null && scope === JSON.stringify([world, since])
  return {
    // Instant: a snapshot of the background cycle. {available, loading, pois}.
    async pointsOfInterest() { return places.snapshot() },
    onPoisChange: places.onChange,
    start() {
      if (timer || !gate) return
      stopped = false
      // Twice per tickMs at the fast pace: each read keeps its own interval.
      let at = 0
      timer = setInterval(() => { if (now() - at < every(tickMs) - 50) return; at = now(); cycle() }, tickMs / 2); timer.unref()
      cycle()
    },
    stop() { stopped = true; clearInterval(timer); timer = null },
    tick: cycle,
    // The queue of single calls, shared with the administrator actions on the enemies (enemies.cjs, which allows only its own
    // calls): never two calls at once on the control service.
    serial: (objectPath, functionName, parameters = {}) => control.call(objectPath, functionName, parameters),
    playerCount: players.count,
    players: players.list,
    // Time of the world: the game freezes it with no player, and when the only
    // player online pauses the game. paused is true below a dilation of 0.01.
    async time() {
      try {
        const S = '/Script/Engine.Default__GameplayStatics'
        const dilation = (await control.call(S, 'GetGlobalTimeDilation', {WorldContextObject: WORLD})).ReturnValue
        if (typeof dilation !== 'number') throw Error('The game did not give its time dilation')
        return {available: true, paused: dilation < 0.01, dilation}
      } catch (e) { return fail(e) }
    },
    async cores() { return cores.view() },
    async attack() { return attack.view() },
    async wave() { return wave.view() },
    waveAgain: (how) => wave.again(how),
    progress: corporations.view,
    profile: character.view,
    // One gauge of a connected player ({pawn, state} of the list above), read now.
    gauge: (player, key) => gauge(key, player.pawn, player.state, control),
    gaugeTold: character.told,
    effects: effects.view,
    // Some effects change maxima too.
    effectsTold: (id, effect, handle) => { effects.told(id, effect, handle); maxima.again(id, effect ? EFFECTS[effect].raises : Object.keys(MAXIMA)) },
    maxima: maxima.view,
    maximum: maxima.one,
    maximaAgain: maxima.again,
    bag: bag.view,
    bagTold: bag.told,
    recipes: recipes.view,
    reactor: (world, since) => (mine(world, since) ? reactor.view() : null),
    geoscanners: (world, since) => (mine(world, since) ? geoscanners.view() : null),
    found: (world, since) => (mine(world, since) ? found.view() : null),
    dataPoints: corporations.points,
    map: (world, since) => (mine(world, since) ? map.view() : null),
    monsters: (world, since) => (mine(world, since) ? monsters.view() : null),
  }
}

module.exports = {createLive}
