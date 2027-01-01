'use strict'
// Active effects of a player read in the running game (live/effects.cjs) and the honest maximum of the gauges (effects.cjs).
// Run: node tests/run.cjs live-effects
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path')
const {createEffects} = require('../../web/server/live/effects.cjs')
const {EFFECTS, honestMaxima, nameOf} = require('../../web/server/effects.cjs')
const {effects: LIST} = require('../../web/assets/data/effects.json')

// The list: food of the game and one protection, nothing else, each with a name.
assert.deepEqual(Object.values(EFFECTS).filter(e => !e.cls.startsWith('/Game/Chimera/GameplayEffects/Food/')).map(e => e.cls), ['/Game/Chimera/GameplayEffects/Status/GE_PlayerImmuneToAIDamage.GE_PlayerImmuneToAIDamage_C'])
assert.equal(LIST.length, Object.keys(EFFECTS).length)
const en = JSON.parse(fs.readFileSync(path.join(__dirname, '../../web/public/i18n/en.json'), 'utf8')), items = require('../../web/assets/data/items.json').items
for (const e of LIST) {
  assert.ok(e.item ? items.some(i => i.id === e.item) : e.name in en, e.id); assert.ok(!e.text || e.text in en, e.id); assert.ok(!e.textOf || items.some(i => i.id === e.textOf), e.id)
  assert.ok('fxGroup_' + e.group in en, e.id); assert.ok(e.seconds === null || e.seconds > 0, e.id)
  assert.ok(e.icon === null || /^\/assets\/effects\/[\w-]+-64\.png$/.test(e.icon), e.id)
}
assert.deepEqual(['Default__GE_NutriBlockCapsules_C - (Level: 1.00. Stacks: 1)', '', undefined, 'GE_Sulbon_C'].map(nameOf), ['GE_NutriBlockCapsules', '', '', ''])

// Maximum of a gauge: the health as read; the others from the save unless something contradicts it.
const saved = {health: [100, 100], shield: [70, 90], calories: [100, 120], hydration: [90, 120]}
assert.deepEqual(honestMaxima({health: [125, 125], shield: [70], calories: [140], hydration: [120.3], energy: [10]}, saved), {health: [125, 125], shield: [70, 90], calories: [140, 140], hydration: [120.3, 120], energy: [10, null]})
assert.deepEqual(honestMaxima({health: [125, 156], calories: [100], hydration: [90]}, saved, {}, {raises: ['calories', 'health'], gems: []}), {health: [125, 156], calories: [100, null], hydration: [90, 120]})
const shield = (gems, set) => honestMaxima({shield: [70]}, saved, {}, {raises: [], gems}, set).shield[1]
assert.equal(shield([], {shield: {handle: 9, value: -20}}), null, 'a setting is on: 70 / 90 would be false')
assert.equal(shield([{gauge: 'shield', handle: 9}], {shield: {handle: 9, value: 0}}), 90, 'cancelled, its effect stays with 0')
assert.equal(shield([{gauge: 'shield', handle: 4}], {}), null, 'a L.E.M. module of the player')

// Read in the game: what it says is shown, whatever the save, the food or a setting.
assert.deepEqual(honestMaxima({shield: [50], calories: [100], hydration: [181], health: [90, 125]}, saved, {shield: 70, calories: 180, hydration: 180}, {raises: ['calories'], gems: [{gauge: 'shield', handle: 4}]}, {shield: {handle: 9, value: 20}}), {shield: [50, 70], calories: [100, 180], hydration: [181, 180], health: [90, 125]})

