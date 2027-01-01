'use strict'
// History of a game: where it stood each time it was saved, and what happened between two saves. A point is small on purpose (a
// few numbers), so that thousands can be kept; the events are worked out from the points, never stored.
// The container records a point at each save of the game (web/server/journey.cjs); the public site makes them from the saves a
// visitor opens.
const SaveJourney = (() => {
  // Thresholds worth a line: buildings standing, data points earned.
  const BUILT = [10, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 20000, 50000]
  const DATA = [1000, 5000, 10000, 25000, 50000, 100000, 250000, 500000, 1000000, 5000000]
  const SEARCHED = ['foundables', 'chests', 'story', 'cysts']
  const count = v => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0)

  /** Where a game stands: model of a save (model.js), instant of the save (ISO text). */
  function point(model, at) {
    const w = (model && model.world) || {}, corp = {}
    for (const c of Array.isArray(w.corporations) ? w.corporations : []) if (c && typeof c.name === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(c.name) && !c.hidden) corp[c.name] = count(c.level)
    const cores = Array.isArray(w.baseCores) ? w.baseCores : []
    return {
      at: typeof at === 'string' ? at : null, play: count(w.playtime), built: Array.isArray(model && model.buildings) ? model.buildings.length : 0, data: count(w.dataPoints), corp,
      cores: cores.length, core: cores.reduce((n, c) => Math.max(n, count(c && c.level)), 0),
      geo: (Array.isArray(w.geoscanners) ? w.geoscanners : []).filter(g => g && g.state === 'Activated').length,
      bases: (Array.isArray(w.abandonedBases) ? w.abandonedBases : []).filter(b => b && SEARCHED.some(k => b[k] && b[k][0] > 0)).length,
      reactor: !!(w.reactor && w.reactor.forgotten_Engine && w.reactor.forgotten_Engine !== 'Inactive'), players: Array.isArray(model && model.players) ? model.players.length : 0,
    }
  }
  const NUMBERS = ['built', 'data', 'cores', 'core', 'geo', 'bases', 'players']
  const same = (a, b) => NUMBERS.every(k => a[k] === b[k]) && a.reactor === b.reactor && JSON.stringify(a.corp) === JSON.stringify(b.corp)
  const valid = p => !!p && typeof p === 'object' && Number.isFinite(p.play) && NUMBERS.every(k => Number.isFinite(p[k])) && !!p.corp && typeof p.corp === 'object'

  /**
   * The points with one more, or null when it brings nothing new. A point is kept when something changed, or one hour of play after
   * the last one. A point from before the last one (an older save put back) takes the place of everything that came after it.
   */
  function add(points, p, keep = 4000) {
    if (!valid(p)) return null
    let list = points.filter(valid)
    if (list.length && p.play < list[list.length - 1].play) list = list.filter(x => x.play < p.play)
    const last = list[list.length - 1]
    if (last && list.length === points.length && same(last, p) && p.play < last.play + 3600) return null
    list.push(p)
    // Too many: every other point of the older half goes, the first one stays.
    if (list.length > keep) { const half = list.length >> 1; list = [list[0], ...list.slice(1, half).filter((_, n) => n % 2), ...list.slice(half)] }
    return list
  }
  /** Points of several saves in the order of the game, one per play time. */
  function merge(points) {
    const seen = new Map()
    for (const p of points.filter(valid)) seen.set(p.play, p)
    return [...seen.values()].sort((a, b) => a.play - b.play)
  }

  /** What happened, oldest first: [{at, play, kind, n, name}]. kind: start, core, coreLevel, corp, reactor, geo, bases, player, built, data. */
  function events(points) {
    const out = [], list = points.filter(valid)
    if (!list.length) return out
    const say = (p, kind, more = {}) => out.push({ at: p.at, play: p.play, kind, ...more })
    say(list[0], 'start')
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1], b = list[i]
      if (b.cores > a.cores) say(b, 'core', { n: b.cores })
      if (b.core > a.core) say(b, 'coreLevel', { n: b.core })
      for (const name of Object.keys(b.corp)) if (b.corp[name] > (a.corp[name] || 0)) say(b, 'corp', { name, n: b.corp[name] })
      if (b.reactor && !a.reactor) say(b, 'reactor')
      if (b.geo > a.geo) say(b, 'geo', { n: b.geo })
      if (b.bases > a.bases) say(b, 'bases', { n: b.bases })
      if (b.players > a.players) say(b, 'player', { n: b.players })
      for (const [kind, steps] of [['built', BUILT], ['data', DATA]]) { const top = steps.filter(s => a[kind] < s && b[kind] >= s).pop(); if (top) say(b, kind, { n: top }) }
    }
    return out
  }
  /** What a page shows: the last events, and how far back the history goes. */
  const summary = (points, most = 60) => { const list = points.filter(valid), all = events(list); return { points: list.length, since: list.length ? list[0].at : null, sincePlay: list.length ? list[0].play : null, events: all.slice(-most) } }

  return { point, add, merge, events, summary, valid }
})()
if (typeof module !== 'undefined' && module.exports) module.exports = SaveJourney
