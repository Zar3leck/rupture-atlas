'use strict'
// Ground height of ChimeraMain (terrain.cjs and web/assets/terrain): the real grid against positions measured in the game on
// 17 December 2026 (build 27247824). Run: node tests/run.cjs terrain

const assert = require('node:assert/strict')
const path = require('node:path')
const {loadTerrain, createTerrain} = require('../../web/server/terrain.cjs')

const t = loadTerrain(path.join(__dirname, '..', '..', 'web', 'assets', 'terrain'))
assert.ok(t, 'the ground grid is shipped with the interface')
const near = (v, want, tol, what) => assert.ok(v !== null && Math.abs(v - want) <= tol, `${what}: ${v} instead of ${want} ± ${tol}`)
// Base core on a platform: core at 5 280, the ground under it 74 cm lower.
near(t.altitude(-207300, -40500), 5206, 30, 'ground under the base core')
// The player standing in front of the airlock of the reactor (z 10 486, centre of the body about 2.3 m above the ground).
near(t.altitude(-181375, -138874), 10253, 30, 'ground in front of the airlock')
assert.equal(t.zone(-207300, -40500), 'ground')
assert.equal(t.zone(21961, 436176), 'reactor', 'the interior of the reactor is a separate place')
// Beyond the map, the 8 m grid of the whole landscape: the flat ground under the interior of the reactor (Zar3leck stood there at
// z 198 on 17 December 2026), and the far constructions; beyond the landscape, nothing.
near(t.altitude(124582, 494614), 100, 40, 'ground beyond the map')
assert.equal(t.zone(124582, 494614), 'ground')
assert.equal(t.altitude(800000, 0), null)
assert.equal(t.zone(9e6, 0), 'outside')
assert.equal(t.zone(NaN, 0), 'outside')
// The safe height is the highest ground around, never below the point itself.
assert.ok(t.safeAltitude(-207300, -40500, 200) >= t.altitude(-207300, -40500))

// A tiny synthetic grid: bilinear values, no data, holes, the sea.
const meta = {ground: {x0: 0, y0: 0, step: 100, width: 3, height: 3}, holes: {x0: 0, y0: 0, step: 100, segments: [[0, 0, 0]]}, reactorInteriorY: 400000, voidZ: -5000}
const v = z => Math.round((z - 100) / 3.125) + 32768
const grid = new Uint16Array([v(100), v(200), v(300), v(100), v(200), v(300), 0, v(-9000), v(-9000)])
const s = createTerrain(meta, Buffer.from(grid.buffer))
near(s.altitude(50, 0), 150, 0.01, 'bilinear between two points')
assert.equal(s.altitude(50, 150), null, 'no data around a missing point')
assert.equal(s.zone(50, 50), 'hole')
assert.equal(s.zone(180, 199), 'void')
assert.throws(() => createTerrain(meta, Buffer.alloc(4)), /Unexpected size/)
console.log('terrain: ok')