;(async () => {
  let clock = 1000, calls = [], paused = false, broken = false, handles
  const PAWN = 'P', ASC = PAWN + '.AbilitySystem', world = new Map()
  const put = (h, name, left = -1) => world.set(h, {name, left})
  const control = {soft: async f => { try { return await f() } catch { return null } }, pausedNow: async () => paused, call: async (o, f, p) => {
    calls.push(f)
    if (broken) throw Error('timeout')
    if (f === 'GetAbilitySystemComponent') return {ReturnValue: ASC}
    if (f === 'GetActiveEffects') { assert.equal(o, ASC); return {ReturnValue: (handles || [...world.keys()]).map(Handle => ({Handle, bPassedFiltersAndWasExecuted: true}))} }
    assert.equal(o, '/Script/GameplayAbilities.Default__AbilitySystemBlueprintLibrary')
    const e = world.get(p.ActiveHandle.Handle); assert.equal(p.ActiveHandle.bPassedFiltersAndWasExecuted, true)
    if (f === 'GetActiveGameplayEffectDebugString') return {ReturnValue: e ? `Default__${e.name}_C - (Level: 1.00. Stacks: 1)` : ''}
    if (f === 'GetActiveGameplayEffectRemainingDuration') { assert.ok(p.WorldContextObject); return {ReturnValue: e ? e.left : 0} }
    throw Error('unexpected ' + f)
  }}
  const c = createEffects({control, now: () => clock, every: ms => ms, game: () => ({players: 1}), scope: () => JSON.stringify(['W', 'S'])})
  const player = {id: 'a', pawn: PAWN}, look = () => c.view(player, 'W', 'S'), times = f => calls.filter(x => x === f).length
  const NAME = 'GetActiveGameplayEffectDebugString', TIME = 'GetActiveGameplayEffectRemainingDuration'
  for (let h = 1; h <= 40; h++) put(h, 'GE_Internal' + h)
  put(41, 'GE_NutriBlockCapsules', 1454); put(42, 'GE_PlayerImmuneToAIDamage'); put(43, 'GE_MaxShieldGem')

  await c.tick(); assert.equal(calls.length, 0, 'nobody is looked at: nothing is read')
  assert.equal(look(), null)
  await c.tick(); assert.equal(times(NAME), 18); assert.equal(look(), null, 'not said before every handle was named')
  await c.tick(); await c.tick()
  assert.deepEqual(look(), {list: [{id: 'GE_NutriBlockCapsules', left: 1454}, {id: 'GE_PlayerImmuneToAIDamage', left: null}], raises: [], gems: [{gauge: 'shield', handle: 43}]}, 'never an internal effect')
  assert.deepEqual([times(NAME), times(TIME)], [43, 2])
  // Next reading: the handles are known, nothing is named again; the time left goes down by itself.
  calls = []; clock += 6000; look(); await c.tick(); assert.deepEqual(calls, ['GetActiveEffects'])
  assert.equal(look().list[0].left, 1448)
  // A new one, alone, is named.
  calls = []; put(44, 'GE_CalorieStimShards', 2700); clock += 6000; look(); await c.tick()
  assert.deepEqual([times(NAME), times(TIME)], [1, 1]); assert.deepEqual(look().raises, ['calories'])
  // Eaten again: the same handle starts again, seen within half a minute.
  world.get(41).left = 1800; clock += 25000; look(); await c.tick(); assert.equal(look().list[0].left, 1800)
  // Old handle: gone between the list and its name. Nothing is shown.
  handles = [...world.keys(), 99]; clock += 6000; look(); await c.tick(); assert.equal(look().list.length, 3); handles = null
  // Ended: gone from the list of the game.
  world.delete(44); clock += 6000; look(); await c.tick(); assert.deepEqual([look().list.length, look().raises], [2, []])
  // Pause of the game: the time stops.
  paused = true; clock += 6000; look(); await c.tick(); const still = look().list[0].left; clock += 15000; assert.equal(look().list[0].left, still); paused = false
  clock += 6000; look(); await c.tick()
  // The game does not answer: what was known stays.
  broken = true; clock += 6000; look(); await c.tick(); assert.equal(look().list.length, 2); broken = false
  // Added and removed from the interface: shown at once, then read again without waiting.
  c.told('a', 'GE_Sulbon', {Handle: 50, bPassedFiltersAndWasExecuted: true}); assert.deepEqual(look().list.at(-1), {id: 'GE_Sulbon', left: 1200}); put(50, 'GE_Sulbon', 1199)
  calls = []; await c.tick(); assert.equal(times('GetActiveEffects'), 1); assert.equal(look().list.at(-1).left, 1199)
  c.told('a', 'GE_Sulbon'); assert.ok(!look().list.some(e => e.id === 'GE_Sulbon')); c.told('nobody', 'GE_Sulbon')
  // Another character, another world, nobody looking.
  assert.equal(c.view({id: 'a', pawn: 'Q'}, 'W', 'S'), null); assert.equal(c.view(player, 'W', 'T'), null)
  clock += 21000; calls = []; await c.tick(); assert.equal(calls.length, 0)
  console.log('PASS: active effects read with their time left, maximum of the gauges never invented')
})().catch(e => { console.error(e); process.exit(1) })
