'use strict'
// Inventory of a player changed in a save (inventory.cjs): only the chosen cells move, the store and the owned list follow them.
const assert = require('node:assert/strict'), zlib = require('node:zlib')
const {edit, valid, told} = require('../../supervisor/inventory.cjs')
const {stacks, offered} = require('../../web/assets/data/item-stacks.json')

const NONE = '0'.repeat(32), H = n => String(n).repeat(32)
const item = (n, id, amount, more = '') => `{"handle":{"handle":"${H(n)}"},"ownerId":{"handle":"${H(n)}"},"amount":${amount},"componentHandles":[${more}],"componentsToAdd":[],"itemStats":[],"statsToGive":[],"randomItemStats":{"pool":[]},"randomAttributes":{"pool":[]},"generatedGrantedEffects":[],"generatedGrantedPassiveAbilities":[],"itemData":"/Game/Chimera/Items/${id}.${id}_C"}`
const slot = (k, h) => `{"itemId":{"handle":"${h}"},"slotId":{"iD":${400 + k}},"column":${k % 2},"row":${k >> 1},"ownerSlot":{"iD":-1}}`
const player = `{"big":18446744073709551615,"float":0.10000000149011612000,"note":"é ] }","itemsStoreState":{"itemsArray":[${item(1, 'I_TitaniumOre', 45)},${item(2, 'I_MeteorCore', 3)},${item(3, 'I_Other', 1)},${item(4, 'I_WolframOre', 5, '1')}],"itemsComponents":[]},`
  + `"inventoryState":{"gridColumns":2,"gridRows":3,"slots":[${[1, 2, 3, 4].map((n, k) => slot(k, H(n))).join()},${slot(4, NONE)},${slot(5, NONE)}],"ownedItems":[${[1, 2, 3, 4].map(n => `{"itemId":{"handle":"${H(n)}"}}`).join()}],"slottedItems":[]}}`
const text = `{"timestamp":"20261223010000","gameVersion":{"major":1},"itemData":{"big":18446744073709551615,"GameStateData":{"allCharactersBaseSaveData":{"allPlayersSaveData":{"A":${player},"B":${player},"C":{}}}}}}`
const save = t => { const raw = Buffer.from(t), size = Buffer.alloc(4); size.writeUInt32LE(raw.length); return Buffer.concat([size, zlib.deflateSync(raw)]) }
const open = b => { const raw = zlib.inflateSync(b.subarray(4)); assert.equal(b.readUInt32LE(0), raw.length, 'declared size'); return raw.toString() }
const source = save(text), cell = (c, r, from, wanted, amount) => ({c, r, from, item: wanted, ...(wanted ? {amount} : {})})
const ask = (...cells) => edit(source, {player: 'A', cells})
const seen = (t, id) => {
  const p = JSON.parse(t).itemData.GameStateData.allCharactersBaseSaveData.allPlayersSaveData[id], by = new Map(p.itemsStoreState.itemsArray.map(i => [i.handle.handle, i]))
  const held = p.inventoryState.slots.map(s => s.itemId.handle).filter(h => h !== NONE)
  assert.deepEqual([...by.keys()].sort(), [...held].sort(), 'every item of the store is in one cell'); assert.deepEqual(p.inventoryState.ownedItems.map(o => o.itemId.handle).sort(), [...held].sort(), 'and owned')
  return p.inventoryState.slots.map(s => { const i = by.get(s.itemId.handle); return i ? i.itemData.split('.')[1].replace('_C', '') + ' ' + i.amount : '-' })
}

