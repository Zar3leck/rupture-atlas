'use strict'
// Base cores under attack (essay of 14 December 2026): the game logs nothing and saves nothing at an attack, but the infection of a
// core it has loaded rises live (GetCurrentInfection: 0, then up to 3 when the core is lost). Only the cores near a player exist as
// actors, which is where an attack happens (it follows an upgrade). Read-only: the list of cores once a minute, their infection
// every coresIntervalMs, only while a player is connected and the world runs. An actor that vanished makes the list read again.
const {WORLD, r1} = require('./control.cjs')

// ctx: control (control.cjs), now, every (interval at the pace of the settings), game (last state of the game, from the supervisor),
// stopped.
function createCores({control, now, every, game, stopped}, {coresIntervalMs = 10000, coresListMs = 60000} = {}) {
  const {call, soft, pausedNow} = control
  let coresData = null, coreActors = null, coresAt = 0, inCores = false
  async function readCores() {
    if (!coreActors || now() - coreActors.at >= every(coresListMs)) {
      const {OutActors} = await call('/Script/Engine.Default__GameplayStatics', 'GetAllActorsOfClass',
        {WorldContextObject: WORLD, ActorClass: '/Script/Chimera.CrBuildingActorBase'})
      if (!Array.isArray(OutActors)) throw Error('The game did not list its buildings')
      const list = []
      for (const a of OutActors.filter(p => /BP_BaseCore_C/.test(String(p)))) {
        const loc = (await call(a, 'K2_GetActorLocation')).ReturnValue
        if (loc) list.push({path: a, x: r1(loc.X), y: r1(loc.Y)})
      }
      coreActors = {at: now(), list}
    }
    const cores = []
    let gone = false
    for (const c of coreActors.list) {
      const v = await soft(async () => (await call(c.path, 'GetCurrentInfection')).ReturnValue)
      if (typeof v !== 'number' || !Number.isFinite(v)) { gone = true; continue }
      // The heat a fire wave leaves in it, 0 to 600: told only while there is some. A core that does not answer keeps its infection.
      const heat = await soft(async () => (await call(c.path, 'GetCurrentTemperature')).ReturnValue)
      cores.push({x: c.x, y: c.y, infection: Math.round(v * 100) / 100, ...(typeof heat === 'number' && heat >= 1 ? {heat: Math.round(heat), heatAt: now()} : {})})
    }
    if (gone) coreActors = null
    return cores
  }
  async function maybeCores() {
    const g = game()
    if (inCores || stopped() || !g || !g.online) return
    if (!((Number(g.players) || 0) > 0)) { coresData = null; return }
    if (now() - coresAt < every(coresIntervalMs)) return
    inCores = true
    try {
      coresAt = now()
      if (await pausedNow()) return
      coresData = {cores: await readCores(), readAt: now()}
    } catch { coreActors = null } finally { inCores = false }
  }
  return {
    tick: maybeCores,
    // The cores lost among those read, as a text that changes when one is lost or given back; null when nothing was read.
    lost: () => (coresData ? coresData.cores.filter(c => c.infection >= 2.995).map(c => c.x + ',' + c.y).sort().join(' ') : null),
    reset() { coresData = null; coreActors = null },
    // Instant: the infection of the loaded base cores (0 to 3). ageSec is the age of the reading.
    view() {
      if (!coresData) return {available: false, cores: []}
      return {available: true, cores: coresData.cores, ageSec: Math.max(0, Math.round((now() - coresData.readAt) / 1000))}
    },
  }
}

module.exports = {createCores}
