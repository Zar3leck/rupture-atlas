'use strict'
// Geo Scanners (22 December 2026, build 27247824): CrAntennasOwner.AntennaContainer, one console read of about 60 ms and 18 KiB of game
// log, gives for each of them its state (Infected, ReadyToCharge, Charging, ReadyToActivate, Activated), its place, the time its charge
// takes, the distance at which the charge is lost, and the delay of each group of enemies from the start of the charge.
// The game does not give when a charge started: it is dated between the two reads that saw the change.
const {ANTENNAS, ANTENNA_FIELD} = require('./control.cjs')

const num = v => (v !== undefined && Number.isFinite(Number(v)) ? Number(v) : null)

/** Text of AntennaContainer -> [{id, state, x, y, duration, fail, groups}], [] when it is not understood. */
function parseGeoscanners(text) {
  return String(text || '').split('(Antenna=').slice(1).map(part => {
    const g = re => { const m = re.exec(part); return m ? m[1] : undefined }
    const id = num(g(/Entity=\(ID=(\d+)/)), state = g(/[,(]State=(\w+)/)
    const x = num(g(/AntennaLocation=\(X=(-?[\d.]+)/)), y = num(g(/AntennaLocation=\(X=-?[\d.]+,Y=(-?[\d.]+)/))
    if (id === null || !state || x === null || y === null) return null
    // A group without a delay comes at once (the engine leaves out the values equal to zero).
    const groups = [...(g(/Spawners=\(((?:\([^()]*\),?)*)\)/) || '').matchAll(/\(([^()]*)\)/g)].map(m => num(/Delay=([\d.]+)/.exec(m[1])?.[1]) ?? 0).sort((a, b) => a - b)
    return {id, state, x: Math.round(x), y: Math.round(y), duration: num(g(/ChargingDuration=([\d.]+)/)), fail: num(g(/FailDistanceInMeters=([\d.]+)/)), groups}
  }).filter(Boolean)
}

// ctx: control, now, every, game; scope: the running world, or null; near: positions of the players at their last reading {at, list}.
function createGeoscanners({control, now, every, game, scope, near}, {geoIdleMs = 60000, geoNearMs = 3000, geoRetryMs = 60000, geoEndedMs = 60000} = {}) {
  let list = null, readAt = 0, nextAt = 0
  const charges = new Map()  // id -> {since: start of the charge or null, ended: {state, at} once it is over}
  // Someone within 200 m of a scanner that can be charged: its charge may start at any moment.
  const soon = () => list.some(a => /^(Charging|ReadyTo)/.test(a.state) && now() - near().at < 20000 && near().list.some(p => Math.hypot(p.x - a.x, p.y - a.y) < 20000))
  const charging = () => [...charges.values()].some(c => !c.ended)

  async function tick() {
    if (!scope() || !control.log || !(game().players > 0) || now() < nextAt) return
    const before = readAt
    nextAt = now() + every(geoNearMs)
    try {
      // The time of the world stops with the pause of the game: the charge too.
      if (charging() && await control.pausedNow()) {
        for (const c of charges.values()) if (!c.ended && c.since !== null) c.since += now() - before
        readAt = now()
        return
      }
      const next = parseGeoscanners((await control.getall(ANTENNAS, ANTENNA_FIELD))[0])
      if (!next.length) throw Error('No Geo Scanner in the answer')
      readAt = now()
      const old = new Map((list || []).map(a => [a.id, a.state]))
      for (const a of next) {
        const c = charges.get(a.id), was = old.get(a.id)
        if (a.state === 'Charging') { if (!c || c.ended) charges.set(a.id, {since: was && was !== 'Charging' ? Math.round((before + readAt) / 2) : null, ended: null}) }
        else if (c && !c.ended && a.state !== 'ReadyToActivate') c.ended = {state: a.state === 'Activated' ? 'Activated' : 'Failed', at: readAt}
        else if (!c && a.state === 'Activated' && was === 'ReadyToActivate') charges.set(a.id, {since: null, ended: {state: 'Activated', at: readAt}})
      }
      for (const [id, c] of charges) if (c.ended && readAt - c.ended.at > geoEndedMs) charges.delete(id)
      list = next
      nextAt = now() + every(charging() || soon() ? geoNearMs : geoIdleMs)
    } catch { nextAt = now() + geoRetryMs }
  }
  // {byState, total, active: charges in progress, then for a minute how they ended}
  function view() {
    if (!list) return null
    const byState = {}
    for (const a of list) byState[a.state] = (byState[a.state] || 0) + 1
    const active = list.filter(a => charges.has(a.id) || a.state === 'ReadyToActivate').map(({id, x, y, state, duration, fail, groups}) => {
      const c = charges.get(id)
      return {x, y, state: c && c.ended ? c.ended.state : state, duration, fail, groups, since: c ? c.since : null}
    })
    return {total: list.length, byState, active}
  }
  return {
    tick, view,
    busy: charging,
    // A player has just come near: read at the next turn instead of waiting for the idle interval.
    moved() { if (list && nextAt > now() + every(geoNearMs) && soon()) nextAt = 0 },
    reset() { list = null; readAt = 0; nextAt = 0; charges.clear() },
  }
}

module.exports = {createGeoscanners, parseGeoscanners}
