'use strict'
// What is worked out from the model of a save before it is shown: caves visited, what a player limited to their discovery may receive,
// buildings by kind, areas uncovered by the Geo Scanners, summaries. Shared by the web server of the container and the public site.
const SaveView = (() => {
  const Fog = typeof module !== 'undefined' && module.exports ? require('./fog.js') : SaveFog

  // ---- Caves visited by the players, from the gatherables the game depleted for good (permanentDepletedGatherables).
  // Every depleted gatherable of the save sits within 30 m (3,000 units, x and y only) of a cave entrance (measured on build 27247824).
  // The total of gatherables of a cave is unknown: a cave is "visited" as soon as one gatherable near it is depleted, never "emptied".
  const CAVE_RADIUS = 3000
  /**
   * caves: [{x, y}] points of interest of type Cave; depleted: [[x, y, z]] positions of the save.
   * Each depleted gatherable counts for the nearest cave within `radius`; the others count for nobody.
   * Returns an array parallel to `caves`: the number of depleted gatherables of each.
   */
  function depletedPerCave(caves, depleted, radius = CAVE_RADIUS) {
    const counts = new Array((caves || []).length).fill(0)
    for (const g of depleted || []) {
      if (!Array.isArray(g) || !Number.isFinite(g[0]) || !Number.isFinite(g[1])) continue
      let best = -1, bestD = radius
      for (let i = 0; i < caves.length; i += 1) {
        const d = Math.hypot(caves[i].x - g[0], caves[i].y - g[1])
        if (d <= bestD) { bestD = d; best = i }
      }
      if (best >= 0) counts[best] += 1
    }
    return counts
  }
  /** The points of interest with a `depleted` count (number, 0 for none) on each Cave. Other fields are kept as they are. */
  function withVisitedCaves(pois, depleted) {
    const list = pois || [], caveIdx = []
    list.forEach((p, i) => { if (p && p.type === 'Cave' && Number.isFinite(p.x) && Number.isFinite(p.y)) caveIdx.push(i) })
    if (!caveIdx.length) return list
    const counts = depletedPerCave(caveIdx.map(i => list[i]), depleted), out = list.slice()
    caveIdx.forEach((i, k) => { out[i] = { ...list[i], depleted: counts[k] } })
    return out
  }

  // ---- The map of the save as a player limited to their own discovery may receive it: what lies under their fog never leaves the server.
  /**
   * sv: model of the save, grid: fog of the player or null (nothing discovered).
   * The base cores stay: the game shows them to everyone. A hidden building on the same electricity network as a visible one keeps its
   * row without a place, so that the production and the consumption of that network stay right.
   */
  function discoveredPart(sv, grid) {
    const names = sv.buildingNames || [], rows = sv.buildings || [], grids = sv.grids || {}
    const show = rows.map(([n, x, y]) => names[n] === 'DA_BaseCore' || Fog.seen(grid, x, y))
    const networks = new Set(rows.flatMap((_, i) => (show[i] && grids[i] != null ? [grids[i]] : [])))
    const out = { buildings: [], places: [], loot: [], machines: {}, grids: {}, labels: {} }, places = sv.places || []
    rows.forEach(([n, x, y, l], i) => {
      const row = out.buildings.length
      if (!show[i]) {
        if (grids[i] == null || !networks.has(grids[i])) return
        out.buildings.push([n, null, null]); out.places.push(null); out.grids[row] = grids[i]
        return
      }
      out.buildings.push(l == null ? [n, x, y] : [n, x, y, out.loot.push(sv.loot[l]) - 1]); out.places.push(places[i] || null)
      for (const k of ['machines', 'grids', 'labels']) if ((sv[k] || {})[i] !== undefined) out[k][row] = sv[k][i]
    })
    out.rails = (sv.rails || []).filter(r => (r.pts || []).some(([x, y]) => Fog.seen(grid, x, y)))
    return out
  }

  // ---- What the players built, by kind, from the buildings of the save (entity config names such as DA_BaseCore) and the game data
  // (buildings.json: uiType and uiSubType of each BD_*). Kinds: base cores, production machines, extractors, power generators.
  const BUILT = {
    cores: b => b.uiType === 'Defensive' && b.uiSubType === 'BaseCore',
    producing: b => b.uiType === 'Producing',
    harvesting: b => b.uiType === 'Harvesting',
    energy: b => b.uiType === 'Energy',
  }
  /** ref: Map of the buildings of the game data by their id (BD_*). Null when something is missing. */
  function countBuilt(ref, names, buildings) {
    if (!ref || !Array.isArray(names) || !Array.isArray(buildings)) return null
    const kindOf = names.map(n => {
      const b = ref.get(String(n).replace(/^DA_/, 'BD_'))
      return b ? Object.keys(BUILT).find(k => BUILT[k](b)) || null : null
    })
    const out = Object.fromEntries(Object.keys(BUILT).map(k => [k, 0]))
    for (const e of buildings) { const k = Array.isArray(e) ? kindOf[e[0]] : null; if (k) out[k] += 1 }
    return out
  }

  // ---- Radius (cm) of the area uncovered around each activated Geo Scanner, measured in the fog common to every player of the save
  // (the scanner uncovers it for all).
  /** pois: places of the map; grids: the fog of each player of the save. Returns [{x, y, r}]. */
  function scannerRings(pois, grids) {
    const antennas = (pois || []).filter(p => p.type === 'Antena' && p.state === 'VisibleDiscovered')
    if (!antennas.length || !grids || !grids.length) return []
    const common = new Uint8Array(Fog.SIDE * Fog.SIDE)
    for (let i = 0; i < common.length; i += 1) common[i] = grids.every(g => g[i] > 0) ? 1 : 0
    const rings = []
    for (const a of antennas) {
      let r = 0
      for (let rm = 150; rm <= 320; rm += 10) {
        let ok = 0
        for (let k = 0; k < 72; k += 1) { const t = (k / 72) * 2 * Math.PI; ok += Fog.seen(common, a.x + Math.cos(t) * rm * 100, a.y + Math.sin(t) * rm * 100) ? 1 : 0 }
        if (ok / 72 > 0.97) r = rm; else if (rm > 160) break
      }
      if (r) rings.push({ x: a.x, y: a.y, r: r * 100 })
    }
    return rings
  }
  /** The area of every Geo Scanner: the one measured when it is activated, else the usual one, said to be an estimate. */
  function scannerAreas(pois, measured, usual) {
    const byPosition = new Map(measured.map(r => [`${r.x},${r.y}`, r]))
    return pois.filter(p => p.type === 'Antena').map(({ x, y }) => byPosition.get(`${x},${y}`) || { x, y, r: usual, estimated: true })
  }

  // ---- Summaries.
  function summarisePois(pois) {
    const out = {}
    for (const p of pois || []) {
      const t = String(p.type || 'Unknown'), e = out[t] || (out[t] = {}), s = String(p.state || 'Unknown')
      e[s] = (e[s] || 0) + 1
    }
    return out
  }
  function summariseGeo(list) {
    const byState = {}
    for (const g of list || []) { const s = String(g.state || 'Unknown'); byState[s] = (byState[s] || 0) + 1 }
    return { total: (list || []).length, byState }
  }
  /** Save timestamp "YYYYMMDDHHMMSS" (local time of the computer that saved) as an ISO instant, or null. */
  function saveInstant(ts) {
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(ts || ''))
    if (!m) return null
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]))
    return Number.isNaN(d.getTime()) ? null : d.toISOString()
  }
  const searchedBase = b => ['foundables', 'chests', 'story', 'cysts'].some(k => b[k] && b[k][0] > 0)

  return { CAVE_RADIUS, depletedPerCave, withVisitedCaves, discoveredPart, BUILT, countBuilt, scannerRings, scannerAreas, summarisePois, summariseGeo, saveInstant, searchedBase }
})()
if (typeof module !== 'undefined' && module.exports) module.exports = SaveView
