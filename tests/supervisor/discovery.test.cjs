'use strict'
// Map discovery changed in a save (discovery.cjs): only the tiles of the chosen players move, every other byte stays.
const assert = require('node:assert/strict'), zlib = require('node:zlib'), {randomBytes} = require('node:crypto')
const {edit, valid, pack} = require('../../supervisor/discovery.cjs')
const {lz4, fogGrid, fogShare} = require('../../web/server/save.cjs')
const CELLS = 16384, HIDDEN = pack(new Uint8Array(CELLS)).toString('base64')

// The encoder: the hidden tile is the one the game writes; every kind of content comes back the same.
assert.equal(HIDDEN, 'HwABAP' + '/'.repeat(84) + '8nUAAAAAAA', 'the hidden tile of the game')
const noise = new Uint8Array(randomBytes(CELLS)), half = new Uint8Array(CELLS).fill(255, 5000, 9000), dots = new Uint8Array(CELLS)
for (let i = 0; i < CELLS; i += 37) dots[i] = 255
const edges = new Uint8Array(CELLS).fill(255, CELLS - 3)
for (const c of [noise, half, dots, edges, new Uint8Array(CELLS).fill(255)]) assert.deepEqual(lz4(pack(c), CELLS), c)

const tiles = (...on) => Array.from({length: 36}, (_, n) => on.includes(n) ? pack(new Uint8Array(CELLS).fill(255)).toString('base64') : HIDDEN)
// Written as text: numbers a program would round, accents, braces inside texts and the same key elsewhere must survive.
const player = (fog, extra = '') => `{"note":"} ] \\" encodedFogOfWar é","mapMenuState":{"list":[1,{"a":[]}],"encodedFogOfWar":${JSON.stringify(fog)},"after":true}${extra}}`
const text = `{"timestamp":"20261222170000","gameVersion":{"major":1},"itemData":{"big":18446744073709551615,"float":0.10000000149011612000,"encodedFogOfWar":["other"],`
  + `"GameStateData":{"allCharactersBaseSaveData":{"allPlayersSaveData":{"A":${player(tiles(3))},"B":${player(tiles(4, 5), ',"x":1')},"C":${player(tiles())},"D":{"mapMenuState":{"encodedFogOfWar":[]}}}}}}}`
const save = t => { const raw = Buffer.from(t), size = Buffer.alloc(4); size.writeUInt32LE(raw.length); return Buffer.concat([size, zlib.deflateSync(raw)]) }
const open = b => { const raw = zlib.inflateSync(b.subarray(4)); assert.equal(b.readUInt32LE(0), raw.length, 'declared size'); return raw.toString() }
const fog = (t, id) => JSON.parse(t).itemData.GameStateData.allCharactersBaseSaveData.allPlayersSaveData[id].mapMenuState.encodedFogOfWar
const share = (t, id) => Math.round(36 * fogShare(fogGrid({fog: fog(t, id)})))
const without = t => t.replace(/\["[A-Za-z0-9+/=]{20,}"[^\]]*\]/g, '[]')
const source = save(text)

let r = edit(source, {mode: 'share', players: ['B', 'A']}), t = open(r.data)
assert.equal(r.changed, 2)
assert.deepEqual(['A', 'B', 'C'].map(id => share(t, id)), [3, 3, 0], 'both hold the three tiles, the third player nothing')
assert.equal(without(t), without(text), 'every other byte is the same')
assert.equal(edit(r.data, {mode: 'share', players: ['A', 'B']}).changed, 0, 'done twice, nothing changes')
r = edit(source, {mode: 'reveal', players: ['C']}); t = open(r.data)
assert.deepEqual(['A', 'B', 'C'].map(id => share(t, id)), [1, 2, 36])
assert.equal(without(t), without(text))

for (const bad of [null, {}, {mode: 'hide', players: ['A']}, {mode: 'reveal', players: []}, {mode: 'share', players: ['A']}, {mode: 'share', players: ['A', 'A']},
  {mode: 'reveal', players: ['../x y']}, {mode: 'reveal', players: [1]}]) { assert.equal(valid(bad), false); assert.throws(() => edit(source, bad), /Invalid map discovery/) }
for (const id of ['Z', 'D', 'constructor', '__proto__']) assert.throws(() => edit(source, {mode: 'reveal', players: [id]}), /no map discovery/)
assert.throws(() => edit(source.subarray(0, 60), {mode: 'reveal', players: ['A']}), /save/)
console.log('PASS: map discovery revealed or shared, only the chosen players change, wrong requests refused')
