'use strict'
// Map viewer, no dependencies. Background tiles (WebP pyramid of 384 px, levels
// 0 to 5), fog of war, layers of points and markers. Coordinates are the game's,
// in centimetres, as in the save. Two display settings: fog see-through or black
// (as in the game), interface icons or the game's own glyphs.
// One engine for every map of the interface: GameMap is the map page, GameMap.create() opens another one
// (details of a save…) with its own canvas, camera and data.
function createGameMap(extent = [-480000, -380000, 120000, 220000]) {
  const X0 = -480000, Y0 = -380000, SIZE = 600000, TILE = 384, ZMAX = 5, FOG = 768, TAU = Math.PI * 2
  const [left, top, right, bottom] = extent
  const S0 = TILE / SIZE
  const FOGS = { light: { rgb: [8, 13, 15], alpha: 150, empty: '#0c1a15', sky: [.047, .102, .082] }, black: { rgb: [0, 0, 0], alpha: 255, empty: '#000', sky: [0, 0, 0] } }

  // Shapes of the interface icon set, and glyph files of the game icon set.
  const SHAPES = { cave: 'cave', monolith: 'monolith', geoscanner: 'geoscanner', base: 'base', reactor: 'reactor', lander: 'lander', horizon: 'horizon' }
  const RAIL_COLORS = { T1: '#5fb3e6', T2: '#4dd6a0', T3: '#c77dff', zip: '#f4e04d', other: '#9ad1d4' }
  const GAME_POINTS = new Set(['drone', 'body', 'chest', 'factory', 'extractor', 'power', 'dep_titanium', 'dep_wolfram', 'dep_calcium', 'dep_helium', 'dep_sulphur', 'dep_goethite', 'lore', 'gat_quartz', 'gat_vulpir', 'gat_coralion', 'teleporter', 'ziplines'])
  const GLYPHS = { cave: 'cave', monolith: 'obelisk', geoscanner: 'antenna', base: 'abandonedBase', reactor: 'forgottenEngine', lander: 'orbitalLander', core: 'baseCore', drone: 'drone', body: 'deadBody', death: 'deathSpot', players: 'player', lore: 'lore', unknown: 'unknown' }
  // Drawing order: what matters most is drawn last, discovered above the rest.
  const PRIORITY = { cave: 0, geoscanner: 1, monolith: 2, base: 3, lander: 4, reactor: 5, horizon: 1 }
  const PURITY = { Impure: ['−','#f0a471'], Normal: ['=','#d6e4e9'], Pure: ['+','#72e9b4'] }

  let cv, ctx, w = 0, h = 0, dpr = 1, ready = false
  const cam = { x: (left + right) / 2, y: (top + bottom) / 2, s: 0 }
  let background = 'r1', fogCanvas = null, fogGrid = null, fogStyle = 'light', iconSet = 'ui', purityIcons = false
  let plan = null
  let markers = [], points = [], players = [], monsters = [], rings = [], steps = [], zones = [], rails = [], radiation = [], heat = [], areas = [], outlines = [], erased = []
  let hits = [], hovered = null, selected = null
  let opts = { pick() {}, move() {}, bubble: null, view() {} }
  const tiles = new Map()
  let pending = 0, animation = 0, observer = null, framing = null
  // Relief (map3d.js): the same map with the ground in 3D under it. view is the camera of the picture being drawn, null on the flat map.
  let relief = null, view = null, yaw = 0, pitch = null
  // A brush (public site, discovery drawn by hand): {radius in cm, paint(x, y)}. While it is set, dragging paints instead of moving the map.
  let brush = null, pointer = null

  // ---- Icons ------------------------------------------------------------------
  const icons = new Map()
  const glyphImages = {}
  function glyphImage(name) {
    if (!glyphImages[name]) {
      const i = new Image()
      i.onload = () => { icons.clear(); request() }
      // A name is a glyph of /assets/icons; a path ("/assets/items/…") is an icon of an item (blueprint chests).
      i.src = name.startsWith('/') ? name : '/assets/icons/' + name + '.png'
      glyphImages[name] = i
    }
    const i = glyphImages[name]
    return i.complete && i.naturalWidth ? i : null
  }
  // Game glyphs (white on transparent) on a dark disc, ringed in the layer colour.
  // A dark halo keeps them readable on bright terrain; hidden places are dashed and faded.
  function drawGameIcon(c, cat, state, r, color, glyph) {
    // A place spotted but not identified shows its type like the others (no "unknown place").
    const hidden = state === 'Hidden'
    const ring = Math.max(2, r * .2)
    c.beginPath(); c.arc(0, 0, r + 1.2, 0, TAU); c.fillStyle = 'rgba(0,0,0,.5)'; c.fill()
    c.beginPath(); c.arc(0, 0, r, 0, TAU); c.fillStyle = hidden ? 'rgba(14,20,23,.62)' : '#0d1417'; c.fill()
    if (!hidden) { c.fillStyle = color + '40'; c.fill() }
    c.beginPath(); c.arc(0, 0, r - ring / 2, 0, TAU)
    c.lineWidth = ring
    c.strokeStyle = hidden ? 'rgba(175,190,195,.85)' : color
    if (hidden) c.setLineDash([ring * 1.1, ring * .9])
    c.stroke(); c.setLineDash([])
    // Not on the map of the game: no glyph of its own, the shape of the interface.
    if (cat === 'horizon') { c.fillStyle = c.strokeStyle = '#fff'; drawShape(c, 'horizon', r); return }
    const img = glyphImage(glyph || GLYPHS[cat] || 'unknown')
    if (!img) return
    const g = r * 1.4
    c.globalAlpha = hidden ? .5 : 1
    c.drawImage(img, -g / 2, -g / 2, g, g)
    c.globalAlpha = 1
  }
  function drawShape(c, shape, r) {
    c.beginPath()
    switch (shape) {
      case 'cave': c.arc(0, r * .25, r * .5, Math.PI, 0); c.lineTo(r * .5, r * .3); c.lineTo(-r * .5, r * .3); c.closePath(); break
      case 'monolith': c.moveTo(0, -r * .62); c.lineTo(r * .3, 0); c.lineTo(0, r * .62); c.lineTo(-r * .3, 0); c.closePath(); break
      case 'geoscanner':
        c.arc(0, r * .2, r * .16, 0, TAU); c.fill(); c.beginPath()
        c.lineWidth = r * .13; c.arc(0, r * .2, r * .38, -2.4, -.74); c.stroke(); c.beginPath(); c.arc(0, r * .2, r * .6, -2.3, -.84); c.stroke(); return
      case 'base': c.moveTo(0, -r * .5); c.lineTo(r * .5, -r * .05); c.lineTo(r * .36, -r * .05); c.lineTo(r * .36, r * .45); c.lineTo(-r * .36, r * .45); c.lineTo(-r * .36, -r * .05); c.lineTo(-r * .5, -r * .05); c.closePath(); break
      case 'reactor': for (let i = 0; i < 6; i++) { const a = Math.PI / 3 * i + Math.PI / 6; c[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r * .5, Math.sin(a) * r * .5) } c.closePath(); break
      case 'lander': c.moveTo(0, -r * .5); c.lineTo(r * .48, r * .4); c.lineTo(-r * .48, r * .4); c.closePath(); break
      case 'core': c.rect(-r * .38, -r * .38, r * .76, r * .76); c.moveTo(0, -r * .6); c.lineTo(0, -r * .38); break
      // A structure on the horizon: a sphere held in a ring (the second Forgotten Engine).
      case 'horizon': c.arc(0, 0, r * .24, 0, TAU); c.fill(); c.beginPath(); c.lineWidth = r * .15; c.arc(0, 0, r * .5, 0, TAU); c.stroke(); return
      default: c.arc(0, 0, r * .4, 0, TAU)
    }
    c.fill()
  }
  // Visited place (a cave where a gatherable was depleted): a small green badge with a tick, bottom right.
  function drawVisited(c, r) {
    const b = Math.max(5, r * .5), x = r * .72, y = r * .72
    c.beginPath(); c.arc(x, y, b + 1.2, 0, TAU); c.fillStyle = 'rgba(5,9,10,.9)'; c.fill()
    c.beginPath(); c.arc(x, y, b, 0, TAU); c.fillStyle = '#5ee0a0'; c.fill()
    c.beginPath(); c.moveTo(x - b * .5, y + b * .02); c.lineTo(x - b * .12, y + b * .4); c.lineTo(x + b * .52, y - b * .36)
    c.lineWidth = Math.max(1.6, b * .3); c.lineCap = 'round'; c.lineJoin = 'round'; c.strokeStyle = '#06130d'; c.stroke(); c.lineCap = 'butt'
  }
  function icon(cat, state, size, color, visited = false, glyph = '') {
    const key = iconSet + cat + state + size + color + dpr + (visited ? 'v' : '') + glyph
    if (icons.has(key)) return icons.get(key)
    const px = Math.ceil((size + 6) * dpr), o = document.createElement('canvas')
    o.width = o.height = px
    const c = o.getContext('2d'), r = size / 2
    c.scale(dpr, dpr); c.translate((size + 6) / 2, (size + 6) / 2)
    if (iconSet === 'game') {
      drawGameIcon(c, cat, state, r, color, glyph)
    } else {
      const hidden = state === 'Hidden'
      c.beginPath(); c.arc(0, 0, r, 0, TAU)
      c.fillStyle = hidden ? 'rgba(12,18,20,.55)' : color; c.fill()
      c.lineWidth = 1.6; c.strokeStyle = hidden ? color : 'rgba(5,9,10,.9)'; c.stroke()
      c.fillStyle = c.strokeStyle = hidden ? color : '#0b1114'
      drawShape(c, SHAPES[cat] || 'cave', r)
    }
    if (visited) drawVisited(c, r)
    icons.set(key, o)
    return o
  }

  // ---- Camera -----------------------------------------------------------------
  const sMin = () => Math.min(w / (right - left), h / (bottom - top)) * .92
  // In relief the map is made of the shapes of the game, not of a picture: it can be looked at four times closer.
  const sMax = () => plan ? Math.max(.15, sMin() * 5) : S0 * (1 << ZMAX) * (relief ? 9 : 2.2)
  // In relief, seen at a low angle: what is far away (in the haze) is not drawn, so that the icons of the whole map do not pile up
  // on the horizon. The players are always drawn.
  const tooFar = deep => !!view && deep > view.dist * 2.8
  // z: the real height of the thing when the save gives it (a base on top of a pillar); otherwise it stands on the ground.
  const toScreen = (x, y, z) => view ? (Number.isFinite(z) ? view.project(x, y, z) : view.project(x, y)) : [(x - cam.x) * cam.s + w / 2, (y - cam.y) * cam.s + h / 2]
  // Moves and zooms use the flat ground (steady); what is under the pointer is read on the relief.
  const toWorld = (sx, sy) => view ? view.plane(sx, sy) : [cam.x + (sx - w / 2) / cam.s, cam.y + (sy - h / 2) / cam.s]
  const under = (sx, sy) => view ? view.pick(sx, sy) : toWorld(sx, sy)
  const look = () => { view = relief ? MapRelief.camera({ x: cam.x, y: cam.y, s: cam.s, w, h, yaw, pitch, zoom: Math.log2(cam.s / sMin()) }) : null }
  // Shapes laid on the ground. On the relief their outline follows it, a point every 25 m at least.
  function trace(ring) {
    const last = ring[ring.length - 1]
    let from = last
    ctx.moveTo(...toScreen(last[0], last[1]))
    for (const to of ring) {
      const n = Math.min(60, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 2500))
      for (let k = 1; k <= n; k++) ctx.lineTo(...toScreen(from[0] + (to[0] - from[0]) * k / n, from[1] + (to[1] - from[1]) * k / n))
      from = to
    }
    ctx.closePath()
  }
  function circle(x, y, r) {
    if (!view) { const [sx, sy] = toScreen(x, y); ctx.moveTo(sx + r * cam.s, sy); ctx.arc(sx, sy, r * cam.s, 0, TAU); return }
    trace(Array.from({ length: 28 }, (_, i) => [x + r * Math.cos(i / 28 * TAU), y + r * Math.sin(i / 28 * TAU)]))
  }
  function box(z, ex, ey) {
    const a = (z.yaw || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a)
    const corners = [[-ex, -ey], [ex, -ey], [ex, ey], [-ex, ey]].map(([u, v]) => [z.x + c * u - s * v, z.y + s * u + c * v])
    if (view) { trace(corners); return }
    corners.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](...toScreen(x, y))); ctx.closePath()
  }
  // Smoothed: a curve from the middle of each side to the next one, the corner as control point.
  function smooth(ring) {
    if (ring.length < 3) return
    if (view) { trace(ring); return }
    const p = ring.map(([gx, gy]) => toScreen(gx, gy)), n = p.length, mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    ctx.moveTo(...mid(p[n - 1], p[0]))
    for (let i = 0; i < n; i++) ctx.quadraticCurveTo(p[i][0], p[i][1], ...mid(p[i], p[(i + 1) % n]))
    ctx.closePath()
  }
  function clamp() {
    cam.s = Math.min(sMax(), Math.max(sMin(), cam.s))
    cam.x = Math.min(right, Math.max(left, cam.x)); cam.y = Math.min(bottom, Math.max(top, cam.y))
  }
  function zoomAt(sx, sy, f) {
    const [wx, wy] = toWorld(sx, sy)
    cam.s *= f; clamp()
    if (relief) { look(); const [nx, ny] = toWorld(sx, sy); cam.x += wx - nx; cam.y += wy - ny } else { cam.x = wx - (sx - w / 2) / cam.s; cam.y = wy - (sy - h / 2) / cam.s }
    clamp(); request()
  }
  function fit() { cam.x = (left + right) / 2; cam.y = (top + bottom) / 2; cam.s = sMin(); request() }
  // Shows the box [x0, y0, x1, y1] (game cm) with a margin; kept until the canvas has a size (a hidden tab).
  function frameBox(b) {
    if (!w || !h) { framing = b; return }
    const [x0, y0, x1, y1] = b, m = 1.35, span = Math.max(x1 - x0, y1 - y0, 15000) * m
    cam.x = (x0 + x1) / 2; cam.y = (y0 + y1) / 2; cam.s = Math.min(w, h) / span; clamp(); request()
  }
  function center(x, y, s) { cam.x = x; cam.y = y; if (s) cam.s = s; clamp(); request() }

  // ---- Background tiles ---------------------------------------------------------
  // The public site stores the tiles in packs: one for the levels 0 to 3 of a map, then one for each
  // square of 8 × 8 tiles. A pack is: the number of tiles (2 bytes), for each its level, column, row (1 byte each) and
  // length (4 bytes), then the WebP files end to end. The container serves the tiles one by one.
  const PACKED = false
  const packs = new Map()
  function pack(map, z, x, y) {
    const id = map + '/' + (z <= 3 ? 'low' : z + '_' + (x >> 3) + '_' + (y >> 3))
    let p = packs.get(id)
    if (p) { packs.delete(id); packs.set(id, p); return p }
    p = fetch('/assets/map/' + id + '.pack', { credentials: 'same-origin' }).then(r => r.ok ? r.arrayBuffer() : null).then(b => {
      if (!b) return null
      const v = new DataView(b), n = v.getUint16(0, true), m = new Map()
      let at = 2 + n * 7
      for (let i = 0; i < n; i++) {
        const o = 2 + i * 7, len = v.getUint32(o + 3, true)
        m.set(v.getUint8(o) + '/' + v.getUint8(o + 1) + '_' + v.getUint8(o + 2), new Blob([new Uint8Array(b, at, len)], { type: 'image/webp' }))
        at += len
      }
      return m
    }).catch(() => { packs.delete(id); return null })
    packs.set(id, p)
    if (packs.size > 24) for (const old of packs.keys()) { packs.delete(old); if (packs.size <= 18) break }
    return p
  }
  function tile(z, x, y, load = true) {
    const k = background + '/' + z + '/' + x + '_' + y
    let t = tiles.get(k)
    if (t) { tiles.delete(k); tiles.set(k, t) }
    else if (load) {
      t = new Image(); t.decoding = 'async'; t.onload = () => { if (t.src.startsWith('blob:')) URL.revokeObjectURL(t.src); relief?.changed(z <= 2); request() }
      if (PACKED) pack(background, z, x, y).then(m => { const b = m && m.get(z + '/' + x + '_' + y); if (b && tiles.get(k) === t) t.src = URL.createObjectURL(b) })
      else t.src = '/assets/map/' + k + '.webp'
      tiles.set(k, t)
      if (tiles.size > 420) for (const old of tiles.keys()) { tiles.delete(old); if (tiles.size <= 360) break }
    }
    return t && t.complete && t.naturalWidth ? t : null
  }
  // Square of the map painted for the relief: tiles then fog, seen from above (the fog hides there what it hides on the flat map).
  // With marks: what is laid on the ground instead (zones, outlines, rails), on a clear picture, its lines as thick as on the screen
  // (the picture has more points than the part of the screen it covers).
  function paintSquare(c, x, y, cm, px, marks = false) {
    const keep = [ctx, w, h, dpr, view, { ...cam }], zoom = Math.log2(cam.s / sMin()), thick = marks ? Math.max(1, px * cam.s / cm) : 1
    ctx = c; w = h = px / thick; dpr = 1; view = null; cam.s = px / thick / cm; cam.x = x + cm / 2; cam.y = y + cm / 2
    try {
      c.setTransform(thick, 0, 0, thick, 0, 0)
      if (marks) { c.clearRect(0, 0, w, h); drawGround(zoom) } else { drawBackground(); drawFog() }
    } finally { let k; [ctx, w, h, dpr, view, k] = keep; Object.assign(cam, k) }
  }
  function drawBackground() {
    ctx.fillStyle = plan ? '#0c1215' : FOGS[fogStyle].empty; ctx.fillRect(0, 0, w, h)
    if (plan) {
      if (plan.complete && plan.naturalWidth) {
        const [x, y] = toScreen(left, top)
        ctx.drawImage(plan, x, y, (right - left) * cam.s, (bottom - top) * cam.s)
      }
      return
    }
    const z = Math.max(0, Math.min(ZMAX, Math.ceil(Math.log2(cam.s * dpr / S0) - .15)))
    const n = 1 << z, tw = SIZE / n
    const [vx0, vy0] = toWorld(0, 0), [vx1, vy1] = toWorld(w, h)
    const i0 = Math.max(0, Math.floor((vx0 - X0) / tw)), i1 = Math.min(n - 1, Math.floor((vx1 - X0) / tw))
    const j0 = Math.max(0, Math.floor((vy0 - Y0) / tw)), j1 = Math.min(n - 1, Math.floor((vy1 - Y0) / tw))
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const [ax, ay] = toScreen(X0 + i * tw, Y0 + j * tw), [bx, by] = toScreen(X0 + (i + 1) * tw, Y0 + (j + 1) * tw)
      const dx = Math.floor(ax), dy = Math.floor(ay), dw = Math.ceil(bx) - dx, dh = Math.ceil(by) - dy
      const img = tile(z, i, j)
      if (img) { ctx.drawImage(img, dx, dy, dw, dh); continue }
      // Coarser tile already in memory, stretched until the sharp one arrives.
      for (let zz = z - 1; zz >= 0; zz--) {
        const d = z - zz, p = tile(zz, i >> d, j >> d, zz <= 2)
        if (!p) continue
        const sub = TILE >> d
        ctx.drawImage(p, (i % (1 << d)) * sub, (j % (1 << d)) * sub, sub, sub, dx, dy, dw, dh)
        break
      }
    }
  }

  // ---- Fog of war ---------------------------------------------------------------
  function buildFog(grid) {
    fogGrid = grid
    relief?.changed(true)
    if (!grid) { fogCanvas = null; request(); return }
    const raw = document.createElement('canvas'); raw.width = raw.height = FOG
    const b = raw.getContext('2d'), img = b.createImageData(FOG, FOG), { rgb: [r, g, bl], alpha } = FOGS[fogStyle]
    for (let i = 0; i < grid.length; i++) {
      const o = i * 4
      img.data[o] = r; img.data[o + 1] = g; img.data[o + 2] = bl; img.data[o + 3] = grid[i] > 0 ? 0 : alpha
    }
    b.putImageData(img, 0, 0)
    fogCanvas = document.createElement('canvas'); fogCanvas.width = fogCanvas.height = FOG
    // Sharp first, then softened on top: the edges of the map stay covered.
    const v = fogCanvas.getContext('2d'); v.drawImage(raw, 0, 0); v.filter = 'blur(1.1px)'; v.drawImage(raw, 0, 0)
    request()
  }
  function drawFog() {
    if (!fogCanvas) return
    const [mx, my] = toScreen(X0, Y0), t = SIZE * cam.s
    const u0 = Math.max(0, -mx / t), u1 = Math.min(1, (w - mx) / t), v0 = Math.max(0, -my / t), v1 = Math.min(1, (h - my) / t)
    if (u1 <= u0 || v1 <= v0) return
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(fogCanvas, u0 * FOG, v0 * FOG, (u1 - u0) * FOG, (v1 - v0) * FOG, mx + u0 * t, my + v0 * t, (u1 - u0) * t, (v1 - v0) * t)
  }

  // ---- Layers -------------------------------------------------------------------
  // Several shapes drawn as one: path() lays them all in one path. Their outlines are stroked twice as thick on a spare picture,
  // then everything inside the shapes is wiped: only the outer half of the outline of their union is left, with its dashes.
  let spare = null
  function merged(path, fill, stroke, dash, width) {
    const page = ctx, c = page.canvas
    if (typeof document === 'undefined' || !c) { page.beginPath(); path(); page.fillStyle = fill; page.fill(); page.setLineDash(dash); page.lineWidth = width; page.strokeStyle = stroke; page.stroke(); page.setLineDash([]); return }
    spare ||= document.createElement('canvas')
    if (spare.width !== c.width || spare.height !== c.height) { spare.width = c.width; spare.height = c.height }
    const g = spare.getContext('2d')
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, spare.width, spare.height); g.setTransform(page.getTransform())
    ctx = g
    try {
      g.beginPath(); path()
      g.setLineDash(dash); g.lineWidth = width * 2; g.strokeStyle = stroke; g.stroke(); g.setLineDash([])
      g.globalCompositeOperation = 'destination-out'; g.fillStyle = '#000'; g.fill()
      g.globalCompositeOperation = 'source-over'; g.fillStyle = fill; g.fill()
    } finally { ctx = page }
    page.save(); page.setTransform(1, 0, 0, 1, 0, 0); page.drawImage(spare, 0, 0); page.restore()
  }
  // What is laid on the ground: zones, outlines, circles and rails. On the flat map it is drawn with the layers; on the relief it is
  // painted into a picture of its own that the relief lays on the ground, so that a zone follows the slopes and
  // is hidden by what stands in front of it instead of being drawn across a building.
  function drawGround(zoom) {
    // Zones where building is forbidden: boxes turned by their yaw, dashed red outline on a light fill. Boxes that overlap are
    // drawn as one shape: one outline around them all, no line crossing inside, one even fill.
    const seen = zones.filter(z => { const [x, y] = toScreen(z.x, z.y), m = Math.max(z.ex, z.ey) * cam.s * 1.5; return !(x + m < 0 || y + m < 0 || x - m > w || y - m > h) })
    if (seen.length) merged(() => { for (const z of seen) box(z, z.ex, z.ey) }, 'rgba(255,107,107,.07)', 'rgba(255,107,107,.85)', [6, 4], 1.4)
    // Radiation, lines only: one outline per radiation layer of the game, merged once from the hundreds
    // of boxes it lays (before and after the Forgotten Engine, world-zones.json), and a circle around each obelisk, kept
    // visible from afar (at least 4 px). Heat: orange circles. Fixed zones of the level.
    for (const layer of radiation) {
      ctx.beginPath()
      for (const ring of layer.rings || []) smooth(ring)
      // Obelisks: a circle of the half side of their square of radiation, 6.25 m, at least 4 px.
      for (const q of layer.squares || []) {
        const [x, y] = toScreen(q.x, q.y), r = Math.max(4, Math.max(q.ex, q.ey) * cam.s)
        if (x + r < 0 || y + r < 0 || x - r > w || y - r > h) continue
        circle(q.x, q.y, r / cam.s)
      }
      ctx.setLineDash(layer.dash || [7, 5]); ctx.lineWidth = 2; ctx.strokeStyle = layer.color || 'rgba(182,227,74,.95)'; ctx.stroke(); ctx.setLineDash([])
    }
    // Dangerous areas (corrosion, infection, deadly walls): their box turned by its yaw, or their circle, in the colour of the layer.
    for (const z of areas) {
      const [x, y] = toScreen(z.x, z.y), ex = Math.max(6, z.ex * cam.s), ey = Math.max(6, z.ey * cam.s), m = Math.max(ex, ey) * 1.5   // visible from afar
      if (x + m < 0 || y + m < 0 || x - m > w || y - m > h) continue
      ctx.beginPath()
      if (z.r) circle(z.x, z.y, Math.max(6 / cam.s, z.r)); else box(z, ex / cam.s, ey / cam.s)
      ctx.fillStyle = z.color + '22'; ctx.fill(); ctx.setLineDash([5, 4]); ctx.lineWidth = 1.6; ctx.strokeStyle = z.color; ctx.stroke(); ctx.setLineDash([])
    }
    // Merged areas (corrosive sulphur gas): rings filled lightly (holes kept) and outlined, smoothed like the radiation.
    for (const o of outlines) {
      ctx.beginPath()
      for (const ring of o.rings || []) smooth(ring)
      ctx.fillStyle = o.color + '33'; ctx.fill('evenodd'); ctx.lineWidth = 2; ctx.strokeStyle = o.color; ctx.stroke()
    }
    for (const z of heat) {
      const [x, y] = toScreen(z.x, z.y), r = z.r * cam.s
      if (x + r < 0 || y + r < 0 || x - r > w || y - r > h) continue
      ctx.beginPath(); circle(z.x, z.y, Math.max(2 / cam.s, z.r)); ctx.fillStyle = 'rgba(255,138,61,.1)'; ctx.fill()
      ctx.setLineDash([4, 4]); ctx.lineWidth = 1.2; ctx.strokeStyle = 'rgba(255,138,61,.85)'; ctx.stroke(); ctx.setLineDash([])
    }
    for (const a of rings) {
      const [x, y] = toScreen(a.x, a.y), r = a.r * cam.s
      if (x + r < 0 || y + r < 0 || x - r > w || y - r > h) continue
      ctx.beginPath(); circle(a.x, a.y, a.r)
      ctx.fillStyle = 'rgba(242,201,76,.05)'; ctx.fill()
      ctx.setLineDash(a.estimated ? [2, 5] : [6, 5]); ctx.lineWidth = 1.6; ctx.strokeStyle = a.estimated ? 'rgba(242,201,76,.55)' : 'rgba(242,201,76,.8)'; ctx.stroke(); ctx.setLineDash([])
    }
    // Rails: cubic Hermite curves through their points with the tangents of the game (as Unreal draws its splines), coloured by tier.
    if (rails.length) {
      ctx.lineWidth = Math.max(1.4, Math.min(4, 1 + zoom * .4)); ctx.lineCap = 'round'
      for (const r of rails) {
        const p = r.pts
        if (!p || p.length < 2) continue
        const [sx, sy] = toScreen(p[0][0], p[0][1])
        if (sx < -400 || sy < -400 || sx > w + 400 || sy > h + 400) continue
        ctx.strokeStyle = RAIL_COLORS[r.kind] || RAIL_COLORS.T1
        ctx.beginPath(); ctx.moveTo(sx, sy)
        for (let i = 0; i + 1 < p.length; i++) {
          const [x0, y0, a0, b0] = p[i], [x1, y1, a1, b1] = p[i + 1]
          for (let k = 1; k <= 8; k++) {
            const t = k / 8, t2 = t * t, t3 = t2 * t
            const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2
            const [qx, qy] = toScreen(h00 * x0 + h10 * a0 + h01 * x1 + h11 * a1, h00 * y0 + h10 * b0 + h01 * y1 + h11 * b1)
            ctx.lineTo(qx, qy)
          }
        }
        ctx.stroke()
      }
    }
  }
  function drawLayers(now) {
    hits = []
    const zoom = Math.log2(cam.s / sMin())
    if (!view) drawGround(zoom)
    // On a plan (inside of the Forgotten Engine) a point is a few metres from the next one: drawn larger, with an edge, from the start.
    const dot = plan ? Math.min(8, 4.5 + zoom * .7) : Math.min(4.5, 1.4 + zoom * .55)
    // With the icons of the game, the drone debris and the dead bodies take their map icon (the other points have none in the game);
    // a blueprint chest shows the blueprint it still holds, or the duplicate blueprint when all of it is already known.
    const pin = Math.round(plan ? Math.min(28, 17 + zoom * 2) : Math.min(22, 12 + zoom * 1.6))
    for (const p of points) {
      const [x, y, deep] = toScreen(p.x, p.y, p.z)
      if (x < -12 || y < -12 || x > w + 12 || y > h + 12 || tooFar(deep)) continue
      if (p.cat === 'room') continue
      // Without an icon of its own (a building with no icon in the game data), the point stays a dot.
      const illustrated = iconSet === 'game' && GAME_POINTS.has(p.cat) && (p.glyph || GLYPHS[p.cat])
      if (illustrated) {
        const o = icon(p.cat, null, pin, p.color, false, p.glyph || ''), d = o.width / dpr
        ctx.drawImage(o, x - d / 2, y - d / 2, d, d)
      } else {
        ctx.fillStyle = p.color
        if (p.square) ctx.fillRect(x - dot * .7, y - dot * .7, dot * 1.4, dot * 1.4)
        else { ctx.beginPath(); ctx.arc(x, y, dot, 0, TAU); ctx.fill() }
        if (plan) {
          ctx.strokeStyle = 'rgba(5,9,10,.9)'; ctx.lineWidth = 1.4
          if (p.square) ctx.strokeRect(x - dot * .7, y - dot * .7, dot * 1.4, dot * 1.4); else ctx.stroke()
        }
      }
      const radius = illustrated ? pin / 2 : dot
      if (plan && (p === selected || p === hovered)) { ctx.beginPath(); ctx.arc(x, y, radius + 4, 0, TAU); ctx.strokeStyle = '#fff'; ctx.lineWidth = p === selected ? 2.2 : 1.4; ctx.stroke() }
      const purity = purityIcons && p.deposit && PURITY[p.deposit.purity]
      if (purity) {
        const [mark,color] = purity
        const bx = x + radius, by = y - radius
        ctx.beginPath(); ctx.arc(bx,by,5.5,0,TAU); ctx.fillStyle = '#101719'; ctx.fill()
        ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.stroke()
        ctx.fillStyle = color; ctx.font = 'bold 9px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
        ctx.fillText(mark,bx,by+.5)
      }
      // Clickable at every zoom: a few pixels around the dot.
      if (p.info) hits.push({ x, y, r: Math.max(6, radius + (purity ? 6 : 3)), item: p })
      if (p.label && zoom > 1.3) label(p.label, x, y - 10)
    }
    // Names of the rooms, above the things they hold.
    if (plan) roomNames()
    if (steps.length) {
      ctx.fillStyle = 'rgba(94,224,160,.85)'
      for (const p of steps) { const [x, y] = toScreen(p[0], p[1]); ctx.beginPath(); ctx.arc(x, y, 2.2, 0, TAU); ctx.fill() }
    }
    // Marker size grows with the zoom, never below 20 px so glyphs stay legible.
    const base = Math.round(Math.min(30, 20 + zoom * 1.6))
    for (const m of markers) {
      const [x, y, deep] = toScreen(m.x, m.y, m.z ?? m.high)
      if (x < -24 || y < -24 || x > w + 24 || y > h + 24 || (m !== selected && tooFar(deep))) continue
      const isSel = m === selected, isHover = m === hovered && !isSel
      const size = (m.state === 'Hidden' ? base - 4 : base) + (isHover ? 4 : 0)
      const o = icon(m.cat, m.state, size, m.color, m.visited), d = o.width / dpr
      if (isSel) {
        const pulse = (Math.sin(now / 260) + 1) / 2
        ctx.beginPath(); ctx.arc(x, y, size / 2 + 8 + pulse * 3, 0, TAU); ctx.strokeStyle = `rgba(255,255,255,${.18 + .2 * pulse})`; ctx.lineWidth = 3; ctx.stroke()
      }
      // Attack in progress: the target base core and the active monolith pulse in violet.
      // Base core lost to an attack (infected, tumours to destroy): a red dashed ring.
      if (m.lost && !m.attacked) {
        ctx.beginPath(); ctx.arc(x, y, size / 2 + 8, 0, TAU); ctx.setLineDash([5, 3]); ctx.strokeStyle = "#ff6b6b"; ctx.lineWidth = 2.6; ctx.stroke(); ctx.setLineDash([])
      }
      // Base core overloaded (too much equipment for its cooling): a red ring, which sets it apart from the place of a death.
      if (m.overloaded && !m.lost && !m.attacked) {
        ctx.beginPath(); ctx.arc(x, y, size / 2 + 4, 0, TAU); ctx.strokeStyle = 'rgba(5,9,10,.8)'; ctx.lineWidth = 4.5; ctx.stroke(); ctx.strokeStyle = m.color; ctx.lineWidth = 2.4; ctx.stroke()
      }
      if (m.active || m.attacked) {
        const ph = (now % 1600) / 1600
        ctx.beginPath(); ctx.arc(x, y, size / 2 + 6 + ph * 16, 0, TAU); ctx.strokeStyle = `rgba(183,124,240,${.85 * (1 - ph)})`; ctx.lineWidth = 3; ctx.stroke()
        ctx.beginPath(); ctx.arc(x, y, size / 2 + 4, 0, TAU); ctx.strokeStyle = '#b77cf0'; ctx.lineWidth = 2.4; ctx.stroke()
      }
      if (isSel || isHover) {
        ctx.beginPath(); ctx.arc(x, y, size / 2 + (isSel ? 4.5 : 3.5), 0, TAU)
        ctx.strokeStyle = isSel ? '#fff' : 'rgba(255,255,255,.85)'; ctx.lineWidth = isSel ? 2.2 : 1.6; ctx.stroke()
      }
      // Behind a mountain: faded, still there to click.
      if (view && !isSel && view.hidden(m.x, m.y)) ctx.globalAlpha = isHover ? .6 : .22
      ctx.drawImage(o, x - d / 2, y - d / 2, d, d); ctx.globalAlpha = 1
      hits.push({ x, y, r: size / 2 + 3, item: m })
      if (m.label && zoom > 1.6) label(m.label, x, y + size / 2 + 12)
    }
    // Monsters around the players: a red triangle, larger with their tier.
    for (const m of monsters) {
      const [x, y, deep] = toScreen(m.x, m.y), r = 4.5 + (m.tier || 0) * 1.2 + (plan ? 2 : 0)
      if (x < -12 || y < -12 || x > w + 12 || y > h + 12 || tooFar(deep)) continue
      ctx.beginPath(); ctx.moveTo(x, y + r); ctx.lineTo(x - r, y - r * .8); ctx.lineTo(x + r, y - r * .8); ctx.closePath()
      ctx.fillStyle = m.color; ctx.fill(); ctx.lineWidth = 1.2; ctx.strokeStyle = 'rgba(5,9,10,.9)'; ctx.stroke()
      if (m === selected || m === hovered) { ctx.beginPath(); ctx.arc(x, y, r + 5, 0, TAU); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke() }
      hits.push({ x, y, r: r + 3, item: m })
    }
    for (const j of players) {
      const [x, y] = toScreen(j.x, j.y, j.z)
      if (j.live && !j.paused) {
        const ph = (now / 1400) % 1
        ctx.beginPath(); ctx.arc(x, y, 8 + ph * 14, 0, TAU); ctx.strokeStyle = `rgba(94,224,160,${.7 * (1 - ph)})`; ctx.lineWidth = 2; ctx.stroke()
      }
      // Only connected player paused the game: dimmed marker with a pause sign.
      if (j.paused) ctx.globalAlpha = .55
      const arrow = iconSet === 'game' && j.angle != null && glyphImage('player')
      if (arrow) {
        ctx.beginPath(); ctx.arc(x, y, 11, 0, TAU); ctx.fillStyle = 'rgba(10,15,17,.92)'; ctx.fill()
        ctx.lineWidth = 2.2; ctx.strokeStyle = j.live ? '#5ee0a0' : '#8a999d'; ctx.stroke()
        ctx.save(); ctx.translate(x, y); ctx.rotate(j.angle - (view ? yaw : 0) + Math.PI / 2); ctx.drawImage(arrow, -8, -8, 16, 16); ctx.restore()
      } else {
        ctx.beginPath(); ctx.arc(x, y, 7.5, 0, TAU); ctx.fillStyle = j.live ? '#5ee0a0' : '#7d8b8f'; ctx.fill()
        ctx.lineWidth = 2.5; ctx.strokeStyle = '#fff'; ctx.stroke()
      }
      ctx.globalAlpha = 1
      if (j.paused) { ctx.fillStyle = '#d38cff'; ctx.fillRect(x + 12, y - 16, 3, 10); ctx.fillRect(x + 18, y - 16, 3, 10) }
      if (j === selected) { ctx.beginPath(); ctx.arc(x, y, 15, 0, TAU); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke() }
      label(j.name, x, y - 20, true)
      hits.push({ x, y, r: 12, item: j })
    }
  }
  /**
   * Names of the rooms of a plan (inside the Forgotten Engine). Written one over the other and over the icons they could not be
   * read: each name gets a dark plate, moves above or below its place when that place is taken by an
   * icon or by another name, and a name already written close by is not written twice. A name that finds no free place is left
   * out until the map is zoomed in.
   */
  function roomNames() {
    const taken = []
    const hit = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]
    for (const p of points) if (p.cat !== 'room') { const [x, y] = toScreen(p.x, p.y, p.z); taken.push([x - 11, y - 11, x + 11, y + 11]) }
    for (const m of markers) { const [x, y] = toScreen(m.x, m.y, m.z ?? m.high); taken.push([x - 13, y - 13, x + 13, y + 13]) }
    const written = []
    ctx.font = '600 11px system-ui,-apple-system,"Segoe UI",sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    for (const p of points) {
      if (p.cat !== 'room' || !p.label) continue
      const [x, y] = toScreen(p.x, p.y)
      if (x < -80 || y < -40 || x > w + 80 || y > h + 40) continue
      if (written.some(n => n.text === p.label && Math.hypot(n.x - x, n.y - y) < 190)) continue
      const half = ctx.measureText(p.label).width / 2 + 6
      let box = null
      for (const dy of [0, -17, 17, -34, 34, -51, 51]) {
        const b = [x - half, y + dy - 9, x + half, y + dy + 9]
        if (!taken.some(t => hit(t, b))) { box = b; break }
      }
      if (!box) continue
      taken.push(box); written.push({ text: p.label, x, y })
      const cy = (box[1] + box[3]) / 2
      ctx.fillStyle = 'rgba(8,14,16,.82)'; ctx.beginPath(); ctx.roundRect ? ctx.roundRect(box[0], box[1], box[2] - box[0], 18, 5) : ctx.rect(box[0], box[1], box[2] - box[0], 18); ctx.fill()
      ctx.fillStyle = '#dfe9e6'; ctx.fillText(p.label, x, cy + .5)
    }
  }
  function label(text, x, y, strong) {
    ctx.font = `${strong ? 700 : 600} 12px system-ui,-apple-system,"Segoe UI",sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    ctx.lineWidth = 3.5; ctx.lineJoin = 'round'; ctx.strokeStyle = 'rgba(5,9,10,.88)'; ctx.strokeText(text, x, y); ctx.fillStyle = '#eef4f2'; ctx.fillText(text, x, y)
  }

  // ---- Rendering ----------------------------------------------------------------
  function request() { if (!pending && ready) pending = requestAnimationFrame(render) }
  function render(now) {
    pending = 0
    // Not drawn while it has no size (a map in a hidden tab): the camera has no scale yet.
    if (!w || !h || !cam.s) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    look()
    if (relief) {
      ctx.clearRect(0, 0, w, h)
      const sky = FOGS[fogGrid ? fogStyle : 'light'].sky // the whole map shown: a day sky, even with the black fog
      if (relief.draw(view, { dpr, sky, now: performance.now() })) setTimeout(request, 60)
    } else { drawBackground(); drawFog() }
    drawLayers(now || performance.now())
    // What the eraser went over (public site): one red wash above everything, so that it shows on the buildings themselves.
    if (erased.length) {
      ctx.beginPath()
      for (const [ex, ey, er] of erased) { const [sx, sy] = toScreen(ex, ey), sr = Math.max(2, er * cam.s); ctx.moveTo(sx + sr, sy); ctx.arc(sx, sy, sr, 0, TAU) }
      ctx.fillStyle = 'rgba(255,82,82,.38)'; ctx.fill()
    }
    if (brush && pointer) { ctx.beginPath(); ctx.arc(pointer[0], pointer[1], Math.max(3, brush.radius * cam.s), 0, TAU); ctx.lineWidth = 1.6; ctx.strokeStyle = '#fff'; ctx.setLineDash([5, 4]); ctx.stroke(); ctx.setLineDash([]) }
    if (players.some(j => j.live) || selected) { cancelAnimationFrame(animation); animation = requestAnimationFrame(() => { animation = 0; request() }) }
    opts.view && opts.view(cam.s, relief ? yaw : 0)
  }
  function resize() {
    if (!cv) return
    // Sizes in page pixels (clientWidth), not screen pixels: on a large screen the page is enlarged (layout.css),
    // and the enlargement goes into the sharpness of the drawing instead.
    const box = cv.parentElement, r = box.getBoundingClientRect()
    if (!box.clientWidth || !box.clientHeight) return
    const first = !w, grown = r.width / box.clientWidth || 1
    w = box.clientWidth; h = box.clientHeight; dpr = Math.min(typeof MapRelief !== 'undefined' && MapRelief.detail && MapRelief.detail() === 0 ? 1 : grown > 1.01 ? 2.5 : 2, (window.devicePixelRatio || 1) * grown)
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr)
    icons.clear()
    if (framing) { const f = framing; framing = null; frameBox(f) } else if (first || !cam.s) fit(); else { clamp(); request() }
  }

  // ---- Interaction ------------------------------------------------------------------
  // Pointer place on the canvas in page pixels. offsetX is in screen pixels where the page is enlarged (layout.css),
  // and browsers differ, so it is worked out from the canvas rectangle.
  function ex(e) { const r = cv.getBoundingClientRect(); return (e.clientX - r.left) * (cv.clientWidth / r.width || 1) }
  function ey(e) { const r = cv.getBoundingClientRect(); return (e.clientY - r.top) * (cv.clientHeight / r.height || 1) }
  function target(sx, sy) {
    let best = null, d0 = Infinity
    for (const d of hits) { const d2 = Math.hypot(d.x - sx, d.y - sy); if (d2 <= d.r && d2 < d0) { d0 = d2; best = d } }
    return best
  }
  // Everything under the pointer, nearest first (several icons on top of each other).
  function targets(sx, sy) {
    const seen = new Set()
    return hits.map(d => ({ d, k: Math.hypot(d.x - sx, d.y - sy) })).filter(o => o.k <= o.d.r).sort((a, b) => a.k - b.k)
      .map(o => o.d).filter(d => !seen.has(d.item) && seen.add(d.item))
  }
  function turn(a) { yaw = Math.atan2(Math.sin(yaw + a), Math.cos(yaw + a)); if (Math.abs(yaw) < .02 && Math.abs(a) < .02) yaw = 0; look(); request() }
  // The tilt chosen by hand, from the one shown (the zoom gives it until then); it stays until the relief is left or the north is asked.
  function lean(a) { pitch = Math.min(1.47, Math.max(0, (pitch === null ? (view ? view.tilt : 0) : pitch) + a)); look(); request() }
  /** Relief on or off. Resolves true when it is shown, false when this browser cannot (the flat map stays). */
  let asked = false
  async function setRelief(on) {
    asked = !!on
    if (!on) { if (relief) { relief.destroy(); relief = null; view = null; yaw = 0; pitch = null; cv.classList.remove('over'); request() } return true }
    if (relief) return true
    let under = null
    try {
      await MapRelief.load()
      if (!asked || relief || !cv || !ready) return !!relief
      under = document.createElement('canvas'); under.className = 'relief'; under.setAttribute('aria-hidden', 'true')
      relief = MapRelief.create(under, { paint: paintSquare, loaded: () => request(), lost: () => { setRelief(false); opts.lost && opts.lost() } })
      cv.before(under); cv.classList.add('over')
      request()
      return true
    } catch (e) { console.error(e); if (under) under.remove(); relief = null; request(); return false }
  }
  function wire() {
    const active = new Map(); let pinch = 0, bearing = null, moved = false, turning = false
    let painting = false
    cv.addEventListener('pointerdown', e => {
      cv.setPointerCapture(e.pointerId); active.set(e.pointerId, [ex(e), ey(e)]); moved = false; turning = e.button === 2 || e.button === 1 || e.ctrlKey || e.shiftKey   // right or middle button, or Ctrl / Shift: turn and tilt
      // With a brush, the main button (or one finger) paints; the other buttons and two fingers still move the map.
      painting = !!brush && e.button === 0 && active.size === 1 && !turning
      if (painting) { pointer = [ex(e), ey(e)]; brush.paint(...toWorld(ex(e), ey(e))); request() }
      if (active.size === 2) { if (painting) brush.paint(null, null); painting = false; const [a, b] = [...active.values()]; pinch = Math.hypot(a[0] - b[0], a[1] - b[1]) }
    })
    cv.addEventListener('pointermove', e => {
      const before = active.get(e.pointerId)
      if (brush) { pointer = [ex(e), ey(e)]; request() }
      if (before && painting) { moved = true; active.set(e.pointerId, [ex(e), ey(e)]); brush.paint(...toWorld(ex(e), ey(e))); return }
      if (before) {
        if (active.size === 1) {
          const dx = ex(e) - before[0], dy = ey(e) - before[1]
          if (Math.abs(dx) + Math.abs(dy) > 2) moved = true
          if (relief && turning) { turn(dx * .006); if (Math.abs(dy) > 0) lean(-dy * .006) }
          else if (relief) {
            const [ax, ay] = toWorld(before[0], before[1]), [bx, by] = toWorld(ex(e), ey(e))
            cam.x += ax - bx; cam.y += ay - by; clamp(); look(); request()
          } else { cam.x -= dx / cam.s; cam.y -= dy / cam.s; clamp(); request() }
        }
        active.set(e.pointerId, [ex(e), ey(e)])
        if (active.size === 2) {
          const [a, b] = [...active.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1])
          if (pinch) zoomAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, d / pinch)
          // Two fingers that turn: the relief turns with them.
          const angle = Math.atan2(b[1] - a[1], b[0] - a[0])
          if (relief && bearing !== null) turn(-Math.atan2(Math.sin(angle - bearing), Math.cos(angle - bearing)))
          pinch = d; bearing = angle; moved = true
        }
        hideBubble()
        return
      }
      const [wx, wy] = under(ex(e), ey(e))
      opts.move(wx, wy, wx >= left && wx <= right && wy >= top && wy <= bottom)
      const v = target(ex(e), ey(e)), next = v && v.item
      if (next !== hovered) { hovered = next; request() }
      cv.style.cursor = hovered ? 'pointer' : 'grab'
      if (hovered && opts.bubble) showBubble(hovered, v.x, v.y); else hideBubble()
    })
    const end = e => {
      active.delete(e.pointerId); if (active.size < 2) { pinch = 0; bearing = null }
      if (painting || brush) { if (painting) brush.paint(null, null); painting = false; return }
      if (!moved && e.type === 'pointerup' && e.button === 0) {
        // Several things under the pointer: the page shows a short list to choose from.
        const list = targets(ex(e), ey(e))
        if (list.length > 1 && opts.choose) { opts.choose(list.map(d => d.item), ex(e), ey(e)); return }
        const v = list[0]
        // The point of the map under the pointer goes with it: an empty spot can be used too (teleportation).
        const [px, py] = under(ex(e), ey(e))
        selected = v ? v.item : null; opts.pick(selected, px, py); request()
      }
    }
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end)
    cv.addEventListener('pointerleave', () => { hideBubble(); if (hovered) { hovered = null; request() } if (pointer) { pointer = null; request() } opts.move(0, 0, false) })
    cv.addEventListener('contextmenu', e => { if (relief || brush) e.preventDefault() })
    cv.addEventListener('wheel', e => { e.preventDefault(); zoomAt(ex(e), ey(e), Math.exp(-e.deltaY * .0016)) }, { passive: false })
    cv.addEventListener('dblclick', e => zoomAt(ex(e), ey(e), 2))
    cv.addEventListener('keydown', e => {
      const step = 80 / cam.s, c = Math.cos(yaw), s = Math.sin(yaw), go = (x, y) => center(cam.x + c * x - s * y, cam.y + s * x + c * y)
      const k = {
        '+': () => zoomAt(w / 2, h / 2, 1.5), '=': () => zoomAt(w / 2, h / 2, 1.5), '-': () => zoomAt(w / 2, h / 2, 1 / 1.5),
        ArrowLeft: () => e.shiftKey && relief ? turn(-.15) : go(-step, 0), ArrowRight: () => e.shiftKey && relief ? turn(.15) : go(step, 0),
        ArrowUp: () => e.shiftKey && relief ? lean(.08) : go(0, -step), ArrowDown: () => e.shiftKey && relief ? lean(-.08) : go(0, step),
        // In 3D, as in a game: Z Q S D (or W A S D) to move, A / E to turn, R / F to tilt.
        ...(relief && !e.ctrlKey && !e.metaKey ? { z: () => go(0, -step), w: () => go(0, -step), s: () => go(0, step), q: () => go(-step, 0), d: () => go(step, 0), a: () => turn(-.15), e: () => turn(.15), r: () => lean(.08), f: () => lean(-.08) } : {}),
      }[e.key.length === 1 ? e.key.toLowerCase() : e.key]
      if (k) { e.preventDefault(); k() }
    })
    observer = new ResizeObserver(resize); observer.observe(cv.parentElement)
  }
  function showBubble(item, x, y) {
    const b = opts.bubble
    b.textContent = item.title || item.name || ''
    if (item.sub) { const s = document.createElement('small'); s.textContent = item.sub; b.append(s) }
    b.hidden = false
    const bw = b.offsetWidth
    b.style.left = Math.min(w - bw - 8, Math.max(8, x - bw / 2)) + 'px'; b.style.top = Math.max(8, y - b.offsetHeight - 18) + 'px'
  }
  function hideBubble() { if (opts.bubble) opts.bubble.hidden = true }

  const sortMarkers = list => list.slice().sort((a, b) => ((a.state === 'VisibleDiscovered' ? 10 : 0) + (PRIORITY[a.cat] || 0)) - ((b.state === 'VisibleDiscovered' ? 10 : 0) + (PRIORITY[b.cat] || 0)))

  return {
    GLYPHS,
    init(canvas, o) { cv = canvas; ctx = cv.getContext('2d'); opts = { ...opts, ...o }; ready = true; wire(); resize() },
    setBackground(r) { if (r !== background) { background = r; tiles.clear(); relief?.changed(true); request() } },
    setPlan(url) {
      plan = new Image()
      plan.onload = request
      plan.src = url
      request()
    },
    setFog(grid) { if (grid !== fogGrid || (grid && !fogCanvas)) buildFog(grid) },
    // The same grid, changed in place (the brush): its picture is made again.
    repaintFog() { buildFog(fogGrid) },
    setBrush(b) { brush = b; if (!b) pointer = null; if (cv) cv.classList.toggle('brushing', !!b); request() },
    setMode(m) {
      if (m.icons && m.icons !== iconSet) { iconSet = m.icons; request() }
      if (m.fog && m.fog !== fogStyle) { fogStyle = m.fog; buildFog(fogGrid) }
      if (typeof m.purityIcons === 'boolean' && m.purityIcons !== purityIcons) { purityIcons = m.purityIcons; request() }
    },
    setData(d) {
      ({ markers = [], points = [], players = [], rings = [], steps = [], zones = [], rails = [], radiation = [], heat = [], areas = [], outlines = [], erased = [] } = d)
      // What the players built stands in the 3D view with the models of the game.
      if (typeof MapRelief !== 'undefined' && MapRelief.setBuilt) MapRelief.setBuilt(d.built || [])
      markers = sortMarkers(markers)
      if (selected && !markers.includes(selected) && !players.includes(selected) && !points.includes(selected) && !monsters.includes(selected)) { selected = null; opts.pick(null) }
      relief?.marked(); request()
    },
    setPlayers(list) {
      players = list
      if (selected && selected.isPlayer) selected = list.find(p => p.name === selected.name) || null
      request()
    },
    setMonsters(list) {
      const id = selected && selected.monster && selected.id
      monsters = list
      if (id) selected = list.find(m => m.id === id) || null
      hovered = null; request()
    },
    select(m) { selected = m; request() },
    setRelief, relief: () => !!relief, north() { yaw = 0; pitch = null; request() },
    zoom(f) { zoomAt(w / 2, h / 2, f) }, fit, center, resize, request, frame: frameBox,
    scale: () => cam.s,
    // A map closed with its window: no more drawing nor watching of its size.
    destroy() { ready = false; if (relief) { relief.destroy(); relief = null } if (observer) observer.disconnect(); observer = null; cancelAnimationFrame(pending); cancelAnimationFrame(animation); pending = animation = 0; tiles.clear() },
  }
}
const GameMap = createGameMap()
GameMap.create = createGameMap
