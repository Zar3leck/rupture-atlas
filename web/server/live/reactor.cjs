'use strict'
// Forgotten Engine, live (16 December 2026, build 27247824): CrMegamachinesSubsystem.GetMegamachineState gives the same value as the
// save (megamachineDatas.forgotten_Engine, "Inactive" before the last phase); the subsystem object changes at each start.
// Its sequence (16 December 2026, during the last phase): the main engine actor (CrMegamachineMainEngine, one in the level) gives
// State (ReadyToStart, Starting, AlienFormDetected while an alien attack pauses it...) and GetProgress (0 to 1, frozen during the pause);
// ReplicatedProgress stays at 0 during the sequence: not used.
const {WORLD, none, stripEnum} = require('./control.cjs')

// ctx: control, now, every, game; scope: the running world, or null; started: called when its state changes.
function createReactor({control, now, every, game, scope}, {started = () => {}} = {}) {
  const {call, read, soft} = control
  let reactorObj = null, engineObj = null, reactorData = null, reactorAt = 0
  async function maybeReactor() {
    if (!scope() || now() < reactorAt) return
    // Every 5 s with players (the state changes only through them), every 30 s without.
    // Every 2 s during its sequence (3 calls), every 5 s with players otherwise, every 30 s without.
    const running = reactorData && reactorData.state === 'Inactive' && reactorData.progress > 0 && reactorData.progress < 1
    reactorAt = now() + every(game().players > 0 ? (running ? 2000 : 5000) : 30000)
    try {
      if (!reactorObj) {
        const r = (await call('/Script/Engine.Default__SubsystemBlueprintLibrary', 'GetWorldSubsystem', {ContextObject: WORLD, Class: '/Script/Chimera.CrMegamachinesSubsystem'})).ReturnValue
        if (none(r)) throw Error('The Forgotten Engine subsystem is not ready')
        reactorObj = r
      }
      const state = stripEnum((await call(reactorObj, 'GetMegamachineState', {InMegamachineType: 'Forgotten_Engine'})).ReturnValue)
      if (!state) throw Error('The game gave no Forgotten Engine state')
      // The sequence only matters before it is active (direct calls, no console read).
      let sequence = null, progress = null, seconds = null
      if (state === 'Inactive') {
        if (!engineObj) {
          const a = (await call('/Script/Engine.Default__GameplayStatics', 'GetAllActorsOfClass', {WorldContextObject: WORLD, ActorClass: '/Script/Chimera.CrMegamachineMainEngine'})).OutActors
          engineObj = Array.isArray(a) && a.length === 1 && !none(a[0]) ? a[0] : null
        }
        if (engineObj) {
          sequence = stripEnum((await soft(() => read(engineObj, 'State')))?.State)
          const p = (await soft(() => call(engineObj, 'GetProgress')))?.ReturnValue
          progress = typeof p === 'number' && Number.isFinite(p) ? Math.round(Math.max(0, Math.min(1, p)) * 1000) / 1000 : null
          // Sequence time (about 120 s for the whole sequence): the page animates the progress between two reads with it.
          const s = (await soft(() => call(engineObj, 'GetProgressAsSeconds')))?.ReturnValue
          seconds = typeof s === 'number' && Number.isFinite(s) && s >= 0 ? Math.round(s * 10) / 10 : null
          if (!sequence) engineObj = null
        }
      }
      // The Forgotten Engine has just started: it uncovers the map, whose places and markers are read again at once.
      if (reactorData && reactorData.state !== state) started()
      reactorData = {state, sequence, progress, seconds}
    } catch { reactorObj = null }
  }
  return {tick: maybeReactor, reset() { reactorObj = null; engineObj = null; reactorData = null; reactorAt = 0 }, view: () => reactorData}
}

module.exports = {createReactor}
