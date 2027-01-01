'use strict'
// Map in relief (web/public/js/map3d.js): the real ground, and the camera both ways. A point of the screen gives a point of the ground
// that comes back to the same place, at every zoom and turn, and the map seen from far away is the flat map. Run: node tests/run.cjs map3d
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path')
const relief = require('../../web/public/js/map3d.js')
const {loadTerrain} = require('../../web/server/terrain.cjs')

const dir = path.join(__dirname, '..', '..', 'web', 'assets', 'terrain')
const file = fs.readFileSync(path.join(dir, 'relief-8m.bin'))
assert.equal(file.length, 751 * 751 * 2)
relief.setGround(new Uint16Array(file.buffer.slice(file.byteOffset, file.byteOffset + file.length)))

// Fine squares (128 m, a point every 2 m): no longer shipped (the rocks of the game replaced them), still read
// when a file is given. A made-up square: its ground is read between its points, what hangs over it is above the ground, and a
// file of the wrong length is refused.
{
  const S = 65, words = S * S + 3, bin = new ArrayBuffer(words * 2 + 1060), all = new Uint16Array(bin, 0, words)
  all.fill(32768 + 320); all[S * S] = 5 * S + 5; all[S * S + 1] = 32768 + 3200; all[S * S + 2] = 32768 + 1600
  const made = {version: 3, step: 200, cells: 16, side: 65, tiles: [[10, 10, 1]]}, x = -480000 + 10 * 12800, y = -380000 + 10 * 12800
  relief.setFine(made, bin)
  assert.ok(Math.abs(relief.ground(x + 1000, y + 1000) - 1100) < 1, 'ground of a fine square')
  assert.ok(Math.abs(relief.cover(x + 1000, y + 1000) - 10100) < 1 && relief.cover(x + 5000, y + 5000) === relief.ground(x + 5000, y + 5000), 'what hangs over the ground')
  relief.setFine(made, bin.slice(0, bin.byteLength - 2))
  assert.ok(Math.abs(relief.ground(x + 1000, y + 1000) - 1100) > 1, 'a file of the wrong length is refused')
  relief.setFine(null)
}
const fineAt = () => false

// Structures (the shapes of the game at their poses): the file is as long as its list says, each pose stands on the map with axes
// that are not flat, and a file that does not fit is refused.
const builtMeta = JSON.parse(fs.readFileSync(path.join(dir, 'structures.json'), 'utf8')), builtFile = fs.readFileSync(path.join(dir, 'structures.bin'))
const builtBytes = builtFile.buffer.slice(builtFile.byteOffset, builtFile.byteOffset + builtFile.length)
relief.setStructures(builtMeta, builtBytes)
const built = relief.structures()
assert.ok(built && built.models.length === builtMeta.models.length && built.models.length > 100, 'structures read')
let posed = 0
for (const m of built.models) {
  assert.equal(m.points.length, m.vertices * 3); assert.equal(m.triangles.length, m.indices); assert.equal(m.placed.length, m.poses * 12)
  assert.ok(m.triangles.every(v => v < m.vertices), `triangles of ${m.name}`)
  assert.equal(m.chunks.reduce((n, k) => n + k.count, 0), m.poses)
  for (let k = 0; k < m.poses; k++) {
    const q = m.placed.subarray(k * 12, k * 12 + 12)
    assert.ok(Math.abs(q[9]) < 900000 && Math.abs(q[10]) < 900000 && q[11] > -60000 && q[11] < 120000, `${m.name} stands in the level`)
    for (const a of [0, 3, 6]) assert.ok(Math.hypot(q[a], q[a + 1], q[a + 2]) > .01, `${m.name} has three axes`)
    posed++
  }
}
assert.ok(posed > 3000, `poses ${posed}`)
relief.setStructures(builtMeta, builtBytes.slice(0, builtBytes.byteLength - 4))
assert.equal(relief.structures(), null, 'a file of the wrong length is refused')
relief.setStructures(builtMeta, builtBytes)

