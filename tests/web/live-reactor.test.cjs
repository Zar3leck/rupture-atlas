'use strict'
// Forgotten Engine, live (build 27247824): state through CrMegamachinesSubsystem.GetMegamachineState, and while it is
// inactive the sequence of its main engine actor (State, GetProgress), read by direct calls only. During the last phase the engine went
// ReadyToStart -> Starting -> AlienFormDetected (an alien attack pauses it, progress frozen at 0.3504).

const assert = require('node:assert/strict')
const {createLive} = require('../../web/server/live.cjs')

let clock = 100000, state = 'Inactive', sequence = 'ReadyToStart', progress = 0, subsystemCalls = 0, engineCalls = 0
const gate = {online: true, players: 1, since: 'start-1', world: 'Test'}
const reply = (status, data) => ({ok: status === 200, status, text: async () => JSON.stringify(data)})
const SUB = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain:CrMegamachinesSubsystem_2147479498'
const ENGINE = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain/_Generated_/3805.ChimeraMain:PersistentLevel.BP_EngineControlStation_Sequencer_C_UAID_D85ED3'
async function fetchImpl(url, opts) {
  const body = JSON.parse(opts.body)
  const {objectPath, functionName, parameters} = body
  if (url.endsWith('/remote/object/property')) return body.objectPath === ENGINE && body.propertyName === 'State' ? reply(200, {State: sequence}) : reply(400, {})
  if (functionName === 'GetAllActorsOfClass') {
    if (parameters.ActorClass !== '/Script/Chimera.CrMegamachineMainEngine') return reply(200, {OutActors: []})
    engineCalls++
    return reply(200, {OutActors: [ENGINE]})
  }
  if (functionName === 'GetGlobalTimeDilation') return reply(200, {ReturnValue: 1})
  if (functionName === 'GetWorldSubsystem' && parameters.Class === '/Script/Chimera.CrMegamachinesSubsystem') { subsystemCalls++; return reply(200, {ReturnValue: SUB}) }
  if (functionName === 'GetMegamachineState' && objectPath === SUB) return reply(200, {ReturnValue: state})
  if (functionName === 'GetProgress' && objectPath === ENGINE) return reply(200, {ReturnValue: progress})
  if (functionName === 'GetProgressAsSeconds' && objectPath === ENGINE) return reply(200, {ReturnValue: progress * 119.7})
  return reply(400, {})
}
const live = createLive({fetchImpl, gate: async () => gate, now: () => clock, gapMs: 0,
  waveIntervalMs: 1e9, coresIntervalMs: 1e9, attackIdleMs: 1e9})

;(async () => {
  try {
    // The first cycle of a game start reads the places of interest; the live reads come with the next one.
    await live.tick()
    await live.tick()
    assert.deepEqual(live.reactor('Test', 'start-1'), {state: 'Inactive', sequence: 'ReadyToStart', progress: 0, seconds: 0})
    assert.equal(live.reactor('Other', 'start-1'), null)
    sequence = 'Starting'; progress = 0.2
    clock += 5000; await live.tick()
    assert.deepEqual(live.reactor('Test', 'start-1'), {state: 'Inactive', sequence: 'Starting', progress: 0.2, seconds: 23.9})
    sequence = 'AlienFormDetected'; progress = 0.350388
    clock += 5000; await live.tick()
    assert.deepEqual(live.reactor('Test', 'start-1'), {state: 'Inactive', sequence: 'AlienFormDetected', progress: 0.35, seconds: 41.9}, 'paused by an alien attack, rounded')
    clock += 3000; await live.tick()
    assert.equal(engineCalls, 1, 'the engine actor is found once')
    state = 'Active'
    clock += 5000; await live.tick()
    assert.deepEqual(live.reactor('Test', 'start-1'), {state: 'Active', sequence: null, progress: null, seconds: null}, 'once active, no sequence')
    assert.equal(subsystemCalls, 1, 'the subsystem is found once per game start')
    gate.since = 'start-2'
    clock += 5000; await live.tick(); await live.tick()
    assert.equal(subsystemCalls, 2, 'a new game start looks for the subsystem again')
  } finally {
    live.stop()
  }
})().catch(e => { console.error(e); process.exit(1) })
