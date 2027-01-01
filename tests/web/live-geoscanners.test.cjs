'use strict'
// Geo Scanners, live (build 27247824): text of CrAntennasOwner.AntennaContainer as the game writes it, then a charge
// from its start to its end, with a pause of the game, and a charge that is lost.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const {createLive} = require('../../web/server/live.cjs')
const {parseGeoscanners} = require('../../web/server/live/geoscanners.cjs')

const one = (id, state, x, y) => `(Antenna=(NetID=(Value=${id}),Entity=(ID=${id},CachedHandle=(Index=${id},SerialNumber=1))),State=${state},Spawners=((SpawnerID=803C),(Delay=20.000000,SpawnerID=DC64),(Delay=35.000000,SpawnerID=497F)),ChargingDuration=120.000000,FailDistanceInMeters=150.000000,UncoverSizeMultiplier=1.150000,AntennaLocation=(X=${x}.750000,Y=${y}.867188),ReplicationID=1,ReplicationKey=0)`
const text = states => '(AntennasData=(' + states.map((s, i) => one(15 + i, s, -386616 + i * 100000, -71919)).join(',') + '))'
assert.deepEqual(parseGeoscanners(text(['Infected']))[0], {id: 15, state: 'Infected', x: -386617, y: -71920, duration: 120, fail: 150, groups: [0, 20, 35]})
assert.deepEqual([parseGeoscanners(''), parseGeoscanners('(AntennasData=())'), parseGeoscanners(null)], [[], [], []])

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-geo-')), log = path.join(dir, 'game.log')
fs.writeFileSync(log, 'start\n')
let clock = 1e6, states = ['Infected', 'ReadyToCharge'], dilation = 1, reads = 0, at = [0, 0]
const W = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain'
const ok = data => ({ok: true, status: 200, text: async () => JSON.stringify(data)})
async function fetchImpl(url, opts) {
  const b = JSON.parse(opts.body), f = b.functionName, p = b.parameters || {}
  if (b.propertyName === 'PlayerArray') return ok({PlayerArray: ['P1']})
  if (f === 'GetGameState') return ok({ReturnValue: 'GS'})
  if (f === 'GetPawn') return ok({ReturnValue: 'PAWN'})
  if (f === 'K2_GetActorLocation') return ok({ReturnValue: {X: at[0], Y: at[1], Z: 0}})
  if (f === 'GetAllActorsOfClass') return ok({OutActors: []})
  if (f === 'GetGlobalTimeDilation') return ok({ReturnValue: dilation})
  if (f === 'ExecuteConsoleCommand' && p.Command === 'getall CrAntennasOwner AntennaContainer') {
    reads++
    fs.appendFileSync(log, `[2026]0) CrAntennasOwner ${W}:PersistentLevel.CrAntennasOwner_1.AntennaContainer = ${text(states)}\n`)
    return ok({})
  }
  return {ok: false, status: 400, text: async () => '{}'}
}
const gate = {online: true, players: 1, since: 'S', world: 'T', build: '1'}
const live = createLive({fetchImpl, gate: async () => gate, now: () => clock, gapMs: 0, gameLogFile: log, getallStepMs: 2, getallTries: 2,
  waveIntervalMs: 1e9, coresIntervalMs: 1e9, attackIdleMs: 1e9, progressIntervalMs: 1e9})
const view = () => live.geoscanners('T', 'S')
const turn = async ms => { clock += ms; await live.tick() }

;(async () => {
  try {
    await turn(0); await turn(3000)
    assert.deepEqual([view().total, view().byState, view().active], [2, {Infected: 1, ReadyToCharge: 1}, []])
    assert.equal(live.geoscanners('Other', 'S'), null)
    // Nobody near: once a minute. Someone near a scanner that can be charged: within seconds.
    const n = reads
    await turn(10000); assert.equal(reads, n)
    at = [-286616, -70000]; await live.players()
    await turn(100); assert.equal(reads, n + 1)
    // The charge starts between two reads.
    const before = clock
    states[1] = 'Charging'; await turn(3000)
    let g = view().active[0]
    assert.deepEqual([g.state, g.duration, g.fail, g.groups, g.since], ['Charging', 120, 150, [0, 20, 35], Math.round((before + clock) / 2)])
    // The game is paused for 6 s: the start moves by as much.
    dilation = 0.0001; await turn(3000); await turn(3000); dilation = 1
    assert.equal(view().active[0].since, g.since + 6000)
    // Charged, activated, then forgotten after a minute.
    states[1] = 'ReadyToActivate'; await turn(3000); assert.equal(view().active[0].state, 'ReadyToActivate')
    states[1] = 'Activated'; await turn(3000); assert.equal(view().active[0].state, 'Activated')
    await turn(61000); await turn(61000); assert.deepEqual(view().active, [])
    // Lost: too far away.
    states[1] = 'ReadyToCharge'; await turn(61000); await live.players(); states[1] = 'Charging'; await turn(3000)
    states[1] = 'ReadyToCharge'; await turn(3000); assert.equal(view().active[0].state, 'Failed')
    // Already charging at the first read: the start is not known. No player: nothing is read.
    gate.since = 'S2'; states[1] = 'Charging'; await turn(3000); await turn(3000)
    assert.equal(live.geoscanners('T', 'S2').active[0].since, null)
    const m = reads; gate.players = 0; await turn(120000); assert.equal(reads, m)
    console.log('PASS: Geo Scanners read in one command, charge dated, paused, finished, lost')
  } finally { fs.rmSync(dir, {recursive: true, force: true}) }
})().catch(e => { console.error(e); process.exit(1) })
