'use strict'
// Gauges of a connected player changed in the running game (vitals-live.cjs), with a game that behaves as the real one did: each effect
// moves its gauge by 10 points, an effect must be loaded first, one of them fills the health. Run: node tests/run.cjs vitals-live
const assert = require('node:assert/strict')
const {createVitalsLive, VitalsLiveError, ALLOWED, EFFECTS, isChange} = require('../../web/server/vitals-live.cjs')
const {gauge} = require('../../web/server/character-map-live.cjs')
const {createLive} = require('../../web/server/live.cjs')

const LEVEL = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain:PersistentLevel.'
const PAWN = LEVEL + 'BP_PlayerCharacter_C_2147473967', ASC = PAWN + '.AbilitySystem', KISMET = '/Script/Engine.Default__KismetSystemLibrary'
const cls = (dir, name) => `/Game/Chimera/GameplayEffects/SurvivalAttributes/${dir}/${name}.${name}_C`

// The exact list of the effects checked on the real game, nothing else.
assert.deepEqual(EFFECTS, {
  health: {heal: cls('Health', 'GE_HealthInstantSetMax'), remove: cls('Health', 'GE_HealthInstantDecrease')},
  shield: {add: cls('Shield', 'GE_ShieldInstantIncrease'), remove: cls('Shield', 'GE_ShieldInstantDecrease')},
  calories: {add: cls('Cheats', 'GE_CheatCaloriesInstantIncrease'), remove: cls('Cheats', 'GE_CheatCaloriesInstantDecrease')},
  hydration: {add: cls('Hydration', 'GE_HydrationInstantIncrease')},
  toxicity: {add: cls('Cheats', 'GE_CheatToxicityInstantIncrease'), remove: cls('Cheats', 'GE_CheatToxicityInstantDecrease')},
})
const apply1 = {GameplayEffectClass: EFFECTS.shield.add, Level: 1, EffectContext: {}}
for (const ok of [[KISMET, 'LoadClassAsset_Blocking', {AssetClass: EFFECTS.shield.add}], [PAWN, 'GetAbilitySystemComponent', {}], [ASC, 'BP_ApplyGameplayEffectToSelf', apply1]]) assert.ok(ALLOWED(...ok), ok[1])
for (const no of [
  [KISMET, 'LoadClassAsset_Blocking', {AssetClass: cls('Hydration', 'GE_HydrationInstantDecrease')}], [KISMET, 'LoadClassAsset_Blocking', {}], [KISMET, 'ExecuteConsoleCommand', {Command: 'x'}],
  [PAWN, 'DebugSetSurvivalAttribute', {}], [PAWN, 'HealPlayer', {PlayerToHeal: PAWN}], [PAWN, 'BP_ApplyGameplayEffectToSelf', apply1], ['/Script/Engine.Default__GameplayStatics', 'ApplyDamage', {}],
  [ASC, 'BP_ApplyGameplayEffectToSelf', {...apply1, GameplayEffectClass: cls('Cheats', 'GE_CheatHealthInstantDecrease')}], [ASC, 'BP_ApplyGameplayEffectToSelf', {...apply1, Level: 2}], [ASC, 'BP_ApplyGameplayEffectToTarget', apply1], ['x' + ASC, 'BP_ApplyGameplayEffectToSelf', apply1],
]) assert.ok(!ALLOWED(...no), no[1])

// What can be asked.
for (const ok of [{gauge: 'health', action: 'heal'}, {gauge: 'health', action: 'remove', amount: 10}, {gauge: 'hydration', action: 'add', amount: 200}]) assert.ok(isChange(ok))
for (const no of [{gauge: 'health', action: 'add', amount: 10}, {gauge: 'health', action: 'heal', amount: 10}, {gauge: 'shield', action: 'heal'}, {gauge: 'hydration', action: 'remove', amount: 10}, {gauge: 'energy', action: 'add', amount: 10}, {gauge: '__proto__', action: 'add', amount: 10},
  {gauge: 'shield', action: 'constructor', amount: 10}, {gauge: 'shield', action: 'add'}, ...[0, 5, 15, -10, 210, 10.5, '10', NaN, null].map(amount => ({gauge: 'shield', action: 'add', amount})), {gauge: ['shield'], action: 'add', amount: 10}, {}]) assert.ok(!isChange(no), JSON.stringify(no))

