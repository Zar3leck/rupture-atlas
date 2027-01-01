'use strict'
// Data of the encyclopedia and calculation of a production (web/public/js/factory.js): on the real data of the game, then on small cases.
const assert = require('node:assert/strict'), path = require('node:path')
const root = path.join(__dirname, '..', '..', 'web'), F = require(path.join(root, 'public', 'js', 'factory.js'))
const list = f => require(path.join(root, 'assets', 'data', f + '.json'))[f]
const data = Object.fromEntries(['recipes', 'buildings', 'items', 'upgrades'].map(f => [f, list(f)]))
const db = F.build(data), near = (a, b, m) => assert.ok(Math.abs(a - b) < 1e-6, `${m || ''} ${a} != ${b}`)

// Every machine and every recipe that can be used is there, whole.
assert.ok(db.machines.size > 70 && db.recipes.size > 190 && db.items.size > 140)
for (const m of db.machines.values()) { assert.ok(m.name.en && F.FAMILIES.includes(m.family), m.id); for (const r of m.recipes) assert.ok(db.recipes.get(r).machines.includes(m.id)) }
for (const i of db.items.values()) assert.ok(i.name.en && F.KINDS.includes(i.kind), i.id)
for (const r of db.recipes.values()) { assert.ok(r.output.count > 0 && r.machines.length, r.id); for (const i of r.inputs) assert.ok(i.count > 0 && db.items.has(i.item), r.id) }
assert.equal(new Set([...db.machines.values()].map(m => m.name.en.toLowerCase())).size, db.machines.size, 'one card per machine, not one per variant')
for (const id of ['BD_Smelter', 'BD_Crafter', 'BD_CrafterTier2', 'BD_FoodProcessor', 'BD_MechanicalDrill', 'BD_LaserDrill']) assert.ok(db.machines.get(id)?.recipes.length, id)
assert.ok(db.machines.get('BD_CrafterTier2').upgrade.tasks.length && db.machines.get('BD_CrafterTier2').unlockedBy.length, 'an improved machine says what it costs and what opens it')

// The rate comes from the time of the recipe, never from the loop of the machine (8 s for this one).
near(F.perMinute(db.recipes.get('CR_TitaniumRod'), 2), 60)
assert.equal(F.perMinute({time: 0}, 1), null)

// Every item that has a rate can be calculated, and the calculation holds: what a step takes is what the others give.
for (const best of [false, true]) for (const i of db.items.values()) {
  if (!F.options(db, i.id).length) continue
  const p = F.compute(db, {targets: [{item: i.id, rate: 7}], best}), made = new Map([...p.steps, ...p.raw].map(s => [s.item, s.rate])), taken = new Map()
  for (const s of p.steps) for (const x of s.inputs) taken.set(x.item, (taken.get(x.item) || 0) + x.rate)
  assert.deepEqual(p.loops, [], i.id)
  for (const [id, n] of made) assert.ok(Math.abs(n - (taken.get(id) || 0) - (id === i.id ? 7 : 0)) < 1e-6 * n + 1e-9, `${i.id}: ${id}`)
  for (const s of p.steps) { near(F.rateOf(s.recipe, s.exact), s.rate, s.item); assert.ok(s.count >= s.exact - 1e-6 && s.count - s.exact < 1 + 1e-6 && s.use <= 1 + 1e-6); for (const x of s.inputs) assert.ok(p.depth.get(x.item) < p.depth.get(s.item)) }
}

