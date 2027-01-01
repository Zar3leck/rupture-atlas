'use strict'
// Content of a personal storage changed in a save (storage.cjs): entries in the form the game writes them (build 27247824), only the
// chosen cells move, everything else stays byte for byte. Run: node tests/run.cjs storage
const assert = require('node:assert/strict'), zlib = require('node:zlib')
const {edit, valid, told, content} = require('../../supervisor/storage.cjs')

const H = n => String(n).repeat(32), base = (dir, id) => `/Game/Chimera/${dir}${id}.${id}_C'/Game/Chimera/${dir}${id}.Default__${id}_C'`
const held = (n, dir, id, count) => `,Item=(ItemId=(Handle=${H(n)}),ItemDataBase="${base(dir, id)}",Count=${count})`
const entries = [
  `(SlotID=(ID=2064)${held(1, 'Items/', 'I_TitaniumOre', 45)},ReplicationID=1,ReplicationKey=5)`,
  '(SlotID=(ID=2065),Column=1,ReplicationID=2,ReplicationKey=3)',
  `(SlotID=(ID=2066)${held(2, 'Weapons/AmmoTypes/', 'I_StandardAmmoItem', 107)},Row=1,ReplicationID=3,ReplicationKey=3)`,
  `(SlotID=(ID=2067)${held(3, 'Items/', 'I_AirlockBlueprint', 1)},Column=1,Row=1,ReplicationID=4,ReplicationKey=9)`]
const box = list => `/Script/Chimera.CrInventoryFragment(MainInventoryContainer=(Items=(${list.join(',')}),ArrayReplicationKey=12))`
const entity = (asset, fragments) => ({spawnData: {entityConfigDataPath: `/Game/Chimera/Buildings/${asset}.${asset}`}, tags: [], fragmentValues: fragments})
const doc = list => ({timestamp: '20261223020000', gameVersion: {major: 1}, itemData: {Mass: {entities: {
  '(ID=7)': entity('DA_PersonalStorage', ['/Script/Chimera.CrBuildingStateFragment()', box(list)]),
  '(ID=8)': entity('DA_Crafter', [box(entries)]), '(ID=9)': entity('DA_PersonalStorageBig', ['/Script/Chimera.CrBuildingStateFragment()']),
  '(ID=10)': entity('DA_PersonalStorageMassive', [box(['(SlotID=(ID=1),Extra=(Level=2),ReplicationID=1,ReplicationKey=1)', entries[1]])])}}}})
const text = list => JSON.stringify(doc(list)).replace('"timestamp"', '"big":18446744073709551615,"timestamp"')
const save = t => { const raw = Buffer.from(t), size = Buffer.alloc(4); size.writeUInt32LE(raw.length); return Buffer.concat([size, zlib.deflateSync(raw)]) }
const open = b => zlib.inflateSync(b.subarray(4)).toString()
const source = save(text(entries)), ask = (...cells) => edit(source, {storage: 7, cells})
const cell = (c, r, from, item, amount) => ({c, r, from, item, ...(item ? {amount} : {})})

assert.deepEqual(content(doc(entries).itemData.Mass.entities['(ID=7)']), {columns: 2, rows: 2, items: [{c: 0, r: 0, id: 'I_TitaniumOre', n: 45}, {c: 0, r: 1, id: 'I_StandardAmmoItem', n: 107}, {c: 1, r: 1, id: 'I_AirlockBlueprint', n: 1}]})
for (const n of [8, 9, 10]) assert.equal(content(doc(entries).itemData.Mass.entities[`(ID=${n})`]), null)

// An amount: one number of the whole save. The same amount: nothing.
let r = ask(cell(0, 0, 'I_TitaniumOre', 'I_TitaniumOre', 100))
assert.equal(r.changed, 1); assert.equal(open(r.data), text(entries).replace('Count=45', 'Count=100'))
assert.equal(ask(cell(0, 0, 'I_TitaniumOre', 'I_TitaniumOre', 45)).data, source)
// Placed in an empty cell, replaced and removed together, in the form of the game.
r = ask(cell(1, 0, null, 'I_StandardAmmoItem', 300), cell(0, 0, 'I_TitaniumOre', 'I_MeteorCore', 3), cell(1, 1, 'I_AirlockBlueprint', null))
assert.equal(r.changed, 3)
const after = JSON.parse(open(r.data)).itemData.Mass.entities['(ID=7)'], written = after.fragmentValues[1]
const handles = [...written.matchAll(/Handle=([0-9A-F]{32})/g)].map(m => m[1])
assert.equal(new Set(handles).size, 3); assert.equal(handles[2], H(2), 'an item left in place keeps its identifier')
assert.equal(open(r.data), text([entries[0].replace(held(1, 'Items/', 'I_TitaniumOre', 45), held(1, 'Items/', 'I_MeteorCore', 3).replace(H(1), handles[0])),
  entries[1].replace(',Column', held(1, 'Weapons/AmmoTypes/', 'I_StandardAmmoItem', 300).replace(H(1), handles[1]) + ',Column'), entries[2], '(SlotID=(ID=2067),Column=1,Row=1,ReplicationID=4,ReplicationKey=9)']))

for (const [storage, c, message] of [[7, cell(1, 0, 'I_TitaniumOre', null), /in the meantime/], [7, cell(0, 0, null, 'I_MeteorCore', 1), /in the meantime/], [7, cell(5, 0, null, 'I_MeteorCore', 1), /not in this storage/],
  [8, cell(1, 0, null, 'I_MeteorCore', 1), /in the meantime/], [99, cell(1, 0, null, 'I_MeteorCore', 1), /in the meantime/], [9, cell(1, 0, null, 'I_MeteorCore', 1), /unexpected structure/], [10, cell(0, 0, null, 'I_MeteorCore', 1), /not in this storage/]])
  assert.throws(() => edit(source, {storage, cells: [c]}), message)
const ok = cell(1, 0, null, 'I_MeteorCore', 1)
for (const bad of [null, {}, {storage: 7}, {storage: 7, cells: []}, {storage: '7', cells: [ok]}, {storage: 0, cells: [ok]}, {storage: 7, cells: [ok, ok]}, {storage: 7, cells: [{...ok, item: 'I_Unknown'}]}, {storage: 7, cells: [{...ok, amount: 1e6}]}]) {
  assert.equal(valid(bad), false, JSON.stringify(bad)); assert.throws(() => edit(source, bad), /Invalid storage request/) }
assert.equal(told(null, 1), ': 1 cell of one storage.')
console.log('PASS: content of a storage, stacks changed, items placed and removed, wrong requests refused')
