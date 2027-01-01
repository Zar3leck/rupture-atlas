'use strict'
// Relief of the map (option "In relief"): the ground of the game drawn in 3D (WebGL 2, no dependencies) under the
// layers of map.js. This file only knows the ground and the camera: map.js gives it the pictures (tiles and fog) and draws the icons,
// the lines and the names on top with project(). The relief therefore never shows more than the flat map.
// Ground and shapes (26 December 2026, see assets/terrain/ORIGIN.md): the bare ground of the game every 8 m (ground-bare-8m.bin) and,
// on it, the shapes of the game at their places: structures (structures.*), rocks, cliffs and ore (rocks.*, by squares of 512 m).
// Without those files, the surface measured in the game (relief-8m.bin) is drawn alone, as before.
const MapRelief = (() => {
  const URL_GROUND = '/assets/terrain/relief-8m.bin', URL_ROCK = '/assets/terrain/rock-cliff.jpg', URL_METAL = '/assets/terrain/metal-hull.jpg', URL_GRAVEL = '/assets/terrain/ground-gravel.jpg', URL_MOSS = '/assets/terrain/ground-moss.jpg', URL_FIRE = '/assets/terrain/ground-fire.jpg', URL_FINE = '/assets/terrain/relief-fine', URL_BUILT = '/assets/terrain/structures', URL_ROCKS = '/assets/terrain/rocks', URL_BARE = '/assets/terrain/ground-bare-8m.bin', URL_SKINS = '/assets/terrain/skins.jpg', URL_CUT = '/assets/terrain/skins-cut.jpg', URL_KIT = '/assets/terrain/kit', URL_OPEN = '/assets/terrain/openings.png', URL_COVER = '/assets/terrain/ground-cover.png', URL_TINT = '/assets/terrain/ground-tint.png'
  const X0 = -480000, Y0 = -380000, STEP = 800, N = 751, SIZE = 600000, CELLS = 50
  // Fine squares: T cells of 8 m a side, S points a side every FINE cm; NT squares across the map.
  const T = 16, S = 65, FINE = 200, TILE = T * STEP, NT = Math.ceil((N - 1) / T)
  const FOV = 22.5 * Math.PI / 180, TILT = 55 * Math.PI / 180, TILT_MOST = 84 * Math.PI / 180, SUN = [-0.45, -0.35, 0.82], HAZE = [.46, .52, .58], ZENITH = [.16, .24, .36]
  const height = v => 100 + (v - 32768) * 3.125

  let grid = null, top = null, loading = null, fine = null, built = null, rocks = null, kit = null, placed = [], placedAt = 0
  // The state of the planet in the cycle of the wave of the game. grow: how far the regrowth is (0 burnt, 1 calm); fire: 1 while it burns.
  // Everything comes back at its own pace, by the curves of the game (C_…Growback…, a start and an end in the progress of its regrowth
  // stage): the ground first, then the moss, the plants last. Which curve a plant follows is the one of its material in the game.
  const CURVES = { ground: [.35, 1], moss: [.57, 1], plant: [.8355, 1], bark: [.81, 1], azalea: [.82, 1], polifruit: [.71, 1], cave: [0, .1], fruit: [.85, 1], sulheart: [.015, .25] }
  const CURVE_OF = [[/CrookedTree_Single|CrookedBranch/, 'bark'], [/AlpineAzalea|Angelica|NootkaLupine/, 'azalea'], [/Polifruit/, 'polifruit'], [/Rhubarb/, 'cave'], [/WoolyMoss/, 'fruit'], [/Sulheart/, 'sulheart'], [/MossCluster/, 'moss'], [/Infection_|Cave_Heart$/, null]]
  const curveOf = name => { const c = CURVE_OF.find(([p]) => p.test(name)); return c ? c[1] : 'plant' }
  let season = { grow: 1, fire: 0 }
  const grown = (curve, s = season) => { if (!curve) return 1; const [a, b] = CURVES[curve]; return Math.min(1, Math.max(0, (s.grow - a) / (b - a))) }
  // What the shaders take: the ground grown back, the fire, the moss of the rocks grown back, and how charred the planet still is.
  const seasonOf = () => [grown('ground'), season.fire, grown('moss'), 1 - Math.min(1, season.grow / CURVES.ground[0])]
  // How much the 3D view draws: 0 light (for a small computer: fewer rocks, no small plants, a coarser picture), 1 normal, 2 fine.
  let detail = 1
  function setDetail(n) { detail = Math.min(2, Math.max(0, Math.round(Number(n)) || 0)) }
  function setSeason(s) { season = { grow: Math.min(1, Math.max(0, Number(s && s.grow) || 0)), fire: Math.min(1, Math.max(0, Number(s && s.fire) || 0)) } }
  // The bytes of a data file. The public site stores these files gzipped under the same name, to fit its host
  // one that starts with the gzip mark is inflated here; the container serves them as they are.
  async function raw(r) {
    const b = await r.arrayBuffer(), u = new Uint8Array(b, 0, Math.min(2, b.byteLength))
    if (u[0] !== 0x1f || u[1] !== 0x8b || typeof DecompressionStream !== 'function') return b
    return unfilter(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
  }
  // Before gzip the site may reorder the bytes so that they compress better: the mark 'RAF1', a mode (1: the bytes of
  // each group of `step` are gathered by rank, 2: the same after the difference with the group before), the step, the
  // length, then the bytes. Undone here, to the exact original.
  function unfilter(b) {
    const u = new Uint8Array(b)
    if (u.length < 10 || u[0] !== 0x52 || u[1] !== 0x41 || u[2] !== 0x46 || u[3] !== 0x31) return b
    const mode = u[4], k = u[5], len = new DataView(b).getUint32(6, true), rows = Math.floor(len / k), out = new Uint8Array(len), src = u.subarray(10)
    for (let j = 0; j < k; j++) {
      const col = j * rows
      if (mode === 2) { let acc = 0; for (let i = 0; i < rows; i++) { acc = (acc + src[col + i]) & 255; out[i * k + j] = acc } }
      else for (let i = 0; i < rows; i++) out[i * k + j] = src[col + i]
    }
    out.set(src.subarray(rows * k, len), rows * k)
    return out.buffer
  }
  function load() {
    loading ||= fetch(URL_GROUND, { credentials: 'same-origin' }).then(async r => {
      if (!r.ok) throw new Error('ground ' + r.status)
      const b = await raw(r)
      if (b.byteLength !== N * N * 2) throw new Error('ground size')
      grid = new Uint16Array(b); top = grid
      // The fine squares are a bonus: without them the relief is drawn from the grid alone.
      try {
        const [meta, bin] = await Promise.all([fetch(URL_FINE + '.json', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : null), fetch(URL_FINE + '.bin', { credentials: 'same-origin' }).then(r => r.ok ? raw(r) : null)])
        setFine(meta, bin)
      } catch { fine = null }
      // The structures of the level (the Forgotten Engine, its pipes, the outposts): the shapes of the game itself, a bonus too.
      try {
        const [meta, bin] = await Promise.all([fetch(URL_BUILT + '.json', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : null), fetch(URL_BUILT + '.bin', { credentials: 'same-origin' }).then(r => r.ok ? raw(r) : null)])
        setStructures(meta, bin)
      } catch { built = null }
      // The rocks, cliffs and ore of the level, the shapes of the game too. With them the ground is the bare ground of the game
      // (nothing measured from the sky any more: no stretched rock, no needle), and the rocks stand on it as in the game.
      try {
        const get = (u, json) => fetch(u, { credentials: 'same-origin' }).then(r => r.ok ? (json ? r.json() : raw(r)) : null)
        const [meta, shapes, far, bare] = await Promise.all([get(URL_ROCKS + '.json', true), get(URL_ROCKS + '.bin'), get(URL_ROCKS + '-far.bin'), get(URL_BARE)])
        setRocks(meta, shapes, far)
        if (rocks && bare && bare.byteLength === N * N * 2) { grid = new Uint16Array(bare); fine = null }
      } catch { rocks = null }
      // The models of every building of the game, to draw what the players built.
      try {
        const [meta, bin] = await Promise.all([fetch(URL_KIT + '.json', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : null), fetch(URL_KIT + '.bin', { credentials: 'same-origin' }).then(r => r.ok ? raw(r) : null)])
        setKit(meta, bin)
      } catch { kit = null }
    }).catch(e => { loading = null; throw e })
    return loading
  }
  /**
   * Structures: meta {version: 4, models: [{name, vertices, indices, box: [x0, y0, z0, x1, y1, z1], poses}]} and the file: for each
   * model its points (Int16 x 3, -32767 to 32767 across its box), their colours (4 bytes a point: the tint of the material of the
   * game there), their normals (Int8 x 3 and a spare byte), their places on the texture (Int16 x 2, in 1/1024), its triangles (the fourth byte of
   * a colour is the rank of the texture of the game in skins.jpg, 255 for none) (Uint16), padding to 4 bytes, then its poses
   * (Float32 x 12 each: the X, Y and Z axes of the model in the world, then its place, in cm). A file that does not fit is refused.
   */
  const CHUNK = 51200
  function setStructures(meta, bin) {
    built = null
    if (!meta || !bin || meta.version !== 4 || !Array.isArray(meta.models)) return
    let at = 0
    const models = []
    for (const m of meta.models) {
      const head = m.vertices * 18 + m.indices * 2, padded = head + (4 - head % 4) % 4, size = padded + m.poses * 48
      if (!(m.vertices > 0 && m.indices > 0 && m.poses > 0) || at + size > bin.byteLength) return
      const all = new Float32Array(bin.slice(at + padded, at + size)), order = Array.from({ length: m.poses }, (_, k) => k)
      // Poses grouped by square of the map, so that only the squares in view are drawn.
      const key = k => Math.floor((all[k * 12 + 9] - X0) / CHUNK) + Math.floor((all[k * 12 + 10] - Y0) / CHUNK) * 64
      order.sort((a, b) => key(a) - key(b))
      const placed = new Float32Array(all.length), chunks = []
      order.forEach((k, n) => { placed.set(all.subarray(k * 12, k * 12 + 12), n * 12); const c = key(k), last = chunks[chunks.length - 1]; if (last && last.key === c) last.count++; else chunks.push({ key: c, first: n, count: 1 }) })
      const reach = Math.hypot(m.box[3] - m.box[0], m.box[4] - m.box[1], m.box[5] - m.box[2])
      models.push({ ...m, points: new Int16Array(bin.slice(at, at + m.vertices * 6)), colours: new Uint8Array(bin.slice(at + m.vertices * 6, at + m.vertices * 10)), normals: new Int8Array(bin.slice(at + m.vertices * 10, at + m.vertices * 14)), skin: new Int16Array(bin.slice(at + m.vertices * 14, at + m.vertices * 18)), triangles: new Uint16Array(bin.slice(at + m.vertices * 18, at + head)), placed, chunks, reach })
      at += size
    }
    if (at !== bin.byteLength) return
    built = { models }
  }
  /**
   * Kit of the buildings: meta {version: 2, models: [{name, vertices, indices, box}], sheets: {sheet of the game: [[rank of a
   * model, 12 numbers: the axes then the place of that part in the building, as the plan of the game assembles it]]}} and the models, as for the structures without poses. setBuilt gives what stands on the map from the save: [sheet, x,
   * y, z (null: on the ground), the turn as a quaternion x, y, z, w, and what glows (0 nothing, 1 an obelisk awake, 2 a geoscanner at
   * work, 3 infected)] each; every model of the sheet is drawn at that place. A pose is 13 numbers: the three axes, the place, the glow.
   */
  function setKit(meta, bin) {
    kit = null
    if (!meta || !bin || meta.version !== 2 || !Array.isArray(meta.models) || !meta.sheets) return
    let at = 0
    const models = []
    for (const m of meta.models) {
      const head = m.vertices * 18 + m.indices * 2, size = head + (4 - head % 4) % 4
      if (!(m.vertices > 0 && m.indices > 0) || at + size > bin.byteLength) return
      models.push({ ...m, points: new Int16Array(bin.slice(at, at + m.vertices * 6)), colours: new Uint8Array(bin.slice(at + m.vertices * 6, at + m.vertices * 10)), normals: new Int8Array(bin.slice(at + m.vertices * 10, at + m.vertices * 14)), skin: new Int16Array(bin.slice(at + m.vertices * 14, at + m.vertices * 18)), triangles: new Uint16Array(bin.slice(at + m.vertices * 18, at + head)) })
      at += size
    }
    if (at !== bin.byteLength || Object.values(meta.sheets).some(l => !Array.isArray(l) || l.some(p => !Array.isArray(p) || p.length !== 13 || !models[p[0]] || !p.every(Number.isFinite)))) return
    kit = { models, sheets: meta.sheets }
  }
  function setBuilt(list) { placed = Array.isArray(list) ? list : []; placedAt++ }
  // ---- What is drawn many times --------------------------------------------------------------------------------------------------
  // A base has some 23,000 joints of platforms and the map hundreds of thousands of rocks: all drawn whole, an image was made of
  // up to 500 million triangles (measured on 1 January 2027, 4 images a second). Each thing is now drawn in the shape its size on the
  // screen deserves, only where the screen shows it, and all those of one model in one go.
  /** The triangles of a model, from whole to a mere outline, in one list: {index, parts: [[place in bytes, number of indices] x 4]}. */
  function levels(m) {
    const size = [0, 1, 2].map(k => Math.max(1e-3, m.box[k + 3] - m.box[k])), most = Math.max(...size), P = m.points, whole = m.triangles
    // How much of the surface each point holds, and its colour: a light shape takes the colour most of the surface has there.
    const held = new Float32Array(m.vertices), V = (v, k) => P[v * 3 + k] * size[k]
    for (let i = 0; i + 2 < whole.length; i += 3) {
      const [a, b, c] = [whole[i], whole[i + 1], whole[i + 2]], u = [0, 1, 2].map(k => V(b, k) - V(a, k)), w = [0, 1, 2].map(k => V(c, k) - V(a, k))
      const area = Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0])
      held[a] += area; held[b] += area; held[c] += area
    }
    // Points close to each other become one of them: among the farthest from the middle (a light shape keeps its full width), the one
    // whose colour is nearest to the colour of that part. Seen from afar, platforms shrank, then took the black of their grooves
    //. What is not flat keeps its two sides.
    const gathered = n => {
      const parts = size.map(k => Math.min(63, Math.max(k > most * .12 ? 2 : 1, Math.round(k / most * n)))), cells = new Map(), to = new Uint16Array(m.vertices), out = [], seen = new Set()
      const far = v => V(v, 0) ** 2 + V(v, 1) ** 2 + V(v, 2) ** 2
      for (let v = 0; v < m.vertices; v++) {
        let key = 0
        for (let k = 0; k < 3; k++) key = key * 64 + Math.min(parts[k] - 1, Math.max(0, Math.floor((P[v * 3 + k] / 65534 + .5) * parts[k])))
        if (!cells.has(key)) cells.set(key, { list: [], far: 0, held: 0, colour: [0, 0, 0] })
        const cell = cells.get(key)
        cell.list.push(v); cell.far = Math.max(cell.far, far(v)); cell.held += held[v]
        for (let k = 0; k < 3; k++) cell.colour[k] += m.colours[v * 4 + k] * held[v]
      }
      for (const cell of cells.values()) {
        let best = cell.list[0], least = Infinity
        for (const v of cell.list) {
          if (far(v) < cell.far * .8) continue
          const d = [0, 1, 2].reduce((t, k) => t + (m.colours[v * 4 + k] - cell.colour[k] / (cell.held || 1)) ** 2, 0)
          if (d < least) { least = d; best = v }
        }
        for (const v of cell.list) to[v] = best
      }
      for (let i = 0; i + 2 < whole.length; i += 3) {
        const a = to[whole[i]], b = to[whole[i + 1]], c = to[whole[i + 2]]
        if (a === b || b === c || a === c) continue
        const key = [a, b, c].sort((x, y) => x - y).join()
        if (!seen.has(key)) { seen.add(key); out.push(a, b, c) }
      }
      return out
    }
    // Leaves are small cards that do not touch each other: one in so many is kept whole.
    const cards = every => {
      const up = Uint16Array.from({ length: m.vertices }, (_, v) => v), top = v => { while (up[v] !== v) v = up[v] = up[up[v]]; return v }, out = [], rank = new Map()
      for (let i = 0; i + 2 < whole.length; i += 3) { const a = top(whole[i]); up[top(whole[i + 1])] = a; up[top(whole[i + 2])] = a }
      for (let i = 0; i + 2 < whole.length; i += 3) { const a = top(whole[i]); if (!rank.has(a)) rank.set(a, rank.size); if (rank.get(a) % every === 0) out.push(whole[i], whole[i + 1], whole[i + 2]) }
      return out
    }
    const lists = [whole], parts = []
    for (const light of m.cut ? [cards(2), cards(5), cards(10)] : [gathered(13), gathered(5), gathered(3)]) { const last = lists[lists.length - 1]; lists.push(light.length >= 3 && light.length < last.length * .75 ? light : last) }
    const kept = [...new Set(lists)], index = new Uint16Array(kept.reduce((n, l) => n + l.length, 0)), place = new Map()
    let n = 0
    for (const l of kept) { place.set(l, n * 2); index.set(l, n); n += l.length }
    for (const l of lists) parts.push([place.get(l), l.length])
    return { index, parts }
  }
  /**
   * Poses sorted by squares of 64 m, then by model, the largest first: {poses, cells: [{x, y, z, r, runs: [{model, rank, first, count,
   * sizes}]}]}. groups: [{model, rank, first, count}]; poses: bytes, a pose every stride, its place at byte `at` (Float32 x 3);
   * sizeOf(model, byte of the pose) -> its width in cm.
   */
  const CELL = 6400
  function crowd(groups, poses, stride, at, sizeOf) {
    const view = new DataView(poses.buffer, poses.byteOffset, poses.byteLength), by = new Map()
    for (const g of groups) for (let i = g.first; i < g.first + g.count; i++) {
      const o = i * stride, x = view.getFloat32(o + at, true), y = view.getFloat32(o + at + 4, true), key = Math.floor(x / CELL) * 65536 + Math.floor(y / CELL)
      let cell = by.get(key)
      if (!cell) by.set(key, cell = { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity], most: 0, runs: new Map() })
      const z = view.getFloat32(o + at + 8, true), size = sizeOf(g.model, o), at3 = [x, y, z], name = g.model * 4 + (g.rank || 0)
      for (let k = 0; k < 3; k++) { if (at3[k] < cell.lo[k]) cell.lo[k] = at3[k]; if (at3[k] > cell.hi[k]) cell.hi[k] = at3[k] }
      if (size > cell.most) cell.most = size
      if (!cell.runs.has(name)) cell.runs.set(name, { model: g.model, rank: g.rank || 0, list: [] })
      cell.runs.get(name).list.push([size, o])
    }
    const out = new Uint8Array(poses.byteLength), cells = []
    let n = 0
    for (const { lo, hi, most, runs } of by.values()) cells.push({
      x: (lo[0] + hi[0]) / 2, y: (lo[1] + hi[1]) / 2, z: (lo[2] + hi[2]) / 2, r: Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2 + most,
      runs: [...runs.values()].map(({ model, rank, list }) => {
        list.sort((a, b) => b[0] - a[0])
        const first = n
        for (const [, o] of list) out.set(poses.subarray(o, o + stride), n++ * stride)
        return { model, rank, first, count: list.length, sizes: Float32Array.from(list, l => l[0]) }
      }),
    })
    return { poses: out, cells, stride }
  }
  /** Width of the ball around a model: twice its farthest corner from the point it is placed by. */
  const wide = m => 2 * Math.hypot(...[0, 1, 2].map(k => Math.max(Math.abs(m.box[k]), Math.abs(m.box[k + 3]))))
  /** How many of the sizes (largest first) are at least this one. */
  function atLeast(sizes, v) { let a = 0, b = sizes.length; while (a < b) { const m = (a + b) >> 1; if (sizes[m] >= v) a = m + 1; else b = m } return a }
  /**
   * What the camera shows of a crowd, added to picks: Map(model * 4 + level -> [[poses, first, count], ...]). steps: widths on the screen,
   * in points, from which a thing takes each of its levels, the last one being the least that is drawn. keep(run, cell): left out when false.
   */
  function pick(c, { poses, cells, stride }, steps, picks, keep = null) {
    for (const cell of cells) {
      const near = c.sees(cell.x, cell.y, cell.z, cell.r)
      if (!near) continue
      for (const run of cell.runs) {
        if (run.sizes[0] * c.f < steps[3] * near || (keep && !keep(run, cell))) continue
        let from = 0
        for (let level = 0; level < 4; level++) {
          const to = atLeast(run.sizes, steps[level] * near / c.f)
          if (to > from) { const name = run.model * 4 + level; if (!picks.has(name)) picks.set(name, []); picks.get(name).push(poses.subarray((run.first + from) * stride, (run.first + to) * stride)); from = to }
        }
      }
    }
    return picks
  }
  /** Poses (Float32 x 13 each) of each model of the kit for what was built: Map(rank of the model -> Float32Array). */
  function kitPoses() {
    const by = new Map()
    if (!kit) return by
    for (const [sheet, x, y, high, qx = 0, qy = 0, qz = 0, qw = 1, glow = 0] of placed) {
      const models = kit.sheets[glow === 2 && kit.sheets[sheet + '#Open'] ? sheet + '#Open' : sheet], z = high == null ? standing(x, y) : high
      if (!models || ![x, y, z, qx, qy, qz, qw].every(Number.isFinite)) continue
      const n = Math.hypot(qx, qy, qz, qw) || 1, a = qx / n, b = qy / n, c = qz / n, w = qw / n
      // The axes of the building in the world, then each part at its place in the building.
      const X = [1 - 2 * (b * b + c * c), 2 * (a * b + w * c), 2 * (a * c - w * b)], Y = [2 * (a * b - w * c), 1 - 2 * (a * a + c * c), 2 * (b * c + w * a)], Z = [2 * (a * c + w * b), 2 * (b * c - w * a), 1 - 2 * (a * a + b * b)], P = [x, y, z]
      const into = (u, v, t, o) => [0, 1, 2].map(i => u * X[i] + v * Y[i] + t * Z[i] + (o ? P[i] : 0))
      for (const [k, ...l] of models) {
        if (!by.has(k)) by.set(k, [])
        by.get(k).push(...into(l[0], l[1], l[2]), ...into(l[3], l[4], l[5]), ...into(l[6], l[7], l[8]), ...into(l[9], l[10], l[11], true), 1 + (Number(glow) || 0))
      }
    }
    for (const [k, v] of by) by.set(k, new Float32Array(v))
    return by
  }
  /**
   * Rocks: meta {version: 2, chunk, models: [{name, vertices, indices, box}], far: [[square, [[model, count], ...]], ...], chunks:
   * [square, ...]}, the shapes (as for the structures, without poses) and the large rocks of the whole map: 24 bytes a pose (place
   * Float32 x 3, turn as a quaternion Int8 x 4, size Uint16 x 3 in 1/256, model Uint16), in the order of meta.far. The other rocks
   * come square by square (rocks/<x>_<y>.bin), asked for when the map shows the place.
   */
  function setRocks(meta, shapes, far) {
    rocks = null
    if (!meta || !shapes || !far || meta.version !== 2 || meta.chunk !== CHUNK || !Array.isArray(meta.models) || !Array.isArray(meta.far)) return
    let at = 0
    const models = []
    for (const m of meta.models) {
      const head = m.vertices * 14 + m.indices * 2, size = head + (4 - head % 4) % 4
      if (!(m.vertices > 0 && m.indices > 0) || at + size > shapes.byteLength) return
      models.push({ ...m, points: new Int16Array(shapes.slice(at, at + m.vertices * 6)), colours: new Uint8Array(shapes.slice(at + m.vertices * 6, at + m.vertices * 10)), skin: new Int16Array(shapes.slice(at + m.vertices * 10, at + m.vertices * 14)), triangles: new Uint16Array(shapes.slice(at + m.vertices * 14, at + head)), reach: Math.hypot(m.box[3] - m.box[0], m.box[4] - m.box[1], m.box[5] - m.box[2]) })
      at += size
    }
    let count = 0
    const groups = []
    for (const [key, list] of meta.far) for (const [model, n] of list) { if (!models[model]) return; groups.push({ key, model, first: count, count: n }); count += n }
    if (at !== shapes.byteLength || count * 24 !== far.byteLength) return
    rocks = { models, far: new Uint8Array(far), groups, chunks: new Set(meta.chunks || []) }
  }
  /** A square of rocks as it comes from the server: [{model, rank (1 middle, 2 small), first, count}] and its poses. Null if it does not fit. */
  function readRocks(bin) {
    if (!bin || bin.byteLength < 4) return null
    const view = new DataView(bin), n = view.getUint32(0, true), groups = []
    let first = 0
    if (4 + n * 8 > bin.byteLength) return null
    for (let k = 0; k < n; k++) { const count = view.getUint32(8 + k * 8, true); groups.push({ model: view.getUint16(4 + k * 8, true), rank: view.getUint16(6 + k * 8, true), first, count }); first += count }
    if (4 + n * 8 + first * 24 !== bin.byteLength) return null
    return { groups, poses: new Uint8Array(bin, 4 + n * 8) }
  }
  /**
   * Fine squares: meta {version: 3, step, cells, side, tiles: [[i, j, hanging]]} and the file: one sheet of ground a square, in the
   * order of the list; then for each square with something hanging over its ground the list of those points (rank in the square
   * with its high bit set when it is metal, top, underside); then for each square twice 530 bytes, a bit a point: ground of metal, then
   * ground covered by something that hangs over it.
   */
  function setFine(meta, bin) {
    fine = null
    if (!meta || !bin || meta.version !== 3 || meta.step !== FINE || meta.cells !== T || meta.side !== S || !Array.isArray(meta.tiles)) return
    const count = meta.tiles.length, hanging = meta.tiles.reduce((n, t) => n + t[2], 0), words = count * S * S + hanging * 3
    if (bin.byteLength !== words * 2 + count * 1060) return
    const all = new Uint16Array(bin, 0, words), bits = new Uint8Array(bin, words * 2), at = new Int16Array(NT * NT).fill(-1)
    let next = count * S * S
    const tiles = meta.tiles.map(([i, j, n], k) => {
      at[j * NT + i] = k
      // steel: 1 the ground is metal, 2 what hangs is metal, 4 the ground is covered.
      const steel = new Uint8Array(S * S)
      for (let q = 0; q < S * S; q++) steel[q] = (bits[k * 1060 + (q >> 3)] >> (q & 7) & 1) | (bits[k * 1060 + 530 + (q >> 3)] >> (q & 7) & 1) << 2
      let roof = null
      if (n) { roof = new Uint16Array(S * S * 2); for (let e = 0; e < n; e++, next += 3) { const q = all[next] & 0x7fff; roof[q] = all[next + 1]; roof[S * S + q] = all[next + 2]; if (all[next] & 0x8000) steel[q] |= 2 } }
      return { i, j, ground: all.subarray(k * S * S, (k + 1) * S * S), roof, steel }
    })
    fine = { tiles, at }
  }
  /**
   * Where a thing of the game with no height of its own stands (a geoscanner, an obelisk of the whole map): the surface measured in
   * the game at the nearest point of the grid, rocks included, when it is above the bare ground. On the bare ground alone, a
   * geoscanner built on slabs of rock was drawn sunk into them.
   */
  function standing(x, y) {
    const g = ground(x, y)
    if (!top) return g
    const i = Math.round((x - X0) / STEP), j = Math.round((y - Y0) / STEP)
    if (i < 0 || j < 0 || i >= N || j >= N || !top[j * N + i]) return g
    return Math.max(g, height(top[j * N + i]))
  }
  /** Height of the ground (cm) at a point of the map, read between the four nearest measures. */
  function ground(x, y) {
    if (!grid) return 0
    if (fine) {
      const ti = Math.floor((x - X0) / TILE), tj = Math.floor((y - Y0) / TILE), n = ti >= 0 && tj >= 0 && ti < NT && tj < NT ? fine.at[tj * NT + ti] : -1
      if (n >= 0) {
        const g = fine.tiles[n].ground, fx = Math.min(S - 1.001, (x - X0 - ti * TILE) / FINE), fy = Math.min(S - 1.001, (y - Y0 - tj * TILE) / FINE), i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j, k = j * S + i
        return height((g[k] * (1 - u) + g[k + 1] * u) * (1 - v) + (g[k + S] * (1 - u) + g[k + S + 1] * u) * v)
      }
    }
    const fx = Math.min(N - 1.001, Math.max(0, (x - X0) / STEP)), fy = Math.min(N - 1.001, Math.max(0, (y - Y0) / STEP))
    const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j, k = j * N + i
    return height((grid[k] * (1 - u) + grid[k + 1] * u) * (1 - v) + (grid[k + N] * (1 - u) + grid[k + N + 1] * u) * v)
  }

  /** Top of what stands at a point (cm): the ground, or what hangs over it there (a pipe, the hull of the engine, an arch). */
  function cover(x, y) {
    const g = ground(x, y)
    if (!fine) return g
    const ti = Math.floor((x - X0) / TILE), tj = Math.floor((y - Y0) / TILE), n = ti >= 0 && tj >= 0 && ti < NT && tj < NT ? fine.at[tj * NT + ti] : -1
    if (n < 0 || !fine.tiles[n].roof) return g
    const i = Math.min(S - 1, Math.round((x - X0 - ti * TILE) / FINE)), j = Math.min(S - 1, Math.round((y - Y0 - tj * TILE) / FINE)), v = fine.tiles[n].roof[j * S + i]
    return v ? Math.max(g, height(v)) : g
  }

  /**
   * Highest ground (cm) within a radius of a point: where something put down there stands, on a slope too. Null outside the map,
   * where the ground is not known (the sea, the edge) or below the level of the void.
   */
  function highest(x, y, radius = 1200) {
    if (!grid) return null
    const ci = Math.round((x - X0) / STEP), cj = Math.round((y - Y0) / STEP), n = Math.ceil(radius / STEP)
    let best = 0
    for (let j = cj - n; j <= cj + n; j++) for (let i = ci - n; i <= ci + n; i++) {
      if (i < 0 || j < 0 || i >= N || j >= N || !grid[j * N + i]) return null
      best = Math.max(best, grid[j * N + i])
    }
    return height(best) < -5000 ? null : height(best)
  }

  // ---- Camera ---------------------------------------------------------------------------------------------------------------------
  // It looks at a point of the map (x, y); s is the scale of the flat map at that point (px per cm), so both maps show the same place at
  // the same size. The tilt grows with the zoom: seen from far away the map stays flat.
  const tiltFor = zoom => { const t = Math.min(1, Math.max(0, (zoom - 1) / 2)); return TILT * t * t * (3 - 2 * t) }
  // pitch (radians, optional): the tilt chosen by hand; without it, the one of the zoom.
  function camera({ x, y, s, w, h, zoom, yaw = 0, pitch = null }) {
    const f = h / 2 / Math.tan(FOV), dist = f / s
    let tilt = pitch === null ? tiltFor(zoom) : Math.min(TILT_MOST, Math.max(0, pitch))
    // Height looked at: the ground around the point, softened, so that crossing a cliff does not make the view jump.
    let z0 = 0
    const r = dist * .16
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) z0 += ground(x + i * r / 2, y + j * r / 2) / 25
    // A cliff behind the camera: it stands up until it is 15 m above the ground, never inside it.
    for (; tilt > 0; tilt = Math.max(0, tilt - .02)) {
      const back = dist * Math.sin(tilt), up = z0 + dist * Math.cos(tilt)
      if (up > ground(x - Math.sin(yaw) * back, y + Math.cos(yaw) * back) + 1500) break
    }
    const cp = Math.cos(tilt), sp = Math.sin(tilt), cy = Math.cos(yaw), sy = Math.sin(yaw)
    const c = { x, y, z0, w, h, f, dist, tilt, yaw, cp, sp, cy, sy }
    /** Point of the game -> [x, y, depth] on the screen. */
    c.project = (gx, gy, gz = ground(gx, gy)) => {
      const dx = gx - x, dy = gy - y, dz = gz - z0, rx = cy * dx + sy * dy, ry = cy * dy - sy * dx
      // Behind the camera: kept far below the screen, never thrown to the other side.
      const d = Math.max(dist * .04, dist - ry * sp - dz * cp)
      return [w / 2 + f * rx / d, h / 2 + f * (ry * cp - dz * sp) / d, d]
    }
    /**
     * Nearest depth of a ball (place, radius) when the screen can show it, else 0: behind the camera, beside the view or lost in the haze.
     */
    const sideX = Math.hypot(f, w / 2), sideY = Math.hypot(f, h / 2)
    c.sees = (gx, gy, gz, radius) => {
      const dx = gx - x, dy = gy - y, dz = gz - z0, rx = cy * dx + sy * dy, ry = cy * dy - sy * dx, d = dist - ry * sp - dz * cp
      if (d < -radius || d > dist * 5.6 + radius) return 0
      if (Math.abs(rx) * f - d * w / 2 > radius * sideX || Math.abs(ry * cp - dz * sp) * f - d * h / 2 > radius * sideY) return 0
      return Math.max(dist * .04, d - radius)
    }
    // The ray of a point of the screen, at depth t, from the point looked at.
    const ray = (px, py) => {
      const a = (px - w / 2) / f, b = (py - h / 2) / f
      return t => { const rx = a * t, ry = (dist - t) * sp + b * t * cp; return [x + cy * rx - sy * ry, y + sy * rx + cy * ry, z0 + (dist - t) * cp - b * t * sp] }
    }
    /** Point of the flat ground (at the height looked at) under a point of the screen: steady, used to move and to zoom. */
    c.plane = (px, py) => { const b = (py - h / 2) / f; return ray(px, py)(dist * cp / Math.max(.05, cp + b * sp)) }
    /** Point of the relief under a point of the screen. */
    c.pick = (px, py) => {
      const at = ray(px, py), far = dist * 25
      let t0 = dist * .04
      for (let t = t0; t < far; t += Math.max(300, t * .012)) {
        const p = at(t)
        if (p[2] <= ground(p[0], p[1])) {
          let t1 = t
          for (let k = 0; k < 14; k++) { const m = (t0 + t1) / 2, q = at(m); if (q[2] <= ground(q[0], q[1])) t1 = m; else t0 = m }
          return at(t1)
        }
        t0 = t
      }
      return c.plane(px, py)
    }
    /** Whether the ground, or what hangs over it, hides a point (a little above the ground) from the camera. */
    const eye = [x - sy * dist * sp, y + cy * dist * sp, z0 + dist * cp]
    c.eye = eye
    c.hidden = (gx, gy) => {
      if (sp < .2) return false
      const gz = ground(gx, gy) + 400
      for (let k = 1; k <= 24; k++) {
        const t = (k / 24) ** 2 * .8, px = gx + (eye[0] - gx) * t, py = gy + (eye[1] - gy) * t
        if (gz + (eye[2] - gz) * t < cover(px, py) - 200) return true
      }
      return false
    }
    /** Box of the map seen on the screen, with a margin: [x0, y0, x1, y1]. */
    c.seen = () => {
      const p = [[0, 0], [w, 0], [0, h], [w, h]].map(([a, b]) => c.plane(a, b)), m = dist * .08
      return [Math.min(...p.map(q => q[0])) - m, Math.min(...p.map(q => q[1])) - m, Math.max(...p.map(q => q[0])) + m, Math.max(...p.map(q => q[1])) + m]
    }
    return c
  }

  // ---- Drawing --------------------------------------------------------------------------------------------------------------------
  const VERTEX = `#version 300 es
  precision highp float; precision highp int; precision highp usampler2D;
  uniform usampler2D heights; uniform usampler2D sheets; uniform usampler2D roofs; uniform ivec3 part; uniform vec3 look; uniform vec4 turn; uniform vec4 lens; uniform vec2 screen;
  // mode: 0 the grid of 8 m; 1 a fine square, its ground; 2 and 3 the top and the underside of what hangs over it.
  uniform int mode; uniform ivec2 slot;
  out vec2 at; out vec3 normal; out float far; out float high; out float there; out float metal; out float covered;
  const int N = ${N}, C = ${CELLS + 1}, S = ${S};
  float tall(uint v) { return 100. + (float(v) - 32768.) * 3.125; }
  float up(ivec2 p) { p = clamp(p, ivec2(0), ivec2(N - 1)); return tall(texelFetch(heights, p, 0).r); }
  uint fineAt(ivec2 q) { q = clamp(q, ivec2(0), ivec2(S - 1)); if (mode == 1) return texelFetch(sheets, slot + q, 0).r; uvec4 t = texelFetch(roofs, slot + q, 0); return mode == 3 ? t.g : t.r; }
  void main() {
    vec2 p;
    there = 1.; metal = 0.; covered = 0.;
    if (mode == 0) {
      ivec2 cell = min(part.xy + ivec2(gl_VertexID % C, gl_VertexID / C) * part.z, ivec2(N - 1));
      p = vec2(cell) * ${STEP}.;
      normal = normalize(vec3(up(cell - ivec2(1, 0)) - up(cell + ivec2(1, 0)), up(cell - ivec2(0, 1)) - up(cell + ivec2(0, 1)), ${STEP * 2}.));
      high = up(cell);
    } else {
      ivec2 q = ivec2(gl_VertexID % S, gl_VertexID / S);
      p = vec2(part.xy) * ${TILE}. + vec2(q) * ${FINE}.;
      uint v = fineAt(q);
      uint stuff = mode == 1 ? texelFetch(sheets, slot + q, 0).g : texelFetch(roofs, slot + q, 0).b;
      metal = float(stuff & 1u); covered = float(stuff >> 2 & 1u);
      // What hangs and is metal is a structure: its real shape is drawn apart, this sheet only says what it hides.
      if (mode >= 2 && (stuff & 3u) != 0u) there = 0.;
      if (v == 0u) { there = 0.; v = fineAt(q + ivec2(1, 0)) + fineAt(q - ivec2(1, 0)) + fineAt(q + ivec2(0, 1)) + fineAt(q - ivec2(0, 1)) > 0u ? max(max(fineAt(q + ivec2(1, 0)), fineAt(q - ivec2(1, 0))), max(fineAt(q + ivec2(0, 1)), fineAt(q - ivec2(0, 1)))) : 32768u; }
      high = tall(v);
      // Slopes between the neighbours that exist (a missing one counts as this point).
      uint a = fineAt(q - ivec2(1, 0)), b = fineAt(q + ivec2(1, 0)), c = fineAt(q - ivec2(0, 1)), d = fineAt(q + ivec2(0, 1));
      float wide = float(min(q.x + 1, S - 1) - max(q.x - 1, 0)), deep = float(min(q.y + 1, S - 1) - max(q.y - 1, 0));
      normal = normalize(vec3((tall(a == 0u ? v : a) - tall(b == 0u ? v : b)) / wide, (tall(c == 0u ? v : c) - tall(d == 0u ? v : d)) / deep, ${FINE}.));
      if (mode == 3) normal = -normal;
    }
    at = p / ${SIZE}.;
    vec3 d = vec3(p - look.xy, high - look.z);
    vec2 r = vec2(turn.x * d.x + turn.y * d.y, turn.x * d.y - turn.y * d.x);
    float depth = lens.y - r.y * turn.w - d.z * turn.z;
    far = depth / lens.y;
    float n = lens.y * .04, z = lens.y * 14.;
    gl_Position = vec4(2. * lens.x * r.x / screen.x, -2. * lens.x * (r.y * turn.z - d.z * turn.w) / screen.y, (z + n) / (z - n) * depth - 2. * z * n / (z - n), depth);
  }`
  const FRAGMENT = `#version 300 es
  precision highp float; precision highp int;
  uniform sampler2D whole; uniform sampler2D close; uniform sampler2D stone; uniform sampler2D hull; uniform sampler2D gravel; uniform sampler2D moss; uniform sampler2D marks; uniform sampler2D holes; uniform sampler2D openings; uniform sampler2D cover; uniform sampler2D zone; uniform vec4 box; uniform vec3 sky; uniform float shade; uniform float stony;
  uniform int mode; uniform float finer; uniform float bare; uniform vec4 season; uniform sampler2D flames;
  // The moss of the game is nearly even: its faint variations, drawn out, give the patches.
  float patches(float v) { return clamp(.5 + (v - .5) * 4.5, 0., 1.); }
  in vec2 at; in vec3 normal; in float far; in float high; in float there; in float metal; in float covered; out vec4 color;
  void main() {
    // The grid leaves the place of the fine squares to them; a sheet that hangs stops where nothing hangs.
    if (mode == 0 && finer > 0. && texture(holes, at * ${SIZE}. / ${NT * TILE}.).r > .5) discard;
    if (there < .999) discard;
    // Where the landscape of the game has no ground (the mouths of the caves), none is drawn: the cave shows below.
    if (bare > .5 && mode == 0 && texture(openings, at).r > .5) discard;
    vec3 c = texture(whole, at).rgb;
    vec2 q = (at - box.xy) * box.z; vec2 e = min(q, 1. - q);
    if (box.w > 0. && min(e.x, e.y) > 0.) c = mix(c, texture(close, q).rgb, smoothstep(0., .02, min(e.x, e.y)));
    vec3 n = normalize(normal);
    // The picture of the map, seen from the sky, gives the colour of the place but turns to mush when the map is tilted and looked at
    // closely. Tilted, the ground takes the grain of the ground of the game on top of that colour: its gravel, and its moss where
    // the place is green (ground-gravel.jpg, ground-moss.jpg: grain only, see assets/terrain/ORIGIN.md), at two sizes so that
    // the pattern does not repeat. Flat, the map stays the map of the game, untouched.
    vec2 cm = at * ${SIZE}.;
    float green; vec3 grain;
    if (bare > .5) {
      // With the rocks of the game on the bare ground, the picture of the map is not laid on the ground any more, not even its
      // colours (no green of the flat map in the game): the ground is the gravel of the game, with
      // its moss in patches of ours. The picture only says whether the place is shown (the fog of the game). Flat, the map of the
      // game is another view (its own button), never this one.
      float shown = dot(c, vec3(.33));
      // Where the ground is bare and where it is green comes from the game: the mask of its landscape brushes (gravel, beds of
      // erosion; ground-cover.png, red), with the moss in patches of ours only inside what the game leaves green.
      vec3 lay = texture(cover, at).rgb;
      float stripped = smoothstep(.06, .5, lay.r);
      // It grows back in patches that spread (seen in the game), not all at once.
      green = (1. - stripped) * (.6 + .4 * smoothstep(.42, .6, patches(texture(moss, cm / 31000.).r) * .6 + texture(gravel, cm / 17000.).r * .5)) * smoothstep(0., .45, season.x * 1.45 - texture(gravel, cm / 11000.).r * .35 - patches(texture(moss, cm / 5200.).r) * .65);
      grain = mix(texture(gravel, cm / 950.).rgb, texture(moss, cm / 1400.).rgb, green) * 2.;
      grain *= mix(vec3(1.), mix(texture(gravel, cm / 6100.).rgb, texture(moss, cm / 7300.).rgb, green) * 2., .6);
      vec3 land = mix(vec3(.33, .305, .28), vec3(.31, .345, .146), green) * grain * 1.15;
      // The ground of a place apart, as the game marks it (under the trees, on a deposit, oil sand, sulphur: ground-tint.png gives
      // its colour, chosen by us; ground-cover.png its strength, green) and the wet ground around the water (blue).
      land = mix(land, texture(zone, at).rgb * grain * 1.05, lay.g * .8);
      land = mix(land, vec3(.13, .19, .19) * (.6 + .5 * grain), lay.b * .45);
      land *= min(1., .25 + shown * 2.2);
      // The wave of fire of the game: the ground is charred, under its own picture of fire while it burns (ground-fire.jpg).
      land = mix(land, land * vec3(.42, .39, .38), season.w * .8);
      vec3 flame = texture(flames, cm / 2600.).rgb;
      // In patches, as in the game: the rest of the ground is dark and lit red.
      land *= mix(vec3(1.), vec3(1.15, .8, .6), season.y * .8);
      land += flame * season.y * smoothstep(.62, .8, patches(texture(moss, cm / 9100.).r) * .6 + texture(gravel, cm / 21000.).r * .5) * .9;
      c = mix(c, land, shade);
    } else {
      // The shadows of the picture were cast for a view from the sky: tilted, they are lifted, the relief casts its own.
      c = mix(c, pow(c, vec3(.72)), .65 * shade);
      green = smoothstep(.02, .10, c.g - max(c.r, c.b));
      grain = mix(texture(gravel, cm / 950.).rgb, texture(moss, cm / 1400.).rgb, green) * 2.;
      grain *= mix(vec3(1.), mix(texture(gravel, cm / 6100.).rgb, texture(moss, cm / 7300.).rgb, green) * 2., .6);
      c *= mix(vec3(1.), grain, shade * .85);
      // The glowing green veil that the map of the game lays over the ground beyond the radiation: tilted, it would be painted on
      // the slopes. The ground under it is shown dark, with only a breath of that green.
      float veil = smoothstep(.02, .10, c.b - c.r) * smoothstep(.05, .18, c.g - c.r) * smoothstep(-.02, .05, c.g - c.b) * shade;
      c = mix(c, vec3(.15, .16, .15) * grain + c * .1, veil * .93);
    }
    // Under something that hangs, the picture of the map shows that thing, not the ground: bare ground of ours instead, in its shadow.
    if (mode == 1) c = mix(c, vec3(.33, .30, .27) * grain, smoothstep(.1, .6, covered));
    // The glowing green veil that the map of the game lays over the ground beyond the radiation: tilted, it would be painted on
    // the slopes. The ground under it is shown dark, with only a breath of that green.
    float veil = smoothstep(.02, .10, c.b - c.r) * smoothstep(.05, .18, c.g - c.r) * smoothstep(-.02, .05, c.g - c.b) * shade;
    c = mix(c, vec3(.15, .16, .15) * grain + c * .1, veil * .93);
    // A cliff: the picture of the map, seen from above, would be stretched down its face. The layered rock of the cliffs of the game
    // instead (rock-cliff.jpg, see assets/terrain/ORIGIN.md), laid along the face and up its height, lit a little so that it reads
    // from far away, and tinted by the picture so that it keeps the tone of the place. Until it is loaded, plain layers of ours.
    vec2 along = at * ${SIZE}.;
    float side = abs(n.x) > abs(n.y) ? along.y : along.x;
    vec3 rock = texture(stone, vec2(side, high) / 11000.).rgb * 1.9;
    float layer = .5 + .5 * sin(high * .011 + 3. * sin(at.x * 900.) * sin(at.y * 700.));
    rock = mix(mix(vec3(.20, .18, .17), vec3(.34, .31, .28), layer), rock, stony) * (.7 + .6 * dot(c, vec3(.33)));
    // A structure (metal, as the game says of the point): the worn metal of the Forgotten Engine of the game (metal-hull.jpg, see
    // assets/terrain/ORIGIN.md) instead of the rock, cut into plates by joints of ours.
    vec2 plate = vec2(side / 1400., high / 700.);
    vec2 joint = abs(fract(plate) - .5);
    float tone = .82 + .18 * fract(sin(dot(floor(plate), vec2(12.9898, 78.233))) * 43758.5453);
    vec3 steel = texture(hull, vec2(side, high) / 2600.).rgb * 1.55 * vec3(.94, 1., 1.07) * tone * smoothstep(.5, .485, max(joint.x, joint.y)) * (.75 + .5 * dot(c, vec3(.33)));
    rock = mix(rock, steel, smoothstep(.2, .8, metal));
    c = mix(c, rock, mode == 3 ? 1. : smoothstep(.3, .62, 1. - n.z) * shade);
    if (mode == 3) c *= .55;
    float light = dot(n, normalize(vec3(${SUN.join(',')})));
    // The light of a day on the planet: a warm sun, and the blue of the sky in the shade.
    c *= mix(vec3(1.), vec3(.36, .42, .52) * (.8 + .2 * n.z) + vec3(1.05, .94, .76) * max(light, 0.), shade);
    // What the page lays on the ground (zones, outlines, rails), fainter on a cliff where it would be stretched; never on a
    // structure nor on what hangs over the ground.
    if (mode < 2 && metal < .5 && box.w > 0. && min(e.x, e.y) > 0.) { vec4 mark = texture(marks, q); c = mix(c, mark.rgb, mark.a * (1. - .75 * smoothstep(.45, .8, 1. - n.z) * shade) * smoothstep(0., .02, min(e.x, e.y))); }
    // Far away the ground fades into the haze of the sky drawn behind it.
    float haze = smoothstep(1.6, 4.2, far) * shade;
    color = vec4(mix(mix(c, sky, haze * .85), sky, smoothstep(3.2, 5.5, far)), 1.);
  }`

  // The structures: the shapes of the game, each drawn at its poses. Flat faces (the normal comes from the face itself), the worn
  // metal of the Forgotten Engine laid on the three axes, the same light, haze and depth as the ground. The picture of the map
  // under a structure says how much of it shows: nothing under the black fog of the game, dimmed under the light one.
  const VERTEX_BUILT = `#version 300 es
  precision highp float;
  layout(location = 0) in vec3 point; layout(location = 1) in vec3 ax; layout(location = 2) in vec3 ay; layout(location = 3) in vec3 az; layout(location = 4) in vec4 place; layout(location = 5) in vec4 paint; layout(location = 6) in vec3 facing; layout(location = 7) in vec2 skin;
  uniform vec3 centre; uniform vec3 half_; uniform vec3 look; uniform vec4 turn; uniform vec4 lens; uniform vec2 screen;
  out vec3 world; out float far; out vec2 at; out vec3 tint; out vec3 smoothed; out vec2 onSkin; flat out float layer; flat out float glow;
  void main() {
    tint = paint.rgb; onSkin = skin / 1024.; layer = paint.a * 255.;
    // The fourth number of a place says what glows: 1 nothing (the value a place of three numbers gets), 2 an obelisk awake,
    // 3 a geoscanner at work, 4 something infected.
    glow = place.w - 1.;
    // The normal of the model in the world: through the inverse of its axes, so that a stretched model keeps its faces right.
    vec3 nx = cross(ay, az), ny = cross(az, ax), nz = cross(ax, ay);
    smoothed = facing.x * nx + facing.y * ny + facing.z * nz;
    if (dot(ax, nx) < 0.) smoothed = -smoothed;
    vec3 p = centre + point * half_;
    vec3 w = place.xyz + p.x * ax + p.y * ay + p.z * az;
    world = w;
    vec3 d = vec3(w.x - ${X0}. - look.x, w.y - ${Y0}. - look.y, w.z - look.z);
    at = vec2(w.x - ${X0}., w.y - ${Y0}.) / ${SIZE}.;
    vec2 r = vec2(turn.x * d.x + turn.y * d.y, turn.x * d.y - turn.y * d.x);
    float depth = lens.y - r.y * turn.w - d.z * turn.z;
    far = depth / lens.y;
    float n = lens.y * .04, z = lens.y * 14.;
    gl_Position = vec4(2. * lens.x * r.x / screen.x, -2. * lens.x * (r.y * turn.z - d.z * turn.w) / screen.y, (z + n) / (z - n) * depth - 2. * z * n / (z - n), depth);
  }`
  const FRAGMENT_BUILT = `#version 300 es
  precision highp float;
  precision highp sampler2DArray;
  uniform sampler2D whole; uniform sampler2D close; uniform sampler2D hull; uniform sampler2DArray skins; uniform float skinned; uniform vec4 box; uniform vec3 sky; uniform vec3 eye; uniform float shade; uniform float outline;
  in vec3 world; in float far; in vec2 at; in vec3 tint; in vec3 smoothed; in vec2 onSkin; flat in float layer; flat in float glow; out vec4 color;
  void main() {
    vec3 seen = texture(whole, at).rgb;
    vec2 q = (at - box.xy) * box.z; vec2 e = min(q, 1. - q);
    if (box.w > 0. && min(e.x, e.y) > 0.) seen = mix(seen, texture(close, q).rgb, smoothstep(0., .02, min(e.x, e.y)));
    float shown = dot(seen, vec3(.33));
    // Hidden by the fog only: a black spot of the ground alone made holes in what is above it.
    if (shown < .012 && dot(textureLod(whole, at, 1.).rgb, vec3(.33)) < .02) discard;
    // The normal of the model where it has one (round pipes look round); the one of the face itself otherwise.
    // So do the lightest shapes: the points they keep are on the edges, and a platform was lit as its own side.
    vec3 n = outline < .5 && dot(smoothed, smoothed) > 1e-9 ? normalize(smoothed) : normalize(cross(dFdx(world), dFdy(world)));
    if (dot(n, eye - world) < 0.) n = -n;
    vec3 a = abs(n);
    vec2 uv = a.z > max(a.x, a.y) ? world.xy : (a.x > a.y ? world.yz : world.xz);
    // The tint of the material of the game at that point, worn by the grain of the metal of the Forgotten Engine at two sizes.
    vec3 c = tint * (.55 + texture(hull, uv / 1900.).r * 1.6) * mix(1., texture(hull, uv / 9100.).r * 3.2, .45);
    // 254: plain paint, no grain. Else the colour texture of the material of the game, laid as the model says, under its tint.
    if (layer > 253.5 && layer < 254.5) c = tint * .95;
    else if (skinned > .5 && layer < 254.5) { vec4 worn = texture(skins, vec3(onSkin, floor(layer + .5))); if (worn.a < .35) discard; c = tint * worn.rgb * (.8 + .4 * texture(hull, uv / 1900.).r * 1.6); }
    float light = dot(n, normalize(vec3(${SUN.join(',')})));
    c *= vec3(.36, .42, .52) * (.8 + .2 * n.z) + vec3(1.05, .94, .76) * max(light, 0.);
    // The colours are the ones of the materials of the game, which the game shows under a strong sun: the same exposure here.
    c = c * 1.45 / (1. + c * .45);
    // What is awake glows a little, without hiding its own colours: violet for an obelisk, pale blue for a geoscanner, red for
    // what is infected (colours of ours). A wash over the whole thing made the obelisks plain violet.
    if (glow > .5) c += (glow < 1.5 ? vec3(.5, .2, .95) * .07 : glow < 2.5 ? vec3(.25, .75, .95) * .08 : vec3(.95, .2, .1) * .28);
    // Metal sends back the sky where it is seen at a low angle.
    c += sky * .22 * pow(1. - max(dot(n, normalize(eye - world)), 0.), 3.);
    // Darker under the thin fog only: read over some 250 m, or every dark patch of the ground drew itself on the roofs and platforms
    // above it (the dish of the base towers was mottled).
    c *= min(1., .25 + dot(textureLod(whole, at, 4.).rgb, vec3(.33)) * 5.);
    float haze = smoothstep(1.6, 4.2, far) * shade;
    color = vec4(mix(mix(c, sky, haze * .85), sky, smoothstep(3.2, 5.5, far)), 1.);
  }`

  // The rocks: the same way as the structures, each pose a place, a turn and a size. Their own rock, the moss of the game on what
  // faces the sky; the picture of the map only says whether the place is shown (the fog of the game).
  const VERTEX_ROCK = `#version 300 es
  precision highp float;
  layout(location = 0) in vec3 point; layout(location = 1) in vec3 place; layout(location = 2) in vec4 spin; layout(location = 3) in vec3 size; layout(location = 5) in vec4 paint; layout(location = 7) in vec2 skin;
  uniform vec3 centre; uniform vec3 half_; uniform vec3 look; uniform vec4 turn; uniform vec4 lens; uniform vec2 screen; uniform float cut; uniform float grown;
  out vec3 world; out float far; out vec2 at; out vec3 tint; out vec2 onSkin; flat out float layer;
  void main() {
    tint = paint.rgb; onSkin = skin / 1024.; layer = paint.a * 255.;
    vec4 q = normalize(spin);
    vec3 p = (centre + point * half_) * size / 256. * (cut > .5 ? .2 + .8 * grown : 1.); // leaves grow back from their stem
    vec3 w = place + p + 2. * cross(q.xyz, cross(q.xyz, p) + q.w * p);
    world = w;
    vec3 d = vec3(w.x - ${X0}. - look.x, w.y - ${Y0}. - look.y, w.z - look.z);
    at = vec2(w.x - ${X0}., w.y - ${Y0}.) / ${SIZE}.;
    vec2 r = vec2(turn.x * d.x + turn.y * d.y, turn.x * d.y - turn.y * d.x);
    float depth = lens.y - r.y * turn.w - d.z * turn.z;
    far = depth / lens.y;
    float n = lens.y * .04, z = lens.y * 14.;
    gl_Position = vec4(2. * lens.x * r.x / screen.x, -2. * lens.x * (r.y * turn.z - d.z * turn.w) / screen.y, (z + n) / (z - n) * depth - 2. * z * n / (z - n), depth);
  }`
  const FRAGMENT_ROCK = `#version 300 es
  precision highp float;
  precision highp sampler2DArray;
  uniform sampler2D whole; uniform sampler2D close; uniform sampler2D stone; uniform sampler2D moss; uniform sampler2DArray skins; uniform float skinned; uniform float cut; uniform float lit; uniform float own; uniform vec4 season; uniform float grown; uniform vec4 box; uniform vec3 sky; uniform vec3 eye; uniform float shade;
  // The moss of the game is nearly even: its faint variations, drawn out, give the patches.
  float patches(float v) { return clamp(.5 + (v - .5) * 4.5, 0., 1.); }
  in vec3 world; in float far; in vec2 at; in vec3 tint; in vec2 onSkin; flat in float layer; out vec4 color;
  void main() {
    vec3 seen = texture(whole, at).rgb;
    vec2 q = (at - box.xy) * box.z; vec2 e = min(q, 1. - q);
    if (box.w > 0. && min(e.x, e.y) > 0.) seen = mix(seen, texture(close, q).rgb, smoothstep(0., .02, min(e.x, e.y)));
    float shown = dot(seen, vec3(.33));
    if (shown < .012) discard;
    vec3 n = normalize(cross(dFdx(world), dFdy(world)));
    if (dot(n, eye - world) < 0.) n = -n;
    vec3 a = abs(n);
    vec2 uv = a.z > max(a.x, a.y) ? world.xy : (a.x > a.y ? world.yz : world.xz);
    vec3 c = tint * (.35 + texture(stone, uv / 1500.).rgb * 2.6) * mix(1., texture(stone, uv / 7300.).g * 3.4, .4);
    // The colour texture of the material of the rock, laid in space on the three axes as the game does for its rocks (laid on the
    // model as it says, a tiling texture is drawn out in long stripes), at two sizes so that it does not repeat.
    if (cut < .5 && skinned > .5 && layer < 249.5) c = tint * texture(skins, vec3(uv / 900., floor(layer + .5))).rgb * mix(vec3(1.), texture(skins, vec3(uv / 5300., floor(layer + .5))).rgb * 2.2, .2) * 1.25;
    // A rock with a texture made for it alone (not a tiling one): laid on the model as the game does.
    if (own > .5 && cut < .5 && skinned > .5 && layer < 249.5) c = tint * texture(skins, vec3(onSkin, floor(layer + .5))).rgb * 1.3;
    // A plant: its texture laid as the model says, with its cut (leaves); it burns with the wave and comes back with the moss.
    bool plant = cut > .5 && skinned > .5 && layer < 249.5;
    // The oil of the game (layer 250): black and shiny, it shows the sky at a grazing angle; no moss grows on it.
    bool oil = layer > 249.5 && layer < 250.5;
    if (plant) { vec4 leaf = texture(skins, vec3(onSkin, floor(layer + .5))); if (leaf.a < .4) discard; c = tint * leaf.rgb * 1.05; c = mix(c, vec3(dot(c, vec3(.33))), .1); c = mix(c * vec3(.55, .6, .45), c, grown); }
    else if (grown < 1.) c = mix(c * vec3(.42, .36, .33), c, grown); // a charred trunk
    float green = (plant || oil ? 0. : 1.) * smoothstep(.7, .95, n.z) * smoothstep(.50, .64, patches(texture(moss, world.xy / 31000.).r) * .6 + texture(stone, world.xy / 17000.).r * .5);
    c = mix(c, vec3(.31, .345, .146) * texture(moss, world.xy / 700.).rgb * 2.4, green * .55 * season.z);
    c = mix(c, c * vec3(.5, .46, .44), season.w * .7);
    float light = dot(n, normalize(vec3(${SUN.join(',')})));
    c *= vec3(.36, .42, .52) * (.8 + .2 * n.z) + vec3(1.05, .94, .76) * max(light, 0.);
    c = c * 2.1 / (1. + c * .7);
    // The living vines that close the mouth of a cave glow a little, as in the game (colour of ours).
    if (lit > .5) c += vec3(.14, .5, .42) * .38;
    if (oil) { float graze = pow(1. - max(dot(n, normalize(eye - world)), 0.), 3.); c = mix(vec3(.014, .012, .016), sky * .6, .06 + .55 * graze) + vec3(1., .92, .8) * pow(max(light, 0.), 24.) * .25; }
    c *= min(1., .25 + shown * 2.2);
    float haze = smoothstep(1.6, 4.2, far) * shade;
    color = vec4(mix(mix(c, sky, haze * .85), sky, smoothstep(3.2, 5.5, far)), 1.);
  }`

  /**
   * paint(c, x, y, cm, px, marks): draws the square of the map of cm centimetres from (x, y) on the 2D context c of px pixels: tiles
   * then fog, or with marks what is laid on the ground (zones, outlines, rails) on a clear picture.
   */
  function create(canvas, { paint, lost = () => {}, loaded: told = () => {} }) {
    let arrived = 0
    const curves = []
    const loaded = () => { arrived++; told() }
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'low-power' })
    if (!gl) throw new Error('no WebGL 2')
    const shader = (type, text) => { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader'); return s }
    const program = gl.createProgram()
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX)); gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT)); gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || 'program')
    // All that is drawn of a crowd goes in one sending: then one drawing a model and a level.
    let sending = new Uint8Array(1 << 20)
    const crowdBuffer = gl.createBuffer()
    function flush(picks, stride, each) {
      let size = 0
      for (const list of picks.values()) for (const part of list) size += part.length
      if (!size) return
      if (sending.length < size) sending = new Uint8Array(size * 1.5 | 0)
      const draws = []
      let o = 0
      for (const [name, list] of [...picks].sort((a, b) => a[0] - b[0])) { const first = o; for (const part of list) { sending.set(part, o); o += part.length } draws.push([name >> 2, name & 3, first, (o - first) / stride]) }
      gl.bindBuffer(gl.ARRAY_BUFFER, crowdBuffer); gl.bufferData(gl.ARRAY_BUFFER, sending, gl.STREAM_DRAW, 0, size)
      for (const d of draws) each(...d)
    }
    // Widths on the screen (points) from which a thing takes each of its four levels.
    const stepsFor = () => [[300, 110, 36, 5], [190, 66, 20, 3], [110, 36, 12, 2]][detail]
    // The second program, for the structures, and one set of buffers a model.
    let builtProgram = null
    const builtAt = {}, builtModels = []
    let builtCrowds = []
    const widest = (v, o) => Math.max(Math.hypot(v[o], v[o + 1], v[o + 2]), Math.hypot(v[o + 3], v[o + 4], v[o + 5]), Math.hypot(v[o + 6], v[o + 7], v[o + 8]))
    if (built || kit) {
      builtProgram = gl.createProgram()
      gl.attachShader(builtProgram, shader(gl.VERTEX_SHADER, VERTEX_BUILT)); gl.attachShader(builtProgram, shader(gl.FRAGMENT_SHADER, FRAGMENT_BUILT)); gl.linkProgram(builtProgram)
      if (!gl.getProgramParameter(builtProgram, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(builtProgram) || 'program')
      for (const n of ['centre', 'half_', 'look', 'turn', 'lens', 'screen', 'whole', 'close', 'hull', 'skins', 'skinned', 'box', 'sky', 'eye', 'shade', 'outline']) builtAt[n] = gl.getUniformLocation(builtProgram, n)
      for (const m of built ? built.models : []) {
        const vao = gl.createVertexArray(); gl.bindVertexArray(vao)
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, m.points, gl.STATIC_DRAW)
        gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.SHORT, true, 6, 0)
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, m.colours, gl.STATIC_DRAW)
        gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 4, gl.UNSIGNED_BYTE, true, 4, 0)
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, m.normals, gl.STATIC_DRAW)
        gl.enableVertexAttribArray(6); gl.vertexAttribPointer(6, 3, gl.BYTE, true, 4, 0)
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, m.skin, gl.STATIC_DRAW)
        gl.enableVertexAttribArray(7); gl.vertexAttribPointer(7, 2, gl.SHORT, false, 4, 0)
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); const { index: lists, parts } = levels(m); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, lists, gl.STATIC_DRAW)
        for (let k = 1; k <= 4; k++) { gl.enableVertexAttribArray(k); gl.vertexAttribDivisor(k, 1) }
        builtModels.push({ m, vao, parts })
      }
      gl.bindVertexArray(null)
      if (built) builtCrowds = built.models.map((m, model) => { const view = new Float32Array(m.placed.buffer || m.placed, m.placed.byteOffset || 0); return crowd([{ model, first: 0, count: view.length / 12 }], new Uint8Array(view.buffer, view.byteOffset, view.byteLength), 48, 36, (_, o) => widest(view, o / 4) * wide(m)) })
    }
    // What the players built: the models of the kit, drawn by the program of the structures; their poses are made again when the
    // list changes.
    const kitModels = new Map()
    let kitSeen = -1, kitCrowd = null
    function kitReady() {
      if (!kit || !builtProgram || kitSeen === placedAt) return
      kitSeen = placedAt
      const groups = [], parts = []
      let first = 0
      for (const [model, poses] of kitPoses()) { groups.push({ model, first, count: poses.length / 13 }); parts.push(poses); first += poses.length / 13; if (!kitModels.has(model)) kitModels.set(model, shape(model)) }
      const all = new Float32Array(first * 13)
      let n = 0
      for (const p of parts) { all.set(p, n); n += p.length }
      kitCrowd = crowd(groups, new Uint8Array(all.buffer), 52, 36, (model, o) => widest(all, o / 4) * wide(kit.models[model]))
      gl.bindVertexArray(null)
    }
    /** The buffers of a model of the kit; its poses are pointed at when it is drawn (a square at a time). */
    function shape(k) {
      const m = kit.models[k], vao = gl.createVertexArray(); gl.bindVertexArray(vao)
      const put = (loc, data, n, type, norm, stride) => { gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, type, norm, stride, 0) }
      put(0, m.points, 3, gl.SHORT, true, 6); put(5, m.colours, 4, gl.UNSIGNED_BYTE, true, 4); put(6, m.normals, 3, gl.BYTE, true, 4); put(7, m.skin, 2, gl.SHORT, false, 4)
      const { index: lists, parts } = levels(m)
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, lists, gl.STATIC_DRAW)
      for (let a = 1; a <= 4; a++) { gl.enableVertexAttribArray(a); gl.vertexAttribDivisor(a, 1) }
      return { m, vao, parts }
    }
    // The third program, for the rocks: one set of buffers a model, one buffer of poses for the large rocks and one a square.
    let rockProgram = null
    const rockAt = {}, rockModels = [], squares = new Map()
    const farCrowds = new Map()
    const rockCrowd = (groups, poses) => { const size = new Uint16Array(poses.buffer, poses.byteOffset, poses.byteLength / 2); return crowd(groups, poses, 24, 0, (model, o) => Math.max(size[o / 2 + 8], size[o / 2 + 9], size[o / 2 + 10]) / 256 * wideRock[model]) }
    const wideRock = rocks ? rocks.models.map(wide) : []
    let asking = 0
    const posed = () => { for (const [a, n, type, norm, off] of [[1, 3, gl.FLOAT, false, 0], [2, 4, gl.BYTE, true, 12], [3, 3, gl.UNSIGNED_SHORT, false, 16]]) rockPointer.push([a, n, type, norm, off]) }
    const rockPointer = []
    if (rocks) {
      rockProgram = gl.createProgram()
      gl.attachShader(rockProgram, shader(gl.VERTEX_SHADER, VERTEX_ROCK)); gl.attachShader(rockProgram, shader(gl.FRAGMENT_SHADER, FRAGMENT_ROCK)); gl.linkProgram(rockProgram)
      if (!gl.getProgramParameter(rockProgram, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(rockProgram) || 'program')
      for (const n of ['centre', 'half_', 'look', 'turn', 'lens', 'screen', 'whole', 'close', 'stone', 'moss', 'skins', 'skinned', 'cut', 'lit', 'own', 'season', 'grown', 'box', 'sky', 'eye', 'shade']) rockAt[n] = gl.getUniformLocation(rockProgram, n)
      for (const m of rocks.models) {
        const vao = gl.createVertexArray(); gl.bindVertexArray(vao)
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, m.points, gl.STATIC_DRAW)
        gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.SHORT, true, 6, 0)
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, m.colours, gl.STATIC_DRAW)
        gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 4, gl.UNSIGNED_BYTE, true, 4, 0)
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, m.skin, gl.STATIC_DRAW)
        gl.enableVertexAttribArray(7); gl.vertexAttribPointer(7, 2, gl.SHORT, false, 4, 0)
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); const { index: lists, parts } = levels(m); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, lists, gl.STATIC_DRAW)
        for (let k = 1; k <= 3; k++) { gl.enableVertexAttribArray(k); gl.vertexAttribDivisor(k, 1) }
        rockModels.push({ m, vao, parts })
      }
      gl.bindVertexArray(null); posed()
      const by = new Map()
      for (const g of rocks.groups) { if (!by.has(g.key)) by.set(g.key, []); by.get(g.key).push(g) }
      for (const [key, groups] of by) { const first = groups[0].first, count = groups.reduce((n, g) => n + g.count, 0); farCrowds.set(key, rockCrowd(groups.map(g => ({ ...g, first: g.first - first })), rocks.far.slice(first * 24, (first + count) * 24))) }
    }
    // The colour textures of the materials of the game: one picture of squares of 256 px, 8 a row, made a stack of textures.
    let skinned = 0
    if (built || rocks || kit) {
      // The second picture is the cut of the same squares (leaves, grates): white where the texture is solid. Without it, all is solid.
      const sheet = new Image(), cut = new Image()
      let waiting = 2
      const ready = () => {
        if (--waiting || closed || !sheet.naturalWidth) return
        const count = Math.round(sheet.height / 256) * 8, c2 = document.createElement('canvas'); c2.width = sheet.width; c2.height = sheet.height
        const g = c2.getContext('2d', { willReadFrequently: true }); g.drawImage(sheet, 0, 0)
        let holes = null
        if (cut.naturalWidth === sheet.width && cut.naturalHeight === sheet.height) { const c3 = document.createElement('canvas'); c3.width = cut.width; c3.height = cut.height; holes = c3.getContext('2d', { willReadFrequently: true }); holes.drawImage(cut, 0, 0) }
        gl.activeTexture(gl.TEXTURE11); gl.bindTexture(gl.TEXTURE_2D_ARRAY, gl.createTexture()); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
        gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA, 256, 256, count, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
        for (let k = 0; k < count; k++) {
          const x = (k % 8) * 256, y = Math.floor(k / 8) * 256, d = g.getImageData(x, y, 256, 256).data
          if (holes) { const a = holes.getImageData(x, y, 256, 256).data; for (let q = 0; q < d.length; q += 4) d[q + 3] = a[q] }
          gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, k, 256, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, d)
        }
        gl.generateMipmap(gl.TEXTURE_2D_ARRAY)
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT)
        skinned = 1; loaded()
      }
      sheet.onload = sheet.onerror = cut.onload = cut.onerror = ready
      sheet.src = URL_SKINS; cut.src = URL_CUT
    }
    // A square of rocks is asked for once, three at a time at most; the map is drawn again when it has come.
    function square(key) {
      const have = squares.get(key)
      if (have) { have.used = performance.now(); return have.ready ? have : null }
      if (!rocks.chunks.has(key) || asking >= 3) return null
      const entry = { ready: false, used: performance.now(), crowd: null }
      squares.set(key, entry); asking++
      fetch(URL_ROCKS + '/' + (key % 64) + '_' + Math.floor(key / 64) + '.bin', { credentials: 'same-origin' }).then(r => r.ok ? raw(r) : null).then(bin => {
        const read = readRocks(bin)
        if (closed || !read) return
        entry.crowd = rockCrowd(read.groups.filter(g => rockModels[g.model]), read.poses.slice()); entry.ready = true
        // Every square that has come is kept (87 for the whole map, 22 MB): dropping some made the far rocks blink in a wide view.
      }).catch(() => {}).finally(() => { asking--; if (!closed) loaded() })
      return null
    }
    gl.useProgram(program)
    const at = {}; for (const n of ['heights', 'sheets', 'roofs', 'holes', 'openings', 'cover', 'zone', 'mode', 'slot', 'finer', 'bare', 'season', 'flames', 'part', 'look', 'turn', 'lens', 'screen', 'whole', 'close', 'stone', 'hull', 'gravel', 'moss', 'marks', 'box', 'sky', 'shade', 'stony']) at[n] = gl.getUniformLocation(program, n)
    const index = new Uint16Array(CELLS * CELLS * 6)
    for (let j = 0, k = 0; j < CELLS; j++) for (let i = 0; i < CELLS; i++) { const a = j * (CELLS + 1) + i, b = a + CELLS + 1; index.set([a, b, a + 1, a + 1, b, b + 1], k); k += 6 }
    const coarseMesh = gl.createVertexArray(), fineMesh = gl.createVertexArray(), fineIndex = new Uint16Array((S - 1) * (S - 1) * 6)
    for (let j = 0, k = 0; j < S - 1; j++) for (let i = 0; i < S - 1; i++) { const a = j * S + i, b = a + S; fineIndex.set([a, b, a + 1, a + 1, b, b + 1], k); k += 6 }
    gl.bindVertexArray(fineMesh)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, fineIndex, gl.STATIC_DRAW)
    gl.bindVertexArray(coarseMesh)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW)
    const texture = (unit, filter) => {
      const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t)
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter === gl.NEAREST ? filter : gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v)
    }
    texture(0, gl.NEAREST); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16UI, N, N, 0, gl.RED_INTEGER, gl.UNSIGNED_SHORT, grid)
    texture(1, gl.LINEAR_MIPMAP_LINEAR); texture(2, gl.LINEAR_MIPMAP_LINEAR)
    const sharp = gl.getExtension('EXT_texture_filter_anisotropic')
    if (sharp) for (const unit of [1, 2]) { gl.activeTexture(gl.TEXTURE0 + unit); gl.texParameterf(gl.TEXTURE_2D, sharp.TEXTURE_MAX_ANISOTROPY_EXT, 8) }
    gl.uniform1i(at.heights, 0); gl.uniform1i(at.whole, 1); gl.uniform1i(at.close, 2); gl.uniform1i(at.stone, 3); gl.uniform1f(at.stony, 0)
    // The rock of the cliffs: a picture that repeats, loaded once; the ground is drawn without it until then.
    texture(3, gl.LINEAR_MIPMAP_LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([70, 64, 60, 255]))
    const rockPicture = new Image()
    rockPicture.onload = () => {
      if (closed) return
      gl.activeTexture(gl.TEXTURE3); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, rockPicture); gl.generateMipmap(gl.TEXTURE_2D)
      gl.uniform1f(at.stony, 1); loaded()
    }
    rockPicture.src = URL_ROCK
    // The metal of the structures and the grain of the ground, the same way; a plain grey until they are loaded.
    const repeated = (unit, name, url, grey) => {
      texture(unit, gl.LINEAR_MIPMAP_LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([...grey, 255]))
      gl.uniform1i(at[name], unit)
      const picture = new Image()
      picture.onload = () => {
        if (closed) return
        gl.activeTexture(gl.TEXTURE0 + unit); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture); gl.generateMipmap(gl.TEXTURE_2D)
        loaded()
      }
      picture.src = url
    }
    repeated(7, 'hull', URL_METAL, [58, 62, 66]); repeated(8, 'gravel', URL_GRAVEL, [128, 128, 128]); repeated(9, 'moss', URL_MOSS, [128, 128, 128]); repeated(12, 'openings', URL_OPEN, [0, 0, 0]); repeated(13, 'cover', URL_COVER, [0, 0, 0]); repeated(14, 'zone', URL_TINT, [128, 128, 128]); repeated(15, 'flames', URL_FIRE, [0, 0, 0])
    // The fine squares, side by side in one picture of heights; what hangs over the ground (top, underside) in another; and the
    // map of the squares, for the grid to leave them their place.
    const packed = fine ? fine.tiles.map((t, n) => ({ ...t, n })) : [], across = Math.max(1, Math.ceil(Math.sqrt(packed.length)))
    const roofedTiles = packed.filter(t => t.roof), acrossRoofs = Math.max(1, Math.ceil(Math.sqrt(roofedTiles.length)))
    texture(4, gl.NEAREST); texture(5, gl.NEAREST); texture(6, gl.NEAREST)
    gl.uniform1i(at.sheets, 4); gl.uniform1i(at.roofs, 5); gl.uniform1i(at.holes, 6); gl.uniform1i(at.mode, 0); gl.uniform1f(at.finer, 0); gl.uniform1f(at.bare, rocks ? 1 : 0)
    {
      const sheet = new Uint16Array(across * S * Math.ceil(packed.length / across || 1) * S * 2), holes = new Uint8Array(NT * NT)
      for (const t of packed) {
        t.slot = [(t.n % across) * S, Math.floor(t.n / across) * S]; holes[t.j * NT + t.i] = 255
        for (let q = 0; q < S * S; q++) { const k = ((t.slot[1] + Math.floor(q / S)) * across * S + t.slot[0] + q % S) * 2; sheet[k] = t.ground[q]; sheet[k + 1] = t.steel[q] & 5 }
      }
      gl.activeTexture(gl.TEXTURE4); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16UI, across * S, sheet.length / 2 / (across * S), 0, gl.RG_INTEGER, gl.UNSIGNED_SHORT, sheet)
      const pair = new Uint16Array(acrossRoofs * S * Math.ceil(roofedTiles.length / acrossRoofs || 1) * S * 4)
      roofedTiles.forEach((t, n) => {
        t.roofSlot = [(n % acrossRoofs) * S, Math.floor(n / acrossRoofs) * S]
        for (let q = 0; q < S * S; q++) { const k = ((t.roofSlot[1] + Math.floor(q / S)) * acrossRoofs * S + t.roofSlot[0] + q % S) * 4; pair[k] = t.roof[q]; pair[k + 1] = t.roof[S * S + q]; pair[k + 2] = t.steel[q] >> 1 }
      })
      gl.activeTexture(gl.TEXTURE5)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16UI, acrossRoofs * S, pair.length / 4 / (acrossRoofs * S), 0, gl.RGBA_INTEGER, gl.UNSIGNED_SHORT, pair)
      gl.activeTexture(gl.TEXTURE6)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, NT, NT, 0, gl.RED, gl.UNSIGNED_BYTE, holes)
    }
    gl.enable(gl.DEPTH_TEST)
    let closed = false
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); if (!closed) lost() })

    // Pictures laid on the ground: the whole map, and the part in view, finer. Painted again when they change, at most every 150 ms.
    const picture = size => { const c = document.createElement('canvas'); c.width = c.height = size; return c.getContext('2d') }
    // With the shapes of the game, the picture of the map only says what the fog hides: a small one is enough.
    const wholeSize = rocks ? 512 : 1024, closeSize = rocks ? 512 : 2048, whole = picture(wholeSize), close = picture(closeSize), marks = picture(2048)
    let stale = true, staleClose = true, staleMarks = true, box = null, paintedAt = -Infinity
    texture(10, gl.LINEAR_MIPMAP_LINEAR); gl.uniform1i(at.marks, 10)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
    function send(unit, c) {
      gl.activeTexture(gl.TEXTURE0 + unit); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c.canvas); gl.generateMipmap(gl.TEXTURE_2D)
    }
    // Square to paint finely: what the screen shows, limited around the point looked at (the far ground needs no detail).
    function wanted(c) {
      const [x0, y0, x1, y1] = c.seen(), span = Math.min(Math.max(x1 - x0, y1 - y0), c.dist * 1.9)
      // Forward of the point looked at: most of the ground in view is there.
      return { x: Math.min(x1 - span / 2, Math.max(x0 + span / 2, c.x + c.sy * c.dist * .25 * c.sp)), y: Math.min(y1 - span / 2, Math.max(y0 + span / 2, c.y - c.cy * c.dist * .25 * c.sp)), span }
    }
    /** Draws the ground. Returns true when a picture still has to be painted: the caller draws again soon. */
    let drawnAs = ''
    function draw(c, { dpr, sky, now }) {
      const W = Math.round(c.w * dpr), H = Math.round(c.h * dpr)
      // Nothing has moved nor changed: the image on the screen is still right. A player on line makes the page draw all the time.
      const as = [c.x, c.y, c.z0, c.dist, c.tilt, c.yaw, W, H, season.grow, season.fire, detail, placedAt, arrived, ...sky].join()
      if (as === drawnAs && !stale && !staleClose && !staleMarks) return false
      drawnAs = as
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H }
      const want = wanted(c)
      // With the shapes of the game the view is a map of its own: never the picture of the flat map,
      // even seen straight from above. Without them, the picture comes back as the view flattens.
      const lit = rocks ? 1 : Math.min(1, c.tilt / .5)
      gl.uniform4f(at.season, ...seasonOf())
      const moved = !box || Math.hypot(want.x - box.x, want.y - box.y) > box.span * .1 || want.span > box.span * 1.02 || want.span < box.span * .7
      let later = false
      if (stale || staleClose || staleMarks || moved) {
        if (now - paintedAt >= 150) {
          if (stale) { paint(whole, X0, Y0, SIZE, wholeSize); send(1, whole) }
          // The marks alone when only they have changed: the square stays where it is.
          if (stale || staleClose || moved || !box) {
            const span = want.span * 1.18
            box = { x: want.x, y: want.y, span }
            paint(close, box.x - span / 2, box.y - span / 2, span, closeSize); send(2, close)
          }
          paint(marks, box.x - box.span / 2, box.y - box.span / 2, box.span, 2048, true); send(10, marks)
          stale = staleClose = staleMarks = false; paintedAt = now
        } else later = true
      }
      // The sky: the colour given by the page seen from above; tilted, the haze of a day on the planet at the horizon and a deeper
      // blue above it (colours of ours). With the black fog of the game, the sky stays black.
      const lean = Math.min(1, c.tilt / .9), dark = sky[0] + sky[1] + sky[2] < .01
      // While the planet burns the sky turns to the colour of the fire; burnt, it stays dull.
      const burn = [.62, .30, .14], dull = [.30, .30, .32], tintSky = v => v.map((x, i) => { const d = x + (dull[i] - x) * (1 - season.grow) * .55; return d + (burn[i] - d) * season.fire * .7 })
      const haze = dark ? sky : tintSky(sky.map((v, i) => v + (HAZE[i] - v) * lean)), top = dark ? sky : tintSky(sky.map((v, i) => v + (ZENITH[i] - v) * lean))
      gl.viewport(0, 0, W, H); gl.clearColor(...haze, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
      if (!dark && c.sp > .05) {
        const horizon = Math.round((c.h / 2 - c.f * c.cp / c.sp) * dpr), bands = 20
        if (horizon > 0) {
          gl.enable(gl.SCISSOR_TEST)
          for (let k = 0; k < bands; k++) {
            const y0 = Math.round(horizon * k / bands), y1 = Math.round(horizon * (k + 1) / bands), u = 1 - (k + .5) / bands
            if (y1 <= y0 || y0 >= H) continue
            gl.scissor(0, H - Math.min(H, y1), W, Math.min(H, y1) - y0); gl.clearColor(...top.map((v, i) => v + (haze[i] - v) * (1 - u * u)), 1); gl.clear(gl.COLOR_BUFFER_BIT)
          }
          gl.disable(gl.SCISSOR_TEST)
        }
      }
      sky = haze
      gl.uniform3f(at.look, c.x - X0, c.y - Y0, c.z0); gl.uniform4f(at.turn, c.cy, c.sy, c.cp, c.sp); gl.uniform4f(at.lens, c.f, c.dist, 0, 0)
      gl.uniform2f(at.screen, c.w, c.h); gl.uniform3f(at.sky, ...sky); gl.uniform1f(at.shade, lit)
      gl.uniform4f(at.box, (box.x - box.span / 2 - X0) / SIZE, (box.y - box.span / 2 - Y0) / SIZE, SIZE / box.span, 1)
      // Parts of the ground in view, coarser when seen from far away.
      const step = c.dist > 500000 ? 3 : 1, side = CELLS * step, [x0, y0, x1, y1] = c.seen(), margin = c.dist * .5
      // The fine squares only where they can be told from the grid: seen from far away, the grid alone.
      const finer = packed.length > 0 && c.dist < 260000
      gl.bindVertexArray(coarseMesh); gl.uniform1i(at.mode, 0); gl.uniform1f(at.finer, finer ? 1 : 0)
      for (let j = 0; j < N - 1; j += side) for (let i = 0; i < N - 1; i += side) {
        const gx = X0 + i * STEP, gy = Y0 + j * STEP, g = side * STEP
        if (gx > x1 + margin || gy > y1 + margin || gx + g < x0 - margin || gy + g < y0 - margin) continue
        if (!c.sees(gx + g / 2, gy + g / 2, c.z0, g * .71 + 20000)) continue
        gl.uniform3i(at.part, i, j, step); gl.drawElements(gl.TRIANGLES, index.length, gl.UNSIGNED_SHORT, 0)
      }
      if (finer) {
        gl.bindVertexArray(fineMesh)
        const inView = packed.filter(t => { const gx = X0 + t.i * TILE, gy = Y0 + t.j * TILE; return !(gx > x1 + margin || gy > y1 + margin || gx + TILE < x0 - margin || gy + TILE < y0 - margin) && c.sees(gx + TILE / 2, gy + TILE / 2, c.z0, TILE * .71 + 20000) > 0 })
        gl.uniform1i(at.mode, 1)
        for (const t of inView) { gl.uniform3i(at.part, t.i, t.j, 1); gl.uniform2i(at.slot, t.slot[0], t.slot[1]); gl.drawElements(gl.TRIANGLES, fineIndex.length, gl.UNSIGNED_SHORT, 0) }
        for (const mode of [2, 3]) {
          gl.uniform1i(at.mode, mode)
          for (const t of inView) if (t.roof) { gl.uniform3i(at.part, t.i, t.j, 1); gl.uniform2i(at.slot, t.roofSlot[0], t.roofSlot[1]); gl.drawElements(gl.TRIANGLES, fineIndex.length, gl.UNSIGNED_SHORT, 0) }
        }
      }
      // The structures, over the ground, in the squares in view.
      if (builtProgram) {
        gl.useProgram(builtProgram)
        gl.uniform3f(builtAt.look, c.x - X0, c.y - Y0, c.z0); gl.uniform4f(builtAt.turn, c.cy, c.sy, c.cp, c.sp); gl.uniform4f(builtAt.lens, c.f, c.dist, 0, 0)
        gl.uniform2f(builtAt.screen, c.w, c.h); gl.uniform3f(builtAt.sky, ...sky); gl.uniform1f(builtAt.shade, lit); gl.uniform3f(builtAt.eye, ...c.eye)
        gl.uniform4f(builtAt.box, (box.x - box.span / 2 - X0) / SIZE, (box.y - box.span / 2 - Y0) / SIZE, SIZE / box.span, 1)
        gl.uniform1i(builtAt.whole, 1); gl.uniform1i(builtAt.close, 2); gl.uniform1i(builtAt.hull, 7); gl.uniform1i(builtAt.skins, 11); gl.uniform1f(builtAt.skinned, skinned)
        // stride 48: a place of three numbers; 52: a fourth one says what glows.
        const posed = (e, level, stride, first, count) => {
          const { m, vao, parts } = e
          gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, crowdBuffer)
          gl.uniform1f(builtAt.outline, level > 1 ? 1 : 0)
          gl.uniform3f(builtAt.centre, (m.box[0] + m.box[3]) / 2, (m.box[1] + m.box[4]) / 2, (m.box[2] + m.box[5]) / 2)
          gl.uniform3f(builtAt.half_, Math.max(.001, (m.box[3] - m.box[0]) / 2), Math.max(.001, (m.box[4] - m.box[1]) / 2), Math.max(.001, (m.box[5] - m.box[2]) / 2))
          for (let a = 1; a <= 4; a++) gl.vertexAttribPointer(a, a === 4 && stride === 52 ? 4 : 3, gl.FLOAT, false, stride, first + (a - 1) * 12)
          gl.drawElementsInstanced(gl.TRIANGLES, parts[level][1], gl.UNSIGNED_SHORT, parts[level][0], count)
        }
        const steps = stepsFor(), picks = new Map()
        for (const crowded of builtCrowds) pick(c, crowded, steps, picks)
        flush(picks, 48, (model, level, first, count) => posed(builtModels[model], level, 48, first, count))
        // What the players built, with the same program.
        kitReady()
        if (kitCrowd) flush(pick(c, kitCrowd, steps, new Map()), 52, (model, level, first, count) => posed(kitModels.get(model), level, 52, first, count))
        gl.bindVertexArray(null); gl.useProgram(program)
      }
      // The rocks: the large ones wherever the map shows them, the middle ones around the point looked at, the small ones close to it.
      if (rockProgram && c.dist < 1300000) {
        gl.useProgram(rockProgram)
        gl.uniform3f(rockAt.look, c.x - X0, c.y - Y0, c.z0); gl.uniform4f(rockAt.turn, c.cy, c.sy, c.cp, c.sp); gl.uniform4f(rockAt.lens, c.f, c.dist, 0, 0)
        gl.uniform2f(rockAt.screen, c.w, c.h); gl.uniform3f(rockAt.sky, ...sky); gl.uniform1f(rockAt.shade, lit); gl.uniform3f(rockAt.eye, ...c.eye)
        gl.uniform4f(rockAt.box, (box.x - box.span / 2 - X0) / SIZE, (box.y - box.span / 2 - Y0) / SIZE, SIZE / box.span, 1)
        gl.uniform1i(rockAt.whole, 1); gl.uniform1i(rockAt.close, 2); gl.uniform1i(rockAt.stone, 3); gl.uniform1i(rockAt.moss, 9); gl.uniform1i(rockAt.skins, 11); gl.uniform1f(rockAt.skinned, skinned); gl.uniform4f(rockAt.season, ...seasonOf())
        // A square is drawn when the screen shows it and it is not lost in the haze (beyond some five times the distance of the
        // point looked at, the ground itself has faded into the sky).
        const reach = c.dist * 5.2 + CHUNK
        const inView = key => { const gx = X0 + (key % 64) * CHUNK, gy = Y0 + Math.floor(key / 64) * CHUNK, pad = margin + 6000; return !(gx > x1 + pad || gy > y1 + pad || gx + CHUNK < x0 - pad || gy + CHUNK < y0 - pad) && Math.hypot(gx + CHUNK / 2 - c.eye[0], gy + CHUNK / 2 - c.eye[1]) < reach + c.dist && c.sees(gx + CHUNK / 2, gy + CHUNK / 2, c.z0, CHUNK * .71 + 20000) > 0 }
        // The mouth of a cave is closed by living vines; the wave of fire burns them and the cave stays open until they grow back. Leaves,
        // plants and vines burn away at the passage of the fire (seen in the game); trunks stay. Light detail: the
        // small plants are left out (the trees and what closes the caves stay).
        const backs = []
        const backOf = model => backs[model] ?? (backs[model] = grown(curves[model] ?? (curves[model] = rockModels[model].m.cut || /CrookedTree|CrookedBranch/.test(rockModels[model].m.name) ? curveOf(rockModels[model].m.name) || '' : '')))
        const grows = ({ model }) => { const { m } = rockModels[model]; return !(m.cut && (backOf(model) <= 0 || (detail === 0 && !m.gate && !m.lit && !/Tree/.test(m.name)))) }
        const steps = stepsFor(), picks = new Map()
        for (const [key, crowded] of farCrowds) if (inView(key)) pick(c, crowded, steps, picks, grows)
        const reach2 = [.55, 1, 1.3][detail], mid = Math.min(120000, c.dist * 3) * reach2, near = c.dist < 110000 ? Math.min(70000, c.dist * 1.4) * reach2 : 0
        for (const key of rocks.chunks) {
          if (!inView(key)) continue
          const gx = X0 + (key % 64 + .5) * CHUNK, gy = Y0 + (Math.floor(key / 64) + .5) * CHUNK, away = Math.max(0, Math.hypot(gx - c.x, gy - c.y) - CHUNK * .71)
          if (away > mid) continue
          const have = square(key)
          if (have) pick(c, have.crowd, steps, picks, run => (run.rank === 1 || away <= near) && grows(run))
        }
        flush(picks, 24, (model, level, first, count) => {
          const { m, vao, parts } = rockModels[model]
          gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, crowdBuffer)
          gl.uniform1f(rockAt.cut, m.cut ? 1 : 0); gl.uniform1f(rockAt.lit, m.lit ? 1 : 0); gl.uniform1f(rockAt.grown, backOf(model)); gl.uniform1f(rockAt.own, m.own ? 1 : 0)
          gl.uniform3f(rockAt.centre, (m.box[0] + m.box[3]) / 2, (m.box[1] + m.box[4]) / 2, (m.box[2] + m.box[5]) / 2)
          gl.uniform3f(rockAt.half_, Math.max(.001, (m.box[3] - m.box[0]) / 2), Math.max(.001, (m.box[4] - m.box[1]) / 2), Math.max(.001, (m.box[5] - m.box[2]) / 2))
          for (const [a, n, type, norm, off] of rockPointer) gl.vertexAttribPointer(a, n, type, norm, 24, first + off)
          gl.drawElementsInstanced(gl.TRIANGLES, parts[level][1], gl.UNSIGNED_SHORT, parts[level][0], count)
        })
        gl.bindVertexArray(null); gl.useProgram(program)
      }
      if (later) drawnAs = ''
      return later
    }
    return {
      draw,
      /** A tile has arrived (near: only the fine picture changes), or the background or the fog has changed. */
      changed(all) { staleClose = true; if (all) stale = true },
      /** What is laid on the ground has changed (zones, outlines, rails). */
      marked() { staleMarks = true },
      destroy() { closed = true; gl.getExtension('WEBGL_lose_context')?.loseContext(); canvas.remove() },
    }
  }
  return { load, ground, cover, highest, camera, create, setGround(g) { grid = g }, setFine, setStructures, structures: () => built, setRocks, readRocks, rocks: () => rocks, setKit, setBuilt, kitPoses, levels, crowd, pick, kit: () => kit, setDetail, detail: () => detail, setSeason, season: () => season, grown, curveOf }
})()
if (typeof module !== 'undefined') module.exports = MapRelief