// A small case worked out by hand: 60 rods a minute = 1 machine, 60 bars = 1 smelter, 60 ores = 0.5 extractor (120 a minute).
const rods = F.compute(db, {targets: [{item: 'I_TitaniumRod', rate: 60}]})
assert.deepEqual(rods.steps.map(s => [s.item, s.machine, +s.exact.toFixed(3), s.count]), [['I_TitaniumRod', 'BD_Crafter', 1, 1], ['I_TitaniumBar', 'BD_Smelter', 1, 1], ['I_TitaniumOre', 'BD_MechanicalDrill', .5, 1]])
assert.deepEqual([rods.machines, rods.power], [3, 20])
// Two products that share an ingredient, an ingredient brought from elsewhere, a recipe chosen by hand.
const two = F.compute(db, {targets: [{item: 'I_TitaniumRod', rate: 60}, {item: 'I_TitaniumBar', rate: 30}]})
near(two.steps.find(s => s.item === 'I_TitaniumBar').rate, 90)
const given = F.compute(db, {targets: [{item: 'I_TitaniumRod', rate: 60}], supplied: ['I_TitaniumBar']})
assert.deepEqual([given.steps.length, given.raw], [1, [{item: 'I_TitaniumBar', rate: 60, supplied: true}]])
const chosen = F.compute(db, {targets: [{item: 'I_TitaniumRod', rate: 60}], choice: {I_TitaniumRod: 'CR_TitaniumRod_v2', I_TitaniumBar: 'CR_Rotor'}})
assert.deepEqual([chosen.steps[0].machine, chosen.steps[1].recipe.id], ['BD_CrafterTier2', 'CR_TitaniumBar'], 'a recipe that does not make the item is ignored')
assert.deepEqual(F.compute(db, {targets: []}).steps, []); assert.deepEqual(F.compute(db, {targets: [{item: 'I_Nothing', rate: 5}, {item: 'I_Rotor', rate: 0}]}).steps, [])

// What the game holds but nobody can build yet: shown, never proposed (the player's own remark).
assert.deepEqual([...db.machines.values()].filter(m => m.soon).map(m => m.id).sort(), ['BD_DroneRailT4', 'BD_PersonalStorageMassive', 'BD_SmelterTier2'])
assert.ok(db.recipes.get('CR_TitaniumBar_v2').soon && !F.options(db, 'I_TitaniumBar').some(r => r.id === 'CR_TitaniumBar_v2'))
for (const best of [false, true]) assert.equal(F.recipeFor(db, 'I_TitaniumBar', {best, choice: {I_TitaniumBar: 'CR_TitaniumBar_v2'}}).id, 'CR_TitaniumBar')

// From what is available: 240 ores a minute into bars and rods, worked out by hand (1 ore = 1 bar = 1 rod a minute).
const ore = {item: 'I_TitaniumOre', rate: 240}, from = (targets, have = [ore], more = {}) => F.divide(db, {have, targets, ...more})
near(F.most(db, {have: [ore]}, 'I_TitaniumRod'), 240); assert.equal(F.most(db, {have: [ore]}, 'I_TitaniumOre'), 0)
assert.deepEqual(from([{item: 'I_TitaniumBar', share: .5}, {item: 'I_TitaniumRod', share: .5}]).targets.map(x => +x.rate.toFixed(6)), [120, 120])
assert.deepEqual(from([{item: 'I_TitaniumBar', share: .75}, {item: 'I_TitaniumRod', share: .25}]).targets.map(x => +x.rate.toFixed(6)), [180, 60])
const kept = from([{item: 'I_TitaniumBar', rate: 40, fixed: true}, {item: 'I_TitaniumRod', share: .1}])
assert.deepEqual([kept.targets.map(x => +x.rate.toFixed(6)), kept.have[0].left, kept.have[0].short], [[40, 200], 0, 0], 'a fixed quantity first, the rest to the others')
near(from([{item: 'I_TitaniumBar', rate: 300, fixed: true}]).have[0].short, 60); near(from([{item: 'I_TitaniumBar', rate: 40, fixed: true}]).have[0].left, 200)
const solved = F.solve(db, {have: [ore], targets: [{item: 'I_TitaniumRod', share: 1}]})
assert.deepEqual([solved.steps.map(s => [s.item, s.count]), solved.raw.map(r => [r.item, r.rate, r.supplied])], [[['I_TitaniumRod', 4], ['I_TitaniumBar', 4]], [['I_TitaniumOre', 240, true]]], 'the ore is there: it is not extracted again')
// On everything that can be made: never more than what is there, and nothing usable forgotten.
const ores = [...db.items.values()].filter(i => i.kind === 'raw').map((i, n) => ({item: i.id, rate: 100 + 37 * n}))
const makeable = [...db.items.values()].filter(i => F.options(db, i.id).length && F.most(db, {have: ores}, i.id) > 0).map(i => i.id)
assert.ok(makeable.length > 60)
for (let n = 0; n + 5 < makeable.length; n += 3) for (const best of [false, true]) {
  const p = {have: ores, best, targets: makeable.slice(n, n + 5).map((item, k) => ({item, share: (k + 1) / 15}))}, r = F.divide(db, p), all = F.solve(db, p)
  for (const h of r.have) { assert.equal(h.short, 0, h.item); assert.ok(h.used <= h.rate * (1 + 1e-6)); const s = all.raw.find(x => x.item === h.item); near(s ? s.rate / h.rate : 0, h.used / h.rate, h.item) }
  for (const x of r.targets) assert.ok(x.rate > 0 && x.use.some(u => r.have.find(h => h.item === u.item).left === 0), x.item + ' could still grow')
}
const back = {targets: [{item: 'I_TitaniumBar', share: .625}, {item: 'I_TitaniumRod', rate: 12.5, fixed: true}], best: true, choice: {}, supplied: [], have: [ore]}
assert.deepEqual(F.decode(db, F.encode(back)), back)
assert.deepEqual(F.decode(db, 'I_Rotor:500p,I_Stator:xp;have;+I_Nothing:5;+I_TitaniumOre:-3'), {targets: [], best: false, choice: {}, supplied: [], have: []})