// A stack changed: one number of the whole save.
let r = ask(cell(0, 0, 'I_TitaniumOre', 'I_TitaniumOre', 100))
assert.equal(r.changed, 1); assert.equal(open(r.data), text.replace('"amount":45', '"amount":100'))
assert.equal(ask(cell(0, 0, 'I_TitaniumOre', 'I_TitaniumOre', 45)).changed, 0)
// Placed, replaced and removed together; the other player and the cells left out stay as written.
r = ask(cell(0, 2, null, 'I_StandardAmmoItem', 300), cell(1, 0, 'I_MeteorCore', 'I_FallDamageGem', 1), cell(0, 1, 'I_Other', null))
const t = open(r.data)
assert.equal(r.changed, 3)
assert.deepEqual(seen(t, 'A'), ['I_TitaniumOre 45', 'I_FallDamageGem 1', '-', 'I_WolframOre 5', 'I_StandardAmmoItem 300', '-'])
assert.deepEqual(seen(t, 'B'), seen(text, 'B')); assert.ok(t.includes('"B":' + player), 'the other player is untouched')
assert.ok(t.includes('"/Game/Chimera/Weapons/AmmoTypes/I_StandardAmmoItem.I_StandardAmmoItem_C"') && t.includes('"/Game/Chimera/PlayerProgression/Gems/I_FallDamageGem.I_FallDamageGem_C"'))
const [first, added] = [0, -1].map(n => JSON.parse(t).itemData.GameStateData.allCharactersBaseSaveData.allPlayersSaveData.A.itemsStoreState.itemsArray.at(n))
assert.deepEqual(Object.keys(added), Object.keys(first), 'a new item has the fields of the game, in the same order'); assert.match(added.handle.handle, /^[0-9A-F]{32}$/); assert.deepEqual(added.ownerId, added.handle)

for (const [cells, message] of [[[cell(1, 0, 'I_TitaniumOre', null)], /in the meantime/], [[cell(0, 0, null, 'I_MeteorCore', 1)], /in the meantime/], [[cell(0, 2, 'I_MeteorCore', null)], /in the meantime/],
  [[cell(3, 0, null, 'I_MeteorCore', 1)], /not in this inventory/], [[cell(1, 1, 'I_WolframOre', null)], /own modules/]]) assert.throws(() => ask(...cells), message)
assert.equal(ask(cell(1, 1, 'I_WolframOre', 'I_WolframOre', 6)).changed, 1, 'its amount can change')
for (const id of ['Z', 'C', '__proto__', 'constructor']) assert.throws(() => edit(source, {player: id, cells: [cell(0, 2, null, 'I_MeteorCore', 1)]}), /no inventory/)
const ok = cell(0, 2, null, 'I_MeteorCore', 1)
for (const bad of [null, {}, {player: 'A', cells: []}, {player: 1, cells: [ok]}, {player: 'A', cells: [ok, ok]}, ...[{...ok, amount: 0}, {...ok, amount: 1001}, {...ok, amount: '5'}, {...ok, amount: undefined}, {...ok, c: -1}, {...ok, r: 1.5},
  {...ok, item: 'I_Unknown'}, {...ok, item: 'constructor'}, {...ok, item: 'I_AirlockBlueprint'}, {...ok, from: undefined}, {...ok, from: '../x'}, cell(0, 2, null, null)].map(c => ({player: 'A', cells: [c]}))]) {
  assert.equal(valid(bad), false, JSON.stringify(bad)); assert.throws(() => edit(source, bad), /Invalid inventory request/) }
assert.equal(valid({player: 'A', cells: [cell(0, 0, 'I_AirlockBlueprint', 'I_AirlockBlueprint', 2)]}), true, 'an item not offered can still change amount where it is')

// Offered items: known size of stack, folder of the game, never a blueprint, a key or a supporter item.
for (const [id, folder] of Object.entries(offered)) { assert.ok(stacks[id] >= 1 && /^(Items|PlayerProgression\/Gems|Weapons\/AmmoTypes)\/$/.test(folder), id); assert.doesNotMatch(id, /Blueprint|Key|Supporter|DataItem/) }
assert.equal(told(null, 2), ': 2 cells of one player.')
console.log('PASS: inventory of a player, stacks changed, items placed and removed, wrong requests refused')