;(async () => {
  let now, loaded, online = true, missing = false, breakAt = null, unread = new Set()
  const calls = [], logs = [], waits = []
  const reset = (o = {}) => { now = {health: 100, shield: 50, calories: 6, hydration: 40, toxicity: 0, ...o}; loaded = new Set(); calls.length = logs.length = waits.length = 0; missing = false; online = true; breakAt = null; unread = new Set() }
  const MAX = {health: 125, shield: 200, calories: 300, hydration: 300, toxicity: 200}
  const call = async (objectPath, fn, p) => {
    calls.push({objectPath, fn, p})
    if (breakAt && breakAt(fn, calls.filter(c => c.fn === fn).length)) throw Error('timeout')
    if (fn === 'LoadClassAsset_Blocking') { if (missing) return {ReturnValue: 'None'}; loaded.add(p.AssetClass); return {ReturnValue: p.AssetClass} }
    if (fn === 'GetAbilitySystemComponent') return {ReturnValue: ASC}
    if (fn === 'BP_ApplyGameplayEffectToSelf') {
      assert.equal(objectPath, ASC); assert.deepEqual(p.EffectContext, {})
      assert.ok(loaded.has(p.GameplayEffectClass), 'loaded before it is applied')
      const [g, way] = Object.entries(EFFECTS).flatMap(([k, e]) => Object.entries(e).map(([a, c]) => [k, a, c])).find(x => x[2] === p.GameplayEffectClass)
      now[g] = way === 'heal' ? MAX[g] : Math.max(0, Math.min(MAX[g], now[g] + (way === 'add' ? 10 : -10))); return {}
    }
    throw Error('unexpected ' + fn)
  }
  const player = {pawn: PAWN, state: 'state'}
  const live = createVitalsLive({call, read: async (p, k) => { assert.equal(p, player); return unread.has(k) ? null : now[k] }, gate: async () => ({online}), log: l => logs.push(l), sleep: async ms => { waits.push(ms) }})
  const ask = (gauge, action, amount) => live.apply({player, gauge, action, amount})
  const count = fn => calls.filter(c => c.fn === fn).length, EFFECT = 'BP_ApplyGameplayEffectToSelf'
  const code = async p => { try { await p } catch (e) { assert.ok(e instanceof VitalsLiveError, e.stack); return e.code } return null }

  // Healed.
  reset(); assert.deepEqual(await ask('health', 'heal'), {gauge: 'health', action: 'heal', asked: null, applied: 1, before: 100, after: 125, interrupted: false})
  assert.deepEqual(calls.map(c => [c.objectPath, c.fn, c.p]), [[KISMET, 'LoadClassAsset_Blocking', {AssetClass: EFFECTS.health.heal}], [PAWN, 'GetAbilitySystemComponent', {}], [ASC, EFFECT, {GameplayEffectClass: EFFECTS.health.heal, Level: 1, EffectContext: {}}]], 'never the medical tool, whose charge would be lost'); assert.equal(logs[0], 'Gauge of a player changed in the running game: healed')
  // Every other action, by the effect of the game, repeated.
  for (const [k, action, amount, before, after] of [['health', 'remove', 30, 100, 70], ['shield', 'add', 20, 50, 70], ['shield', 'remove', 10, 50, 40], ['calories', 'add', 50, 6, 56], ['calories', 'remove', 10, 6, 0], ['hydration', 'add', 10, 40, 50], ['toxicity', 'add', 30, 0, 30]]) {
    reset(); const r = await ask(k, action, amount)
    assert.deepEqual(r, {gauge: k, action, asked: amount, applied: amount / 10, before, after, interrupted: false}, k + ' ' + action)
    assert.deepEqual(calls.slice(0, 2).map(c => c.fn), ['LoadClassAsset_Blocking', 'GetAbilitySystemComponent']); assert.equal(count(EFFECT), amount / 10)
    assert.ok(calls.filter(c => c.fn === EFFECT).every(c => c.p.GameplayEffectClass === EFFECTS[k][action]))
    assert.equal(waits.filter(w => w === 250).length, amount / 10 - 1, 'a pause between two applications')
  }
  reset({toxicity: 30}); assert.equal((await ask('toxicity', 'remove', 20)).after, 10)
  // At most 20 applications in one request.
  reset(); assert.equal((await ask('calories', 'add', 200)).applied, 20); assert.equal(count(EFFECT), 20)
  reset(); assert.equal(await code(ask('calories', 'add', 210)), 'not_allowed'); assert.equal(calls.length, 0)
  // Nothing is taken from an empty gauge, and health stays above 0, even when the player is hurt meanwhile.
  reset({shield: 25}); assert.deepEqual([(await ask('shield', 'remove', 200)).applied, now.shield], [3, 0])
  reset({shield: 0}); let r = await ask('shield', 'remove', 50); assert.deepEqual([r.applied, r.after, calls.length, logs.length], [0, 0, 0, 0])
  reset({health: 35}); r = await ask('health', 'remove', 200); assert.deepEqual([r.applied, r.after], [3, 5])
  reset({health: 10}); r = await ask('health', 'remove', 10); assert.deepEqual([r.applied, count(EFFECT), now.health], [0, 0, 10])
  // A value that is not read is not invented.
  reset({toxicity: 30}); unread.add('toxicity'); r = await ask('toxicity', 'remove', 20); assert.deepEqual([r.applied, r.before, r.after, now.toxicity], [2, null, null, 10])

  // Effect gone from the game: never applied.
  reset(); missing = true; assert.equal(await code(ask('shield', 'add', 10)), 'effect_missing'); assert.deepEqual([count(EFFECT), logs.length], [0, 0])
  // The game stops answering: before anything, an error; on the way, what was done is told and nothing is tried again.
  reset(); breakAt = fn => fn === 'GetAbilitySystemComponent'; assert.equal(await code(ask('shield', 'add', 10)), 'game_error')
  reset(); breakAt = (fn, n) => fn === EFFECT && n === 3; r = await ask('shield', 'add', 100); assert.deepEqual([r.interrupted, r.applied, r.after, count(EFFECT)], [true, 2, 70, 3]); assert.match(logs[0], /shield up, 2 x 10 points\. The game stopped answering/)
  reset(); breakAt = fn => fn === EFFECT; r = await ask('health', 'heal'); assert.deepEqual([r.interrupted, r.applied], [true, 0], 'perhaps done: told')
  // Refused before any call.
  reset(); online = false; assert.equal(await code(ask('health', 'heal')), 'game_offline'); online = true
  reset({health: 0}); assert.equal(await code(ask('health', 'heal')), 'player_down')
  reset(); unread.add('health'); assert.equal(await code(ask('shield', 'add', 10)), 'game_error')
  for (const p of [undefined, {}, {pawn: 'x'}, {pawn: ASC}]) assert.equal(await code(live.apply({player: p, gauge: 'health', action: 'heal'})), 'player_offline')
  for (const no of [['hydration', 'remove', 10], ['health', 'add', 10], ['energy', 'add', 10]]) assert.equal(await code(ask(...no)), 'not_allowed')
  assert.equal(calls.length, 0)
  // One change at a time.
  reset(); assert.deepEqual(await Promise.all([code(ask('shield', 'add', 10)), code(ask('shield', 'add', 10))]), [null, 'busy']); assert.equal(now.shield, 60)
  assert.ok(logs.every(l => !/\d{17}|PersistentLevel/.test(l)))

  // One gauge read now: the same calls as the cycle of the live reader.
  const asked = [], readers = {soft: async f => { try { return await f() } catch { return null } }, call: async (o, f) => { asked.push(f); return {ReturnValue: 12.345} }, getall: async (c, f, owners) => { asked.push(c + ' ' + f); assert.deepEqual(owners, [PAWN, 'state']); return ['(BaseValue=30.0,CurrentValue=20.0)'] }}
  assert.deepEqual([await gauge('shield', PAWN, 'state', readers), await gauge('toxicity', PAWN, 'state', readers), await gauge('constructor', PAWN, 'state', readers)], [12.35, 20, null])
  assert.deepEqual(asked, ['GetShield', 'CrToxicityAttributeSet CurrentToxicity'])
  const reader = createLive({fetchImpl: async (u, o) => { const b = JSON.parse(o.body); assert.equal(b.functionName, 'GetCalories'); return {ok: true, text: async () => '{"ReturnValue":6}'} }})
  assert.equal(await reader.gauge(player, 'calories'), 6); assert.equal(await reader.gauge(player, 'toxicity'), null, 'no console reads: not read')
  console.log('PASS: gauges of a connected player changed live, only by the effects that were checked')
})().catch(e => { console.error(e); process.exit(1) })
