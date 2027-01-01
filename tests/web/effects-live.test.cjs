'use strict'
// Effects and maximum health and shield of a connected player changed in the running game (effects-live.cjs), with a game that behaves
// as the real one did. Run: node tests/run.cjs effects-live
const assert = require('node:assert/strict')
const {createEffectsLive, EffectsLiveError, ALLOWED, isEffectChange, isMaxChange} = require('../../web/server/effects-live.cjs')
const {EFFECTS, GEMS} = require('../../web/server/effects.cjs')

const LEVEL = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain:PersistentLevel.'
const PAWN = LEVEL + 'BP_PlayerCharacter_C_21', PAWN2 = LEVEL + 'BP_PlayerCharacter_C_22', KISMET = '/Script/Engine.Default__KismetSystemLibrary', LIB = '/Script/GameplayAbilities.Default__AbilitySystemBlueprintLibrary'
const APPLY = 'BP_ApplyGameplayEffectToSelf', REMOVE = 'RemoveActiveGameplayEffectBySourceEffect', UPDATE = 'UpdateActiveGameplayEffectSetByCallerMagnitude', ASC = PAWN + '.AbilitySystem'
const all = '/Game/Chimera/GameplayEffects/SurvivalAttributes/Cheats/GE_CheatImmunityToAll.GE_CheatImmunityToAll_C', jump = '/Game/Chimera/GameplayEffects/SurvivalAttributes/Health/GE_MaxHealthInstantIncrease.GE_MaxHealthInstantIncrease_C'
const tag = {TagName: 'SetByCaller.Magnitude'}, h = {Handle: 5}
for (const cls of [...Object.values(EFFECTS).map(e => e.cls), ...Object.values(GEMS)]) assert.ok(ALLOWED(ASC, APPLY, {GameplayEffectClass: cls, Level: 1}) && ALLOWED(KISMET, 'LoadClassAsset_Blocking', {AssetClass: cls}))
for (const e of Object.values(EFFECTS)) assert.ok(ALLOWED(ASC, REMOVE, {GameplayEffect: e.cls}))
assert.ok(ALLOWED(ASC, UPDATE, {ActiveHandle: h, SetByCallerTag: tag, NewValue: -40}))
for (const no of [...Object.values(GEMS).map(cls => [ASC, REMOVE, {GameplayEffect: cls}]), [ASC, REMOVE, {}], [ASC, APPLY, {GameplayEffectClass: all, Level: 1}], [ASC, APPLY, {GameplayEffectClass: jump, Level: 1}], [ASC, APPLY, {GameplayEffectClass: GEMS.health, Level: 2}], [KISMET, 'LoadClassAsset_Blocking', {AssetClass: all}], [KISMET, 'ExecuteConsoleCommand', {}],
  [ASC, UPDATE, {ActiveHandle: {Handle: -1}, SetByCallerTag: tag, NewValue: 1}], [ASC, UPDATE, {ActiveHandle: h, SetByCallerTag: {TagName: 'x'}, NewValue: 1}], [ASC, UPDATE, {ActiveHandle: h, SetByCallerTag: tag, NewValue: 501}], [PAWN, APPLY, {GameplayEffectClass: GEMS.health, Level: 1}], [PAWN, 'HealPlayer', {}], ['x' + ASC, REMOVE, {GameplayEffect: EFFECTS.GE_Sulbon.cls}]]) assert.ok(!ALLOWED(...no), JSON.stringify(no))
assert.ok(isEffectChange({effect: 'GE_Sulbon', action: 'add'}) && isMaxChange({gauge: 'shield', amount: 0}) && isMaxChange({gauge: 'health', amount: -100}))
for (const no of [{effect: 'GE_MaxHealthGem', action: 'remove'}, {effect: 'GE_CheatImmunityToAll', action: 'add'}, {effect: '__proto__', action: 'add'}, {effect: ['GE_Sulbon'], action: 'add'}, {effect: 'GE_Sulbon', action: 'x'}, {}]) assert.ok(!isEffectChange(no), JSON.stringify(no))
for (const no of [{gauge: 'calories', amount: 10}, {gauge: 'constructor', amount: 10}, {gauge: 'health'}, ...[-101, 501, 1.5, '10', null, NaN].map(amount => ({gauge: 'health', amount}))]) assert.ok(!isMaxChange(no), JSON.stringify(no))

