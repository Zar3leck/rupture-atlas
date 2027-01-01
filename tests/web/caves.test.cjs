'use strict';
const assert = require('node:assert/strict');
const { RADIUS, depletedPerCave, withVisitedCaves } = require('../../web/server/caves.cjs');

assert.equal(RADIUS, 3000);
const caves = [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 2000 }];
// Within 3,000 units in x and y; z is ignored; a point near two caves counts for the nearest one only.
assert.deepEqual(depletedPerCave(caves, [[100, -200, -800], [2999, 0, 5], [-2000, 2000, 0], [-50000, 0, 0]]), [3, 0, 0], 'three near (one at 2,828 units), the far one is ignored');
assert.deepEqual(depletedPerCave(caves, [[-2500, 2500, 0]]), [0, 0, 0], 'beyond 3,000 units (3,535)');
assert.deepEqual(depletedPerCave(caves, [[10000, 1500, 0]]), [0, 0, 1], 'nearest of two close caves');
assert.deepEqual(depletedPerCave(caves, [[3000, 0, 0]]), [1, 0, 0], 'exactly 3,000 units counts');
assert.deepEqual(depletedPerCave(caves, [[3001, 0, 0]]), [0, 0, 0], 'just above does not');
assert.deepEqual(depletedPerCave(caves, null), [0, 0, 0]);
assert.deepEqual(depletedPerCave([], [[0, 0, 0]]), []);
assert.deepEqual(depletedPerCave(caves, [[NaN, 0, 0], 'x', null, [0]]), [0, 0, 0], 'garbage is ignored');

const pois = [
  { type: 'Cave', state: 'Hidden', name: 'a', x: 0, y: 0 },
  { type: 'Obelisk', state: 'Visible', name: 'b', x: 100, y: 100 },
  { type: 'Cave', state: 'VisibleDiscovered', name: 'c', x: 50000, y: 50000 },
];
const out = withVisitedCaves(pois, [[10, 10, 0], [20, 20, 0], [100, 100, 0]]);
assert.equal(out[0].depleted, 3); assert.equal(out[2].depleted, 0); assert.equal('depleted' in out[1], false, 'only caves get the count');
assert.equal(pois[0].depleted, undefined, 'input not modified');
assert.deepEqual(withVisitedCaves([{ type: 'Obelisk', x: 1, y: 1 }], [[1, 1, 1]]), [{ type: 'Obelisk', x: 1, y: 1 }]);
assert.deepEqual(withVisitedCaves(null, []), []);
console.log('caves.test.cjs: all tests passed');
