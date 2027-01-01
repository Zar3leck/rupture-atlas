'use strict'
// Inventory of a player, live: amounts of the game in the cells of the last save, shown only once they matched a save, read a few items
// at a time, forgotten when the player or the game leaves. Run: node tests/run.cjs live-bag
const assert = require('node:assert/strict')
const {createBag, follow} = require('../../web/server/live/bag.cjs')

const cell = (c, r, id, n) => ({c, r, id, n}), grid = items => ({columns: 3, rows: 2, items})
const saved = grid([cell(0, 0, 'I_TitaniumOre', 100), cell(1, 0, 'I_Hydrobulb', 4), cell(2, 0, 'I_TitaniumOre', 30)])
const after = o => follow(saved, new Map(Object.entries(o))).items.map(i => `${i.c},${i.r} ${i.id.slice(2)} ${i.n}`)
assert.deepEqual(after({}), ['0,0 TitaniumOre 100', '1,0 Hydrobulb 4', '2,0 TitaniumOre 30'])
assert.deepEqual(after({I_TitaniumOre: 110, I_Hydrobulb: 0}), ['0,0 TitaniumOre 100', '2,0 TitaniumOre 10'], 'what was used leaves the last cells')
assert.deepEqual(after({I_TitaniumOre: 60}), ['0,0 TitaniumOre 60', '1,0 Hydrobulb 4'])
assert.deepEqual(after({I_TitaniumOre: 250}), ['0,0 TitaniumOre 100', '1,0 Hydrobulb 4', '2,0 TitaniumOre 100', '0,1 TitaniumOre 50'], 'what was found fills them, then a free cell')
assert.equal(saved.items[2].n, 30, 'the save itself is not touched')

let clock = 1e6, reads = [], amounts = {TitaniumOre: 130, Hydrobulb: 4}, broken = false, players = 1, scope = '["W","S"]'
const call = async (path, name, {InItemClass}) => {
  assert.equal(name, 'BP_GetItemClassAmount'); assert.equal(path, 'PAWN.InventoryComponent'); reads.push(InItemClass)
  if (broken) throw Error('no')
  return {ReturnValue: amounts[/I_(\w+)_C$/.exec(InItemClass)[1]]}
}
const soft = async f => { try { return await f() } catch { return null } }
const bag = createBag({control: {call, soft}, now: () => clock, every: ms => ms, game: () => ({players}), scope: () => scope})
const classes = {I_TitaniumOre: '/Game/I_TitaniumOre.I_TitaniumOre_C', I_Hydrobulb: '/Game/I_Hydrobulb.I_Hydrobulb_C'}, me = {id: 'A', pawn: 'PAWN'}
let stamp = '1'
const view = (who = me) => bag.view(who, 'W', 'S', saved, classes, stamp), turn = async ms => { clock += ms; await bag.tick() }
;(async () => {
  await turn(0); assert.equal(reads.length, 0, 'nobody looks: the game is not read')
  // The amounts do not match this save: the page keeps the save.
  amounts.Hydrobulb = 3; view(); await turn(100); assert.equal(reads.length, 2); assert.equal(view(), null)
  amounts.Hydrobulb = 4; await turn(6000); assert.equal(view(), null, 'only the first reading after a save is a proof')
  // They match the next one: shown from then on, and followed.
  stamp = '2'; view(); await turn(100); assert.deepEqual(view(), saved)
  amounts.Hydrobulb = 1; view(); await turn(3000); assert.deepEqual(view(), saved, 'every 6 s at most')
  await turn(3000); assert.equal(view().items.find(i => i.id === 'I_Hydrobulb').n, 1)
  // A new save: its own amounts until the next reading.
  stamp = '3'; assert.equal(view(), null); await turn(100); assert.ok(view())
  // The game stops answering, or the body of the player changes: back to the save.
  assert.equal(view({id: 'A', pawn: 'OTHER'}), null); assert.equal(view(null), null); assert.equal(bag.view(me, 'W', 'old', saved, classes, stamp), null)
  broken = true; stamp = '4'; view(); await turn(100); assert.equal(view(), null); broken = false
  const n = reads.length
  clock += 30000; await turn(0); assert.equal(reads.length, n, 'nobody looks any more')
  // A large inventory is read a few items at a time.
  const many = Object.fromEntries(Array.from({length: 12}, (_, i) => ['I_X' + i, `/Game/I_X${i}.I_X${i}_C`])); for (let i = 0; i < 12; i++) amounts['X' + i] = 1
  const all = grid(Object.keys(many).slice(0, 6).map((id, k) => cell(k % 3, k / 3 | 0, id, 1))), big = () => bag.view(me, 'W', 'S', all, many, '9')
  big(); await turn(10); assert.equal(reads.length, n + 5); assert.equal(big(), null); await turn(10); await turn(10); assert.equal(reads.length, n + 12); assert.ok(big())
  // Amounts counted by a change of the interface: shown at once without a proof, a new item in a free cell, then followed.
  stamp = 'told'; assert.equal(view(), null)
  bag.told('A', [{item: 'I_Hydrobulb', cls: classes.I_Hydrobulb, total: 0}, {item: 'I_Accumulator', cls: '/Game/I_Accumulator.I_Accumulator_C', total: 7}, {item: 'I_TitaniumOre', cls: classes.I_TitaniumOre, total: null}])
  assert.deepEqual(view().items.map(i => i.id + ' ' + i.n), ['I_TitaniumOre 100', 'I_Accumulator 7', 'I_TitaniumOre 30'])
  bag.told('nobody', [{item: 'I_Accumulator', cls: 'x', total: 1}])
  // The reading that follows is no proof of the save any more, and the next save starts again.
  amounts.Hydrobulb = 4; amounts.Accumulator = 7; await turn(100); assert.ok(reads.at(-1).includes('I_Accumulator')); assert.equal(view().items.find(i => i.id === 'I_Accumulator').n, 7)
  stamp = 'next'; assert.equal(view(), null)
  players = 0; await turn(10); assert.equal(big(), null)
  console.log('PASS: inventory followed live, proved by a save first, bounded reads')
})().catch(e => { console.error(e); process.exit(1) })
