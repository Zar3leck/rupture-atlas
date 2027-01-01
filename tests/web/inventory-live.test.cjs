'use strict'
// Items added to or taken from a connected player in the running game (inventory-live.cjs), with a game that behaves as the real one did:
// AddItem is all or nothing and says nothing, an item nobody carries must be loaded first. Run: node tests/run.cjs inventory-live
const assert = require('node:assert/strict')
const {createInventoryLive, InventoryLiveError, amountsOf, defaultObject, isPlain} = require('../../web/server/inventory-live.cjs')

const PAWN = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain:PersistentLevel.BP_PlayerCharacter_C_2147473967'
const cls = id => `/Game/Chimera/Items/${id}.${id}_C`
const AMMO = '/Game/Chimera/Weapons/AmmoTypes/I_PistolAmmoItem.I_PistolAmmoItem_C'
assert.equal(defaultObject(cls('I_Stone')), '/Game/Chimera/Items/I_Stone.Default__I_Stone_C')
for (const ok of [cls('I_Stone'), AMMO, cls('I_Anti-RadiationCovers')]) assert.ok(isPlain(ok), ok)
for (const no of [null, '', '/Game/Chimera/PlayerProgression/Gems/I_MaxShieldGem.I_MaxShieldGem_C', '/Game/Chimera/Items/I_A.I_B_C', '/Game/Chimera/Weapons/Rifle/I_Rifle.I_Rifle_C', cls('I_Stone') + ' ', '/Game/Chimera/Items/QuestItemsSystem/I_K.I_K_C']) assert.ok(!isPlain(no), String(no))

// What a change of cells means in amounts.
const cell = (from, had, item, amount) => ({c: 0, r: 0, from, had, item, amount})
assert.deepEqual(amountsOf([cell('A', 50, 'A', 80), cell('A', 10, 'A', 20), cell(null, null, 'B', 5), cell('C', 7, null), cell('D', 3, 'E', 4)]),
  [{item: 'C', remove: 7}, {item: 'D', remove: 3}, {item: 'A', add: 40}, {item: 'B', add: 5}, {item: 'E', add: 4}])
assert.equal(amountsOf([cell('A', 50, null), cell(null, null, 'A', 50)]), null, 'moved')
assert.equal(amountsOf([cell('A', 50, 'A', 10), cell('A', 1, 'A', 60)]), null, 'spread otherwise')
assert.equal(amountsOf([cell('A', 50, 'B', 5), cell('B', 5, 'A', 50)]), null, 'swapped')
assert.equal(amountsOf([cell('A', undefined, 'A', 10)]), null, 'the page did not say what it showed')
assert.equal(amountsOf([cell('A', 5, 'A', 5)]), null)

