'use strict'
// Points of interest (241 places, 4 or 5 calls each, about 58 s): never read on demand.
// A background cycle reads them, one call at a time, and the API only ever sees a snapshot:
//  - fixed fields (type, name, details, x, y) do not change during a game version: they are
//    kept on disk (cacheFile, mode 600, atomic write) under a validity key (count and sorted
//    rounded positions, plus the build). Unreal object names change at each start, so the
//    position is the key of a place;
//  - only the state evolves: one pass at each game start, then one pass every statesIntervalMs (one console read) or
//    stateIntervalMs (one call for each place, console off) while players are connected and the game is not paused.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const {WORLD, POI_CLASS, POI_STATE, r1, sleep, stripEnum} = require('./control.cjs')
const posKey = p => p.x + ',' + p.y

// ctx: control (control.cjs), now, every (interval at the pace of the settings), game (last state of the game, from the supervisor),
// stopped.
// refresh: the other reads, run between two places of a long pass.
function createPlaces({control, now, every, game, stopped}, {cacheFile = null, stateIntervalMs = 180000, statesIntervalMs = 60000,
  nearIntervalMs = 5000, gapMs = 10, refresh = async () => {}} = {}) {
  const {call, read, soft, logFrom, pausedNow} = control
  let fixed = null          // [{type, name, details, x, y}] fixed fields
  let fixedKey = null
  const states = new Map()  // posKey -> state, last pass
  let statesSession = null  // game start (gate.since) the states were read in
  let session = null        // {since, actors: [{path, k}]} object names of the current game start
  let lastPassAt = 0
  const listeners = new Set()

  const keyOf = (list, build) => crypto.createHash('sha256')
    .update(String(build || '') + '|' + list.length + '|' + list.map(posKey).sort().join(';')).digest('hex')

  function loadDisk() {
    if (!cacheFile) return null
    try {
      const d = JSON.parse(fs.readFileSync(cacheFile, 'utf8'))
      if (d && d.version === 1 && typeof d.key === 'string' && Array.isArray(d.pois)) return d
    } catch { /* no cache or unreadable: read the game */ }
    return null
  }
  function saveDisk(key, pois) {
    if (!cacheFile) return
    try {
      fs.mkdirSync(path.dirname(cacheFile), {recursive: true})
      const tmp = cacheFile + '.' + process.pid + '.tmp'
      const fd = fs.openSync(tmp, 'w', 0o600)
      try { fs.writeFileSync(fd, JSON.stringify({version: 1, key, count: pois.length, pois})) } finally { fs.closeSync(fd) }
      try { fs.renameSync(tmp, cacheFile) } catch (e) { fs.rmSync(tmp, {force: true}); throw e }
      try { fs.chmodSync(cacheFile, 0o600) } catch { /* platform */ }
    } catch { /* the cache is an optimisation only */ }
  }
  const disk = loadDisk()
  if (disk) { fixed = disk.pois; fixedKey = disk.key }

  const item = (p, state) => ({type: p.type, name: p.name, details: p.details, x: p.x, y: p.y, state})
  const statesKnown = () => statesSession !== null
  function snapshot() {
    if (!fixed || !statesKnown()) return {available: false, loading: true, pois: []}
    return {available: true, loading: false, pois: fixed.map(p => item(p, states.get(posKey(p)) || 'Unknown'))}
  }
  // The other reads take half of the time at most: with players online they are always due, and the places came minutes late when the
  // interface started during a game (measured on 23 December 2026: more than 55 s, for 241 places).
  let shareAt = 0
  const step = async () => {
    if (stopped()) throw Error('stopped')
    if (now() >= shareAt) { const t = now(); await refresh(); shareAt = now() + (now() - t) }
    if (gapMs > 0) await sleep(gapMs)
  }

  // One location per actor (the position is the key), then the fixed fields unless the cache is valid.
  async function mapSession(since, build) {
    const {OutActors} = await call('/Script/Engine.Default__GameplayStatics', 'GetAllActorsOfClass',
      {WorldContextObject: WORLD, ActorClass: '/Script/Chimera.CrPointOfInterestMarkerActor'})
    if (!Array.isArray(OutActors)) throw Error('The game did not list its points of interest')
    const actors = []
    for (const a of OutActors) {
      await step()
      const loc = (await call(a, 'K2_GetActorLocation')).ReturnValue
      if (!loc) throw Error('A point of interest has no position')
      actors.push({path: a, x: r1(loc.X), y: r1(loc.Y)})
    }
    const key = keyOf(actors, build)
    if (!(fixed && fixedKey === key)) {
      const list = []
      for (const a of actors) {
        await step()
        list.push({
          x: a.x, y: a.y,
          type: (await call(a.path, 'GetPointOfInterestType')).ReturnValue,
          name: (await read(a.path, 'DiscoveredPointOfInterestName')).DiscoveredPointOfInterestName,
          details: (await read(a.path, 'DiscoveredPointOfInterestDetails')).DiscoveredPointOfInterestDetails,
        })
      }
      fixed = list; fixedKey = key
      saveDisk(key, list)
    }
    return {since, actors}
  }

  // The states of all the places in one console read, or null (console off, incomplete answer): the caller then asks each place.
  const actorName = p => String(p).slice(String(p).lastIndexOf('.') + 1)
  let statesOff = null  // game start in which the console read failed: not tried again before the next one
  async function allStates(since) {
    if (!control.log || !session.actors.length || statesOff === since) return null
    try {
      const mark = '.' + POI_STATE + ' = '
      const from = fs.statSync(control.log).size
      await call('/Script/Engine.Default__KismetSystemLibrary', 'ExecuteConsoleCommand', {WorldContextObject: WORLD, Command: 'getall ' + POI_CLASS + ' ' + POI_STATE})
      for (let i = 0; i < control.tries; i++) {
        await sleep(control.stepMs)
        const found = new Map()
        for (const l of logFrom(from).split('\n').slice(0, -1)) {
          const at = l.indexOf(mark)
          if (at > 0) found.set(actorName(l.slice(0, at)), stripEnum(l.slice(at + mark.length).trim()))
        }
        const next = new Map()
        for (const a of session.actors) { const s = found.get(actorName(a.path)); if (s) next.set(posKey(a), s) }
        if (next.size === session.actors.length) return next
      }
    } catch { /* each place is asked below */ }
    statesOff = since
    return null
  }
  // The places near a player are where a discovery happens: their state follows within seconds, one direct call each.
  let nearAt = 0, seen = {at: 0, list: []}  // positions of the players at their last reading
  async function maybeNear() {
    if (stopped() || !session || !statesKnown() || statesSession !== session.since || !(game() && game().players > 0)) return
    if (now() - nearAt < every(nearIntervalMs) || now() - seen.at > every(15000)) return
    nearAt = now()
    const dist = a => Math.min(...seen.list.map(p => Math.hypot(p.x - a.x, p.y - a.y)))
    const near = session.actors.map(a => ({a, d: dist(a)})).filter(k => k.d <= 40000).sort((x, y) => x.d - y.d).slice(0, 8)
    const changes = []
    for (const {a} of near) {
      const s = (await soft(() => call(a.path, 'GetPointOfInterestState')))?.ReturnValue, k = posKey(a)
      if (!s || states.get(k) === s) continue
      states.set(k, s)
      const p = fixed.find(f => posKey(f) === k)
      if (p) changes.push(item(p, s))
    }
    if (changes.length) tellPois({full: false, changes})
  }
  const tellPois = ev => { for (const fn of [...listeners]) { try { fn(ev) } catch { /* a listener must not stop the cycle */ } } }

  async function statePass(since) {
    let next = await allStates(since)
    if (!next) {
      next = new Map()
      for (const a of session.actors) {
        await step()
        next.set(posKey(a), (await call(a.path, 'GetPointOfInterestState')).ReturnValue)
      }
    }
    const first = !statesKnown()
    const changes = []
    for (const p of fixed) { const k = posKey(p), s = next.get(k); if (first || states.get(k) !== s) changes.push(item(p, s || 'Unknown')) }
    states.clear(); for (const [k, v] of next) states.set(k, v)
    statesSession = since; lastPassAt = now()
    if (first || changes.length) tellPois({full: first, changes})
  }

  // One turn: the list of the places at a game start, then their states when they are due. Tells whether a pass was made, and whether
  // it was a repeated one.
  async function turn(g) {
    const since = String(g.since || 'start')
    if (!session || session.since !== since) session = await mapSession(since, g.build)
    let due = statesSession !== since
    if (!due && (Number(g.players) || 0) > 0 && now() - lastPassAt >= every(control.log && statesOff !== since ? statesIntervalMs : stateIntervalMs)) due = !(await pausedNow())
    if (!due) return {passed: false}
    const again = statesSession === since
    await statePass(since)
    return {passed: true, again}
  }
  return {
    turn, near: maybeNear, snapshot,
    seen(players) { seen = players },
    // The states again at the next turn (the Forgotten Engine has just changed: it uncovers the map).
    again() { lastPassAt = 0 },
    forget() { session = null },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
}

module.exports = {createPlaces}