;(async () => {
  let active, next = 100, loaded, health = 100, online = true, since = 'S', missing = false, refuse = false, breakAt = null
  const calls = [], logs = []
  // The player carries their own health module: +25.
  const reset = () => { active = new Map([[1, {cls: GEMS.health, value: 25}], [2, {cls: GEMS.shield, value: 20}]]); loaded = new Set(); calls.length = logs.length = 0; health = 100; online = true; missing = refuse = false; breakAt = null }
  const of = cls => [...active.values()].filter(e => e.cls === cls), sum = cls => of(cls).reduce((n, e) => n + e.value, 0)
  const max = () => (100 + sum(GEMS.health)) * (of(EFFECTS.GE_Sulbon.cls).length ? 1.25 : 1)
  const call = async (o, fn, p) => {
    calls.push({o, fn, p})
    if (breakAt === fn) throw Error('timeout')
    if (fn === 'LoadClassAsset_Blocking') { if (missing) return {ReturnValue: 'None'}; loaded.add(p.AssetClass); return {ReturnValue: p.AssetClass} }
    if (fn === 'GetAbilitySystemComponent') return {ReturnValue: o + '.AbilitySystem'}
    if (fn === 'GetHealthValue') return {ReturnValue: health}
    if (fn === 'GetMaxHealthValue') return {ReturnValue: max()}
    if (fn === 'GetActiveGameplayEffectDebugString') { const e = active.get(p.ActiveHandle.Handle); return {ReturnValue: e ? `Default__${e.cls.split('.').pop()} - (Level: 1.00. Stacks: 1)` : ''} }
    if (fn === 'GetGameplayEffectCount') { assert.deepEqual([p.OptionalInstigatorFilterComponent, p.bEnforceOnGoingCheck], [null, false]); return {ReturnValue: of(p.SourceGameplayEffect).length} }
    if (fn === APPLY) {
      assert.ok(loaded.has(p.GameplayEffectClass), 'loaded before it is applied'); assert.deepEqual(p.EffectContext, {})
      if (refuse) return {ReturnValue: {Handle: -1, bPassedFiltersAndWasExecuted: false}}
      active.set(++next, {cls: p.GameplayEffectClass, value: 0}); return {ReturnValue: {Handle: next, bPassedFiltersAndWasExecuted: true}}
    }
    if (fn === REMOVE) { assert.deepEqual([p.InstigatorAbilitySystemComponent, p.StacksToRemove], [null, -1]); for (const [k, e] of active) if (e.cls === p.GameplayEffect) active.delete(k); return {ReturnValue: 1} }
    if (fn === UPDATE) { assert.deepEqual(p.SetByCallerTag, tag); active.get(p.ActiveHandle.Handle).value = p.NewValue; return {} }
    throw Error('unexpected ' + fn)
  }
  const make = () => createEffectsLive({call, gate: async () => ({online, since}), log: l => logs.push(l), sleep: async () => {}})
  let live = make()
  const player = {id: '76561198000000002', pawn: PAWN}, count = fn => calls.filter(c => c.fn === fn).length
  const change = (effect, action, who = player) => live.apply({player: who, effect, action}), set = (gauge, amount, who = player) => live.setMax({player: who, gauge, amount})
  const code = async p => { try { await p } catch (e) { assert.ok(e instanceof EffectsLiveError, e.stack); return e.code } return null }

  // Added, then removed.
  reset(); let r = await change('GE_NutriBlockCapsules', 'add')
  assert.deepEqual(r, {effect: 'GE_NutriBlockCapsules', action: 'add', done: true, handle: {Handle: 101, bPassedFiltersAndWasExecuted: true}, interrupted: false}); assert.equal(logs[0], 'Effect of a player added in the running game: NutriBlockCapsules')
  r = await change('GE_NutriBlockCapsules', 'remove'); assert.deepEqual([r.done, of(EFFECTS.GE_NutriBlockCapsules.cls).length], [true, 0])
  r = await change('GE_NutriBlockCapsules', 'remove'); assert.deepEqual([r.done, count(REMOVE)], [false, 1], 'nothing to remove: nothing is sent')
  // Refused by the game, unknown to it, outside the list.
  reset(); refuse = true; assert.equal(await code(change('GE_Sulbon', 'add')), 'effect_refused'); assert.equal(logs.length, 0)
  reset(); missing = true; assert.equal(await code(change('GE_Sulbon', 'add')), 'effect_missing'); assert.equal(count(APPLY), 0)
  reset(); for (const [e, a] of [['GE_CheatImmunityToAll', 'add'], ['GE_MaxHealthGem', 'remove'], ['GE_MaxShieldGem', 'add']]) assert.equal(await code(change(e, a)), 'not_allowed'); assert.equal(calls.length, 0)
  // No answer once asked: told, not tried again.
  reset(); breakAt = APPLY; assert.equal((await change('GE_Sulbon', 'add')).interrupted, true); assert.equal(count(APPLY), 1); assert.match(logs[0], /stopped answering/)

  // Maximum: one effect more, its own handle, used again; the modules of the player are never touched.
  reset(); r = await set('health', 40); assert.deepEqual(r, {gauge: 'health', amount: 40, before: 125, after: 165, interrupted: false})
  const mine = next; assert.deepEqual(live.maxima(player, 'S'), {health: {handle: mine, value: 40}})
  r = await set('health', -40); assert.deepEqual([r.before, r.after, count(APPLY), next], [165, 85, 1, mine], 'same handle, not another effect')
  r = await set('shield', -20); assert.deepEqual([r.before, r.after, sum(GEMS.shield)], [null, null, 0]); assert.deepEqual(Object.keys(live.maxima(player, 'S')), ['health', 'shield'])
  r = await set('health', 0); assert.deepEqual([r.after, live.maxima(player, 'S').health.value, count(REMOVE)], [125, 0, 0], 'cancelled by an amount of 0, never removed'); assert.equal(active.get(1).value, 25)
  const sent = count(UPDATE); await set('health', 0); assert.equal(count(UPDATE), sent, 'nothing to change')
  assert.deepEqual(logs.at(-1), 'Maximum health of a player back to normal in the running game')
  await set('health', 30); assert.equal(count(APPLY), 2); assert.equal(max(), 155)
  // The maximum of the shield, when the console reads give it.
  reset(); live = createEffectsLive({call, readMax: async (p, k) => { assert.deepEqual([p, k], [player, 'shield']); return 50 + sum(GEMS.shield) }, log: l => logs.push(l), sleep: async () => {}})
  r = await live.setMax({player, gauge: 'shield', amount: -20}); assert.deepEqual([r.before, r.after], [70, 50]); assert.equal(await code(live.setMax({player, gauge: 'shield', amount: -65})), 'max_too_low')
  // Never down to nothing, food counted apart.
  reset(); live = make(); assert.equal((await set('health', -100)).after, 25)
  reset(); active.get(1).value = 5; live = make(); assert.equal(await code(set('health', -100)), 'max_too_low'); assert.equal(count(APPLY), 0)
  reset(); active.get(1).value = 5; active.set(3, {cls: EFFECTS.GE_Sulbon.cls, value: 0}); live = make(); assert.equal(await code(set('health', -100)), 'max_too_low', 'the food does not hide it')
  // Another character, or the game started again: the effect went with it.
  reset(); live = make(); await set('shield', 50); const other = {...player, pawn: PAWN2}
  assert.deepEqual([live.maxima(other, 'S'), live.maxima(player, 'T'), live.maxima(undefined, 'S')], [{}, {}, {}])
  await set('shield', 10, other); assert.equal(count(APPLY), 2); assert.deepEqual([live.maxima(player, 'S'), live.maxima(other, 'S').shield.value], [{}, 10])
  // The handle no longer leads to it: a new one.
  active.delete(next); await set('shield', 15, other); assert.equal(count(APPLY), 3)
  // Refused, or no answer on the way: the handle is kept, the setting can be cancelled.
  reset(); live = make(); refuse = true; assert.equal(await code(set('health', 10)), 'effect_refused'); assert.deepEqual(live.maxima(player, 'S'), {})
  refuse = false; breakAt = UPDATE; r = await set('health', 10); assert.equal(r.interrupted, true); assert.equal(live.maxima(player, 'S').health.value, 10)
  assert.equal((await set('health', 0)).interrupted, true); assert.equal(live.maxima(player, 'S').health.value, 10); breakAt = null; await set('health', 0); assert.equal(live.maxima(player, 'S').health.value, 0); assert.equal(count(APPLY), 2)

  // Refused before anything.
  reset(); online = false; assert.equal(await code(change('GE_Sulbon', 'add')), 'game_offline'); assert.equal(calls.length, 0)
  reset(); health = 0; assert.equal(await code(set('health', 10)), 'player_down'); assert.equal(count(APPLY), 0)
  for (const p of [undefined, {}, {pawn: 'x'}, {pawn: ASC}]) assert.equal(await code(change('GE_Sulbon', 'add', p ?? null)), 'player_offline')
  // One change at a time.
  reset(); assert.deepEqual(await Promise.all([code(change('GE_Sulbon', 'add')), code(set('shield', 10))]), [null, 'busy'])
  assert.ok(logs.every(l => !/\d{17}|PersistentLevel/.test(l)))
  console.log('PASS: effects and maxima of a connected player changed live, the modules of the player never touched')
})().catch(e => { console.error(e); process.exit(1) })