;(async () => {
  let bag, room, loaded, online = true, breakAt = null
  const calls = [], logs = []
  const reset = (o = {}) => { bag = {I_Stone: 40, ...o.bag}; room = o.room ?? 1e9; loaded = new Set(['I_Stone']); calls.length = 0; logs.length = 0; breakAt = null; online = true }
  const idOf = path => /\.(?:Default__)?(I_[\w-]+)_C$/.exec(path)[1]
  const call = async (objectPath, fn, p) => {
    calls.push({objectPath, fn, p})
    if (breakAt && breakAt(fn, calls.length)) throw Error('timeout')
    if (fn === 'LoadClassAsset_Blocking') { assert.equal(objectPath, '/Script/Engine.Default__KismetSystemLibrary'); if (/I_Missing/.test(p.AssetClass)) return {ReturnValue: null}; loaded.add(idOf(p.AssetClass)); return {ReturnValue: p.AssetClass} }
    if (fn === 'BP_GetItemClassAmount') { assert.equal(objectPath, PAWN + '.InventoryComponent'); return {ReturnValue: bag[idOf(p.InItemClass)] || 0} }
    if (fn === 'BP_RemoveItem') { assert.equal(objectPath, PAWN + '.InventoryComponent'); assert.match(p.InItem, /\.Default__/); const id = idOf(p.InItem), n = Math.min(p.Amount, bag[id] || 0); bag[id] -= n; room += n; return {ReturnValue: true} }
    if (fn === 'AddItem') { assert.equal(objectPath, PAWN, 'on the character'); assert.match(p.InItem, /\.Default__/); const id = idOf(p.InItem); if (loaded.has(id) && p.Count <= room) { bag[id] = (bag[id] || 0) + p.Count; room -= p.Count } return {} }
    throw Error('unexpected ' + fn)
  }
  const inv = createInventoryLive({call, gate: async () => ({online}), log: l => logs.push(l)})
  const apply = (...changes) => inv.apply({pawn: PAWN, changes: changes.map(c => ({cls: cls(c.item), name: c.item.slice(2), ...c}))})
  const names = () => calls.map(c => c.fn)

  // Added at once.
  reset(); let r = await apply({item: 'I_Stone', add: 60})
  assert.deepEqual(r, {interrupted: false, items: [{item: 'I_Stone', action: 'add', asked: 60, got: 60, total: 100}]})
  assert.deepEqual(names(), ['LoadClassAsset_Blocking', 'BP_GetItemClassAmount', 'AddItem', 'BP_GetItemClassAmount'])
  assert.equal(logs[0], 'Inventory of a player changed in the running game, without a restart: added 60 Stone')

  // An item nobody carries: loaded before it is added, or nothing would enter. One the game cannot load is never sent.
  reset(); r = await apply({item: 'I_New', add: 3}); assert.equal(r.items[0].got, 3); assert.ok(names().indexOf('LoadClassAsset_Blocking') < names().indexOf('AddItem'))
  reset(); r = await apply({item: 'I_Missing', add: 3}); assert.deepEqual([r.items[0].got, names().includes('AddItem')], [0, false])

  // All or nothing: smaller amounts until everything that fits is in, whatever the room; the real amount is told.
  for (const [asked, free] of [[100, 37], [100, 99], [3, 2], [20000 / 2, 1], [64, 0], [1, 0], [777, 512]]) {
    reset({room: free}); r = await apply({item: 'I_Stone', add: asked})
    assert.deepEqual([r.items[0].asked, r.items[0].got, r.items[0].total], [asked, free, 40 + free], `${asked} in ${free}`); assert.equal(bag.I_Stone, 40 + free)
    assert.ok(names().filter(n => n === 'AddItem').length <= 30, 'few calls'); names().forEach((n, i) => { if (n === 'AddItem') assert.equal(names()[i + 1], 'BP_GetItemClassAmount', 'counted after every call') })
    assert.match(logs[0], new RegExp(`added ${free} of ${asked} Stone\\. The rest did not fit`))
  }

  // Removed: never more than the player has; everything; what is removed goes first and makes room.
  reset(); r = await apply({item: 'I_Stone', remove: 15}); assert.deepEqual(r.items[0], {item: 'I_Stone', action: 'remove', asked: 15, got: 15, total: 25})
  reset(); r = await apply({item: 'I_Stone', remove: 50}); assert.deepEqual([r.items[0].asked, r.items[0].got, r.items[0].total], [50, 40, 0]); assert.equal(calls.find(c => c.fn === 'BP_RemoveItem').p.Amount, 40)
  reset(); r = await apply({item: 'I_Stone', remove: 'all'}); assert.deepEqual([r.items[0].asked, r.items[0].got, r.items[0].total], [40, 40, 0])
  reset({bag: {I_Stone: 0}}); r = await apply({item: 'I_Stone', remove: 'all'}); assert.deepEqual([r.items[0].got, names().includes('BP_RemoveItem')], [0, false])
  reset({room: 0}); r = await apply({item: 'I_New', add: 30}, {item: 'I_Stone', remove: 30}); assert.deepEqual(r.items.map(i => [i.item, i.got]), [['I_Stone', 30], ['I_New', 30]])

  // The game stops answering: nothing done, an error; something done or perhaps done, it is told and the rest is not tried.
  const code = async p => { try { await p } catch (e) { assert.ok(e instanceof InventoryLiveError); return e.code } return null }
  reset(); breakAt = fn => fn === 'BP_GetItemClassAmount'; assert.equal(await code(apply({item: 'I_Stone', add: 5})), 'game_error'); assert.equal(bag.I_Stone, 40); assert.equal(logs.length, 0)
  reset(); breakAt = (fn, n) => n >= 6; r = await apply({item: 'I_Stone', remove: 5}, {item: 'I_New', add: 5}); assert.deepEqual([r.interrupted, r.items[0].got, r.items[1].got], [true, 5, 0]); assert.match(logs[0], /stopped answering/)
  reset(); breakAt = fn => fn === 'AddItem'; r = await apply({item: 'I_Stone', add: 5}, {item: 'I_New', add: 5}); assert.deepEqual([r.interrupted, r.items[0].got, names().filter(n => n === 'AddItem').length], [true, 0, 1])
  reset(); breakAt = (fn, n) => n === 4; r = await apply({item: 'I_Stone', add: 5}); assert.deepEqual([r.interrupted, r.items[0].total], [true, null], 'an amount not read is not invented')

  // Refused before any call: game stopped, no character, anything that is not a plain item or an amount.
  reset(); online = false; assert.equal(await code(apply({item: 'I_Stone', add: 5})), 'game_offline'); online = true
  for (const pawn of [null, 'x', PAWN + '.InventoryComponent']) assert.equal(await code(inv.apply({pawn, changes: [{item: 'I_Stone', cls: cls('I_Stone'), add: 1}]})), 'player_offline')
  for (const bad of [{add: 0}, {add: 1.5}, {add: 10001}, {remove: -1}, {}, {add: 1, remove: 1}, {add: 1, cls: '/Script/Engine.X'}]) assert.equal(await code(apply({item: 'I_Stone', ...bad})), 'not_allowed', JSON.stringify(bad))
  assert.equal(await code(inv.apply({pawn: PAWN, changes: []})), 'not_allowed'); assert.equal(calls.length, 0)
  // One change at a time.
  reset(); const both = await Promise.all([code(apply({item: 'I_Stone', add: 5})), code(apply({item: 'I_Stone', add: 5}))]); assert.deepEqual(both, [null, 'busy']); assert.equal(bag.I_Stone, 45)
  assert.ok(logs.every(l => !/\d{17}|PersistentLevel/.test(l)))
  console.log('PASS: items of a connected player added and removed live, all or nothing answered in halves, amounts counted again')
})().catch(e => { console.error(e); process.exit(1) })