// The address of the page: a plan comes back the same, a broken one gives nothing dangerous.
const plan = {targets: [{item: 'I_Rotor', rate: 12.5}, {item: 'I_Stator', rate: 3}], best: true, choice: {I_Rotor: 'CR_Rotor'}, supplied: ['I_WolframWire']}
assert.deepEqual(F.decode(db, F.encode(plan)), plan)
assert.deepEqual(F.decode(db, 'I_Rotor:-4,<b>:3,I_Rotor:1e99;__proto__=x;I_Rotor=CR_Stator;-zzz'), {targets: [], best: false, choice: {}, supplied: []})

// An update of the game: a recipe that changes, one that appears with an unknown item, one that goes away, one that cannot be read.
const live = Object.fromEntries(data.recipes.filter(r => r.kind === 'crafting' && r.output).map(r => [r.id, {time: r.buildTime, output: r.output, inputs: r.inputs || [], buildings: r.buildings}]))
assert.deepEqual([F.build(data, {recipes: live}).changed, F.build(data, {recipes: live}).added, F.build(data, {recipes: live}).recipes.size], [0, 0, db.recipes.size], 'the same game changes nothing')
live.CR_Rotor = {...live.CR_Rotor, time: 3}; live.CR_NewPart = {time: 2, output: {item: 'I_NewPart', count: 1}, inputs: [{item: 'I_Rotor', count: 1}], buildings: ['BD_Crafter']}; delete live.CR_Stator; live.CR_Glass = null
const next = F.build(data, {build: '99', recipes: live})
assert.deepEqual([next.changed, next.added, next.recipes.get('CR_Rotor').time, next.recipes.get('CR_Rotor').before.time], [1, 1, 3, 6])
assert.equal(next.items.get('I_NewPart').name.en, 'New Part'); assert.ok(!next.recipes.has('CR_Stator') && next.recipes.has('CR_Glass') && next.recipes.has('CR_Stator_v2'))
near(F.compute(next, {targets: [{item: 'I_NewPart', rate: 40}]}).steps[1].exact, 1)
console.log(`factory.test.cjs: ${db.machines.size} machines, ${db.recipes.size} recipes, ${db.items.size} items, all tests passed`)
