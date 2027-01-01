'use strict'
// States of the places read in one console command, those near a player followed closely, and the pace of all the reads.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const {createLive} = require('../../web/server/live.cjs')
const {refreshPace, defaults, validate} = require('../../web/server/settings.cjs')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-states-')), LOG = path.join(dir, 'game.log')
fs.writeFileSync(LOG, 'game log\n')
// Two places within 400 m of the player, one far away.
const PLACES = [{x: 1000, y: 0, s: 'Hidden'}, {x: 0, y: 30000, s: 'Hidden'}, {x: 900000, y: 0, s: 'Hidden'}]
const name = i => `BP_PointOfInterestMarker_C_UAID_AB_${i}`
let calls = [], consoleOff = false, cut = 0
function fetchImpl(url, {body}) {
  const b = JSON.parse(body), f = b.functionName, i = Number(String(b.objectPath).split('_').pop())
  calls.push(f || b.propertyName)
  let r = null
  if (f === 'GetAllActorsOfClass') r = {OutActors: /PointOfInterest/.test(b.parameters.ActorClass) ? PLACES.map((_, k) => '/Game/M.M:PersistentLevel.' + name(k)) : []}
  else if (f === 'K2_GetActorLocation') r = {ReturnValue: b.objectPath === 'PAWN' ? {X: 0, Y: 0, Z: 0} : {X: PLACES[i].x, Y: PLACES[i].y, Z: 0}}
  else if (f === 'GetPointOfInterestType') r = {ReturnValue: 'Cave'}
  else if (f === 'GetPointOfInterestState') r = {ReturnValue: PLACES[i].s}
  else if (b.propertyName === 'DiscoveredPointOfInterestName') r = {DiscoveredPointOfInterestName: 'n'}
  else if (b.propertyName === 'DiscoveredPointOfInterestDetails') r = {DiscoveredPointOfInterestDetails: 'd'}
  else if (f === 'GetGlobalTimeDilation') r = {ReturnValue: 1}
  else if (f === 'GetGameState') r = {ReturnValue: 'STATE'}
  else if (b.propertyName === 'PlayerArray') r = {PlayerArray: ['PS']}
  else if (f === 'GetPawn') r = {ReturnValue: 'PAWN'}
  else if (f === 'ExecuteConsoleCommand' && !consoleOff) {
    if (/PointOfInterestState$/.test(b.parameters.Command)) PLACES.slice(0, PLACES.length - cut).forEach((p, k) =>
      fs.appendFileSync(LOG, `[x][1]${k}) BP_PointOfInterestMarker_C /Game/M/_Generated_/Z.M:PersistentLevel.${name(k)}.PointOfInterestState = ${p.s}\r\n`))
    r = {}
  }
  return Promise.resolve({ok: r !== null, status: r === null ? 400 : 200, text: async () => JSON.stringify(r || {})})
}
const count = f => calls.filter(c => c === f).length
let clock = 1e6, factor = 1
const game = {online: true, players: 1, since: 'S1', build: '1', world: 'W'}
const make = extra => createLive({fetchImpl, gameLogFile: LOG, gate: async () => game, now: () => clock, gapMs: 0, getallStepMs: 1, getallTries: 5,
  waveIntervalMs: 1e12, coresIntervalMs: 1e12, attackIdleMs: 1e12, progressIntervalMs: 1e12, pace: () => factor, ...extra})
const states = async l => (await l.pointsOfInterest()).pois.map(p => p.state)

;(async () => {
  const l = make(), events = []
  l.onPoisChange(e => events.push(e))
  await l.tick()
  assert.deepEqual(await states(l), ['Hidden', 'Hidden', 'Hidden'])
  assert.equal(count('GetPointOfInterestState'), 0, 'one console read, no call per place')
  assert.equal(events.length, 1); assert.equal(events[0].full, true)

  // Near a player: seen within seconds, before the next full read. The far place waits for the full read.
  await l.players()
  PLACES[0].s = 'VisibleDiscovered'; PLACES[2].s = 'VisibleDiscovered'
  clock += 6000; calls = []
  await l.tick()
  assert.equal(count('GetPointOfInterestState'), 2, 'the two places near the player only')
  assert.deepEqual(events[1], {full: false, changes: [{type: 'Cave', name: 'n', details: 'd', x: 1000, y: 0, state: 'VisibleDiscovered'}]})
  assert.deepEqual(await states(l), ['VisibleDiscovered', 'Hidden', 'Hidden'])
  clock += 55000
  await l.tick()
  assert.deepEqual(await states(l), ['VisibleDiscovered', 'Hidden', 'VisibleDiscovered'])

  // Light pace: the full read of 60 s comes after 180 s. Fast pace: after 30 s.
  const full = async after => { clock += after; const at = fs.statSync(LOG).size; await l.tick(); return fs.readFileSync(LOG).subarray(at).includes('PointOfInterestState') }
  factor = 3; assert.equal(await full(100000), false); assert.equal(await full(81000), true)
  factor = 0.5; assert.equal(await full(20000), false); assert.equal(await full(11000), true)
  factor = 1

  // Interface started during a game: the other reads, always due, take half of the time at most, or the places would come minutes late.
  {
    const {createPlaces} = require('../../web/server/live/places.cjs')
    let t = 0, others = 0
    const sixty = async (o, f) => { t += 60; return f === 'GetAllActorsOfClass' ? {OutActors: Array.from({length: 100}, (_, i) => 'P_' + i)} : {ReturnValue: f === 'K2_GetActorLocation' ? {X: Number(o.slice(2)), Y: 0} : 'v'} }
    const places = createPlaces({control: {call: sixty, read: async () => ({}), soft: async fn => fn(), logFrom: () => '', pausedNow: async () => false, log: null},
      now: () => t, every: ms => ms, game: () => ({players: 1}), stopped: () => false}, {gapMs: 0, refresh: async () => { t += 1500; others += 1500 }})
    await places.turn({since: 'S', build: '1', players: 1})
    assert.equal((await places.snapshot()).pois.length, 100)
    assert.ok(others > 0 && others <= t / 2 + 1500, `the other reads took ${others} ms of ${t}`)
  }

  // An incomplete answer, or the console commands off: each place is asked, and nothing is lost.
  for (const broken of ['cut', 'off']) {
    cut = broken === 'cut' ? 1 : 0; consoleOff = broken === 'off'
    calls = []
    const k = make()
    await k.tick()
    assert.deepEqual(await states(k), ['VisibleDiscovered', 'Hidden', 'VisibleDiscovered'], broken)
    assert.equal(count('GetPointOfInterestState'), 3, broken)
  }

  assert.deepEqual(['fast', 'normal', 'light', undefined].map(refresh => refreshPace({web: {refresh}})), [0.5, 1, 3, 1])
  assert.equal(defaults().web.refresh, 'normal')
  fs.rmSync(dir, {recursive: true, force: true})
  console.log('live-states.test.cjs: all tests passed')
})().catch(e => { console.error(e); process.exit(1) })
