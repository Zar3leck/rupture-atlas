'use strict'
// Map discovery of a player, as the save keeps it: 36 tiles (6 × 6) of 128 × 128 cells, each an LZ4 block in base64, 0 hidden and 255
// discovered. Here: the grid of 768 × 768 cells read from the tiles and written back to them. Shared by the container and a browser.
const SaveFog = (() => {
  const SIDE = 768, TILE = 128, PER_ROW = 6, TILES = 36, CELLS = TILE * TILE
  // The grid covers the map of the game: 6 km × 6 km from this corner, in centimetres as in the save.
  const X0 = -480000, Y0 = -380000, CELL = 100000 / TILE

  const fromBase64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0))
  function toBase64(bytes) {
    let s = ''
    for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768))
    return btoa(s)
  }

  // LZ4 block decoder (no frame header), for one tile.
  function lz4(src, size) {
    const out = new Uint8Array(size)
    let i = 0, o = 0
    while (i < src.length) {
      const t = src[i++]
      let lit = t >> 4
      if (lit === 15) { let b; do { b = src[i++]; lit += b } while (b === 255) }
      if (o + lit > size || i + lit > src.length) throw Error('A fog tile is corrupt')
      out.set(src.subarray(i, i + lit), o); i += lit; o += lit
      if (i >= src.length) break
      const off = src[i] | src[i + 1] << 8; i += 2
      let n = t & 15
      if (n === 15) { let b; do { b = src[i++]; n += b } while (b === 255) }
      n += 4
      if (off === 0 || off > o || o + n > size) throw Error('A fog tile is corrupt')
      for (let k = 0; k < n; k++, o++) out[o] = out[o - off]
    }
    return out
  }
  // LZ4 block encoder. The format asks for the last 5 bytes as literals and no match starting in the last 12.
  function pack(src) {
    const out = [], seen = new Map(), end = src.length
    const length = n => { for (n -= 15; n >= 255; n -= 255) out.push(255); out.push(n) }
    const literals = (from, to, match) => {
      const n = to - from
      out.push(Math.min(n, 15) << 4 | Math.min(match, 15))
      if (n >= 15) length(n)
      for (let k = from; k < to; k++) out.push(src[k])
    }
    let i = 0, anchor = 0
    while (i <= end - 13) {
      const key = (src[i] | src[i + 1] << 8 | src[i + 2] << 16 | src[i + 3] << 24) | 0
      const from = seen.get(key)
      seen.set(key, i)
      if (from === undefined || i - from > 65535) { i++; continue }
      let n = 4
      while (i + n < end - 5 && src[i + n] === src[from + n]) n++
      literals(anchor, i, n - 4)
      out.push((i - from) & 255, (i - from) >> 8)
      if (n - 4 >= 15) length(n - 4)
      i += n; anchor = i
    }
    literals(anchor, end, 0)
    return Uint8Array.from(out)
  }

  /** One tile of the save -> its 16,384 cells. */
  const open = tile => lz4(fromBase64(tile), CELLS)
  /** 16,384 cells -> one tile as the save writes it. */
  const close = cells => toBase64(pack(cells))
  const isTiles = list => Array.isArray(list) && list.length === TILES && list.every(t => typeof t === 'string')

  /** The 36 tiles of a player -> one grid of 768 × 768 cells, row by row. Fewer tiles: the rest stays hidden. */
  function grid(tiles) {
    const g = new Uint8Array(SIDE * SIDE)
    ;(tiles || []).slice(0, TILES).forEach((t, i) => {
      const c = open(t), r0 = Math.floor(i / PER_ROW) * TILE, c0 = (i % PER_ROW) * TILE
      for (let y = 0; y < TILE; y++) g.set(c.subarray(y * TILE, y * TILE + TILE), (r0 + y) * SIDE + c0)
    })
    return g
  }
  /** The cells of tile n of a grid. */
  function cellsOf(g, n) {
    const out = new Uint8Array(CELLS), r0 = Math.floor(n / PER_ROW) * TILE, c0 = (n % PER_ROW) * TILE
    for (let y = 0; y < TILE; y++) out.set(g.subarray((r0 + y) * SIDE + c0, (r0 + y) * SIDE + c0 + TILE), y * TILE)
    return out
  }
  /** Share of discovered cells, 0 to 1. */
  function share(g) {
    let n = 0
    for (let i = 0; i < g.length; i++) if (g[i] > 0) n++
    return g.length ? n / g.length : 0
  }
  /** Cell of the grid under a point of the map (centimetres), or -1 outside it. */
  function cellAt(x, y) {
    const cx = Math.floor((x - X0) / CELL), cy = Math.floor((y - Y0) / CELL)
    return cx >= 0 && cy >= 0 && cx < SIDE && cy < SIDE ? cy * SIDE + cx : -1
  }
  const seen = (g, x, y) => { const k = cellAt(x, y); return Boolean(g) && k >= 0 && g[k] > 0 }

  return { SIDE, TILE, TILES, CELLS, X0, Y0, CELL, lz4, pack, open, close, isTiles, grid, cellsOf, share, cellAt, seen, fromBase64, toBase64 }
})()
if (typeof module !== 'undefined' && module.exports) module.exports = SaveFog
