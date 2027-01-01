'use strict'
// Data points and corporation levels changed in a save (progress.cjs): only these numbers move, every other byte stays.
const assert = require('node:assert/strict'), zlib = require('node:zlib')
const {edit, valid, told} = require('../../supervisor/progress.cjs')
const {locate} = require('../../supervisor/saveedit.cjs')

// Written as text: numbers a program would round, accents, the same keys elsewhere and nested levels must survive.
const corp = (name, level, more = '') => `{"note":"] \"level\":1 é","name":"${name}","bHidden":false,"upgradedBuildingsClaimed":[{"level":0,"x":[{"level":3}]}],"reputation":60635,"level":${level},"levelRewardsClaimed":[1,2,3]${more}}`.replace('] "level":1', String.raw`] \"level\":1`)
const text = (open = true) => `{"timestamp":"20261223010000","gameVersion":{"major":1},"dataPoints":7,"itemData":{"big":18446744073709551615,"dataPoints":8,"float":0.10000000149011612000,"CrCorporationsOwner":{"corporations":[`
  + `${corp('StartingCorporation', 5)},${corp('FutureCorporation', 6)}, ${corp('SelenianCorporation', 7, ',"researchPointsTier1":0')}],"dataPoints":0,"bStartingCorporationMaxedOut":${open},"unlockedFeaturesFlags":111}}}`
const save = t => { const raw = Buffer.from(t), size = Buffer.alloc(4); size.writeUInt32LE(raw.length); return Buffer.concat([size, zlib.deflateSync(raw)]) }
const open = b => { const raw = zlib.inflateSync(b.subarray(4)); assert.equal(b.readUInt32LE(0), raw.length, 'declared size'); return raw.toString() }
const source = save(text())

let r = edit(source, {dataPoints: 60614, corporations: [{name: 'SelenianCorporation', level: 12}, {name: 'FutureCorporation', level: 6}]})
assert.equal(r.changed, 2, 'a level already reached is not a change')
assert.equal(open(r.data), text().replace('"dataPoints":0,"bStarting', '"dataPoints":60614,"bStarting').replace('"level":7,', '"level":12,'), 'every other byte is the same')
assert.equal(edit(r.data, {dataPoints: 60614, corporations: [{name: 'SelenianCorporation', level: 12}]}).changed, 0, 'done twice, nothing changes')
assert.equal(JSON.parse(open(edit(r.data, {dataPoints: 0}).data)).itemData.CrCorporationsOwner.dataPoints, 0, 'the points can go down')

const one = (name, level) => ({corporations: [{name, level}]})
for (const bad of [null, {}, {corporations: []}, {dataPoints: -1}, {dataPoints: 1.5}, {dataPoints: '5'}, {dataPoints: null}, {dataPoints: 1e9}, {dataPoints: 1, corporations: null}, {corporations: [null]},
  one('FutureCorporation', 0), one('FutureCorporation', 15), one('FutureCorporation', '7'), one('StartingCorporation', 5), one('constructor', 1), one('Other', 1),
  {corporations: [{name: 'FutureCorporation', level: 7}, {name: 'FutureCorporation', level: 8}]}]) { assert.equal(valid(bad), false, JSON.stringify(bad)); assert.throws(() => edit(source, bad), /Invalid world progress/) }
assert.throws(() => edit(source, one('FutureCorporation', 5)), /cannot go down/)
assert.throws(() => edit(source, one('MoonCorporation', 5)), /not in this save/)
assert.throws(() => edit(save(text(false)), one('FutureCorporation', 7)), /not open yet/)
assert.equal(edit(save(text(false)), {dataPoints: 5}).changed, 1, 'the points alone in a young world')
assert.throws(() => edit(save('{"timestamp":"1","gameVersion":{"major":1},"itemData":{"a":1}}'), {dataPoints: 5}), /no corporation progress/)
assert.equal(told({dataPoints: 5, corporations: [{name: 'MoonCorporation', level: 7}]}), ': 5 data points, Moon level 7.')

const list = '{"a":[ [1,2] , {"b":"]"},3 ]}', part = keys => { const {from, to} = locate(list, keys); return list.slice(from, to).trim() }
assert.deepEqual([part(['a', 0, 1]), part(['a', 1, 'b']), part(['a', 2])], ['2', '"]"', '3'])
for (const keys of [['a', 3], ['a', 'b'], [0], ['z']]) assert.throws(() => locate(list, keys), /unexpected structure/)
console.log('PASS: data points and corporation levels, only the chosen numbers change, wrong requests refused')