// Rocks (the shapes of the game: cliffs, boulders, ore): the shapes and the large rocks fit their list, every square of the list
// is a file that fits too, and a file of the wrong length is refused.
const rockMeta = JSON.parse(fs.readFileSync(path.join(dir, 'rocks.json'), 'utf8')), bytes = f => { const b = fs.readFileSync(path.join(dir, f)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }
relief.setRocks(rockMeta, bytes('rocks.bin'), bytes('rocks-far.bin'))
const rocks = relief.rocks()
const rockShapes = rocks.models
assert.ok(rocks && rocks.models.length > 40 && rocks.groups.reduce((n, g) => n + g.count, 0) * 24 === rocks.far.length, 'rocks read')
for (const m of rocks.models) assert.ok(m.triangles.every(v => v < m.vertices) && m.points.length === m.vertices * 3, `shape of ${m.name}`)
let squares = 0, placed = 0
for (const key of rockMeta.chunks) {
  const read = relief.readRocks(bytes(`rocks/${key % 64}_${Math.floor(key / 64)}.bin`))
  assert.ok(read && read.groups.every(g => rocks.models[g.model] && (g.rank === 1 || g.rank === 2)), `square ${key}`)
  squares++; placed += read.groups.reduce((n, g) => n + g.count, 0)
}
assert.ok(squares > 50 && placed > 500000, `squares ${squares}, rocks ${placed}`)
assert.equal(relief.readRocks(bytes('rocks/' + (rockMeta.chunks[0] % 64) + '_' + Math.floor(rockMeta.chunks[0] / 64) + '.bin').slice(4)), null, 'a square of the wrong length is refused')
relief.setRocks(rockMeta, bytes('rocks.bin'), bytes('rocks-far.bin').slice(24))
assert.equal(relief.rocks(), null, 'rocks of the wrong length are refused')
// The bare ground the rocks stand on: the size of the grid.
assert.equal(fs.readFileSync(path.join(dir, 'ground-bare-8m.bin')).length, 751 * 751 * 2)

// Kit of the buildings (the models of each building sheet of the game): what the players built is posed with them, at its place and
// turn; an unknown sheet or a place that is not a number is left out, a file of the wrong length is refused.
const kitMeta = JSON.parse(fs.readFileSync(path.join(dir, 'kit.json'), 'utf8'))
relief.setKit(kitMeta, bytes('kit.bin'))
const kit = relief.kit()
assert.ok(kit && kit.models.length > 200 && kit.sheets.DA_BaseCore && kit.sheets.DA_BaseCore.length >= 1, 'kit read')
for (const m of kit.models) assert.ok(m.triangles.every(v => v < m.vertices) && m.points.length === m.vertices * 3 && m.skin.length === m.vertices * 2, `shape of ${m.name}`)
relief.setBuilt([['DA_BaseCore', 1000, 2000, 300, 0, 0, 0, 1], ['DA_BaseCore', -5000, 0, 0, 0, 0, Math.SQRT1_2, Math.SQRT1_2], ['DA_NotInTheGame', 1, 2, 3, 0, 0, 0, 1], ['DA_BaseCore', NaN, 0, 0, 0, 0, 0, 1]])
const posedKit = relief.kitPoses()
assert.equal(posedKit.size, new Set(kit.sheets.DA_BaseCore.map(p => p[0])).size)
// The base tower is whole (1 January 2027: its body was a handful of triangles, only the dome showed, in the air): from its foot to the
// dome, all the way up.
{
  const tower = kit.models[kit.sheets.DA_BaseCore[0][0]], half = (tower.box[5] - tower.box[2]) / 2, levels = new Set()
  for (let i = 2; i < tower.points.length; i += 3) levels.add(Math.floor(((tower.points[i] / 32767 + 1) * half + tower.box[2]) / 200))
  assert.ok(tower.box[5] - tower.box[2] > 2500 && [0, 2, 4, 6, 8, 10, 12].every(k => levels.has(k)), 'the base tower stands from the ground to its dome')
}
// The parts of a building stand at their places in it: the head of a folded geoscanner at the top of its mast.
assert.ok(kit.sheets.DA_Antena.some(p => p[12] > 490 && kit.models[p[0]].name === 'SM_Antena_mast_top'))
// Each model has four lists of triangles, each lighter than the one before or the same, all with points of the model.
for (const m of [...kit.models, ...rockShapes]) {
  const { index, parts } = relief.levels(m)
  assert.ok(parts.length === 4 && parts[0][1] === m.indices && parts.every(([, n], i) => n >= 3 && (!i || n <= parts[i - 1][1])), `levels of ${m.name}`)
  for (const [at, n] of parts) assert.ok(at % 2 === 0 && n % 3 === 0 && at / 2 + n <= index.length)
  assert.ok(index.every(v => v < m.vertices))
}
const foot = kit.sheets.DA_BaseCore.find(p => p.slice(1).every((v, i) => v === [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0][i]))
assert.ok(foot, 'the main part of the base tower stands at its origin')
for (const v of [posedKit.get(foot[0])]) {
  assert.equal(v.length, 26)
  assert.deepEqual([...v.subarray(0, 12)].map(x => Math.round(x * 1000) / 1000), [1, 0, 0, 0, 1, 0, 0, 0, 1, 1000, 2000, 300], 'no turn: the axes of the model are the ones of the world')
  assert.deepEqual([...v.subarray(13, 19)].map(x => Math.round(x * 1000) / 1000), [0, 1, 0, -1, 0, 0], 'a quarter turn about the vertical')
  assert.equal(v[12], 1, 'nothing glows')
}
// A crowd: no pose lost, each in the ball of its square, the largest first; the camera picks what it shows, whole when it is close.
{
  const list = posedKit.get(foot[0]), bytesOf = new Uint8Array(list.buffer), c0 = relief.crowd([{ model: foot[0], first: 0, count: 2 }], bytesOf, 52, 36, (_, o) => (o ? 900 : 300))
  const place = new Float32Array(c0.poses.buffer)
  assert.equal(c0.cells.length, 2); assert.equal(c0.cells.reduce((n, c) => n + c.runs.reduce((k, q) => k + q.count, 0), 0), 2)
  for (const c of c0.cells) for (const q of c.runs) for (let i = q.first; i < q.first + q.count; i++) assert.ok(Math.hypot(place[i * 13 + 9] - c.x, place[i * 13 + 10] - c.y, place[i * 13 + 11] - c.z) <= c.r)
  const rows = new Float32Array(3 * 13); for (let i = 0; i < 3; i++) rows.set([i * 10, 50, 0], i * 13 + 9)
  const three = relief.crowd([{ model: 2, first: 0, count: 3 }], new Uint8Array(rows.buffer), 52, 36, (_, o) => [100, 1000, 10][o / 52])
  assert.deepEqual([...three.cells[0].runs[0].sizes], [1000, 100, 10]); assert.equal(new Float32Array(three.poses.buffer)[9], 10, 'the largest first')
  const near = { f: 1, sees: () => 1 }, got = relief.pick(near, three, [500, 50, 30, 20], new Map())
  assert.deepEqual([...got].map(([k, v]) => [k, v.reduce((n, p) => n + p.length / 52, 0)]), [[8, 1], [9, 1]], 'one whole, one lighter, the smallest left out')
  assert.equal(relief.pick({ f: 1, sees: () => 0 }, three, [500, 50, 30, 20], new Map()).size, 0); assert.equal(relief.pick(near, three, [1, 1, 1, 1], new Map(), () => false).size, 0)
}
// What the screen shows: the point looked at, not what is behind the camera nor far beside the view.
{
  const c = relief.camera({ x: 0, y: 0, s: .05, w: 1000, h: 800, zoom: 5, yaw: .4 })
  assert.ok(c.sees(0, 0, c.z0, 100) > 0); assert.equal(c.sees(c.eye[0] * 9, c.eye[1] * 9, c.eye[2], 100), 0); assert.equal(c.sees(200000 * Math.cos(.4), 200000 * Math.sin(.4), c.z0, 100), 0)
  assert.ok(c.sees(200000 * Math.cos(.4), 200000 * Math.sin(.4), c.z0, 200000) > 0, 'a ball wide enough to reach the view')
}
relief.setKit(kitMeta, bytes('kit.bin').slice(4)); assert.equal(relief.kit(), null, 'a kit of the wrong length is refused')
relief.setKit(kitMeta, bytes('kit.bin')); relief.setBuilt([])

// The relief is the real surface measured in the game (rocks and pillars included) where it was measured, and the bare ground of
// the teleportation elsewhere; a player teleported onto a measured point is put on that surface, never under it.
const terrain = loadTerrain(dir)
const measured = fs.readFileSync(path.join(dir, 'surface-8m.bin'))
assert.equal(measured.length, 751 * 751 * 2)
let onSurface = 0, onGround = 0, raised = 0
for (let j = 40; j < 700; j += 37) for (let i = 40; i < 700; i += 41) {
  const x = -480000 + i * 800, y = -380000 + j * 800, z = terrain.altitude(x, y), v = measured.readUInt16LE((j * 751 + i) * 2)
  if (v) {
    const top = 100 + (v - 32768) * 3.125
    // In a fine square the ground is what one walks on, measured on the visible shape: lower than the surface of the landing under
    // something that hangs, higher where the shape stands above its simplified collision (a spire of rock: 32 m).
    if (fineAt(x, y)) assert.ok(relief.ground(x, y) > -20000 && relief.ground(x, y) < 60000, `ground at ${x}, ${y}`)
    else assert.ok(Math.abs(relief.ground(x, y) - top) < 1, `surface at ${x}, ${y}`)
    onSurface++
    if (z !== null) { assert.ok(terrain.safeAltitude(x, y, 200) >= top - 1, `landing on the surface at ${x}, ${y}`); if (top > z + 1000) raised++ }
  } else if (z !== null) { assert.ok(Math.abs(relief.ground(x, y) - z) < 1, `ground at ${x}, ${y}`); onGround++ }
}
assert.ok(onSurface > 100 && onGround > 20 && raised > 3, `measured ${onSurface}, bare ground ${onGround}, rocks ${raised}`)

// Numbers drawn once: the same points at every run.
let seed = 7
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
let checked = 0, lowest = Infinity
for (let k = 0; k < 3000; k++) {
  const zoom = k % 6, c = relief.camera({x: -300000 + random() * 200000, y: -200000 + random() * 200000, s: .0016 * 2 ** zoom, w: 1200, h: 900, zoom, yaw: k % 7})
  lowest = Math.min(lowest, c.eye[2] - relief.ground(c.eye[0], c.eye[1]))
  const px = random() * 1200, py = random() * 900, p = c.pick(px, py)
  if (p[0] < -480000 || p[0] > 120000 || p[1] < -380000 || p[1] > 220000) continue
  const q = c.project(p[0], p[1])
  if (q[2] < c.dist * .041) continue  // a rock face against the lens (about 1 in 20,000)
  assert.ok(Math.hypot(q[0] - px, q[1] - py) < 2, `zoom ${zoom}: ${px}, ${py} comes back at ${q[0]}, ${q[1]}`)
  checked++
}
assert.ok(checked > 2500)
assert.ok(lowest > 1000, 'the camera never enters the ground')

// From far away: no tilt, same place and same scale as the flat map.
const flat = relief.camera({x: -1e5, y: -5e4, s: .0016, w: 1200, h: 900, zoom: 0})
for (const [x, y] of [[-1e5, -5e4], [-3e5, 1e5], [5e4, -2e5]]) {
  const [sx, sy] = flat.project(x, y, flat.z0)
  assert.ok(Math.hypot(sx - (600 + (x + 1e5) * .0016), sy - (450 + (y + 5e4) * .0016)) < 1e-6)
}
assert.ok(relief.camera({x: -1e5, y: -5e4, s: .0128, w: 1200, h: 900, zoom: 3}).tilt > .7)
// After a fire wave: nothing is left at its start; the ground comes back before the moss, the plants last; all is back in the calm.
const at = (grow, name) => relief.grown(name === 'ground' || name === 'moss' ? name : relief.curveOf(name), { grow })
assert.deepEqual([0, .3, 1].map(g => at(g, 'ground')), [0, 0, 1])
assert.ok(at(.6, 'ground') > 0 && at(.6, 'moss') < at(.6, 'ground') && at(.6, 'SM_CrookedTree_Branches') === 0)
assert.ok(at(.05, 'SM_SikkimRhubarb_Small_A') > 0, 'the rhubarb is the first back'); assert.equal(at(0, 'SM_Infection_Blob_Small'), 1, 'not a plant')
for (const n of ['ground', 'moss', 'SM_CrookedTree_Branches_Gold', 'SM_CrookedTree_Single_A', 'SM_Sulheart', 'SM_CaveVines']) assert.equal(at(1, n), 1, n)
console.log('map3d: ok')
