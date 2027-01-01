'use strict'
// Data points, levels and reputation of the corporations (console reads; parsed in ../corporation-progress.cjs).
const {parseProgress} = require('../corporation-progress.cjs')
const {CORPORATIONS} = require('./control.cjs')

// ctx: control (control.cjs), now, every (interval at the pace of the settings), game (last state of the game, from the supervisor),
// stopped.
function createCorporations({control, now, every, game, stopped}, {progressIntervalMs = 10000, progressRetryMs = 30000} = {}) {
  const {getall, pausedNow} = control
  // Read the balance on both sides of the corporations. A transfer can happen between the reads and
  // otherwise show credited reputation alongside the old balance. Retry once using the latest balance.
  async function readProgress() {
    let points = await getall(CORPORATIONS, 'DataPoints')
    for (let attempt = 0; attempt < 2 && points.length === 1; attempt++) {
      const container = await getall(CORPORATIONS, 'CorporationsContainer')
      if (container.length !== 1) return null
      const after = await getall(CORPORATIONS, 'DataPoints')
      if (after.length === 1 && points[0] === after[0]) return parseProgress(after[0], container[0])
      points = after
    }
    return null
  }

  // Publish a complete snapshot or fall back to the save.
  let progressData = null, progressSession = null, nextProgressAt = 0
  async function maybeProgress() {
    const g = game()
    const key = g?.online && !g.mode && g.world ? JSON.stringify([g.world, g.since]) : null
    if (key !== progressSession) {
      progressSession = key
      progressData = null
      nextProgressAt = 0
    }
    if (!key || stopped() || !control.log || !(g.players > 0) || now() < nextProgressAt) return
    nextProgressAt = now() + every(progressIntervalMs)
    if (await pausedNow()) return
    try {
      const data = await readProgress()
      if (!data) throw Error('Incomplete world progress')
      progressData = {...data, world: g.world, since: g.since, readAt: now()}
    } catch (e) {
      progressData = null
      nextProgressAt = /refused the request \(400\)/.test(e.message) ? Infinity : now() + progressRetryMs
    }
  }

  return {
    tick: maybeProgress,
    // The data points now, or null when the game does not give them (points-live.cjs). Shown without waiting for the next reading.
    async points() {
      if (!control.log) return null
      try {
        const v = await getall(CORPORATIONS, 'DataPoints')
        if (v.length !== 1 || !/^\d+$/.test(v[0]) || !Number.isSafeInteger(Number(v[0]))) return null
        if (progressData) progressData = {...progressData, dataPoints: Number(v[0])}
        return Number(v[0])
      } catch { return null }
    },
    // Complete and recent values of this run of this world, or null (the page then uses the save).
    view(world, since) {
      const p = progressData
      if (!p || p.world !== world || p.since !== since || now() - p.readAt > 3 * every(progressIntervalMs)) return null
      return p
    },
  }
}

module.exports = {createCorporations}
