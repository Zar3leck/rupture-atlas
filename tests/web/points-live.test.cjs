'use strict'
// Data points changed in the running game (points-live.cjs): two calls and no other, one property, a value in range, then read again.
// Run: node tests/run.cjs points-live
const assert = require('node:assert/strict')
const {createPointsLive, PointsLiveError, ALLOWED, isPoints} = require('../../web/server/points-live.cjs')
const WORLD = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain', OWNER = WORLD + ':PersistentLevel.CrCorporationsOwner_2147480000'
const STATICS = '/Script/Engine.Default__GameplayStatics', KISMET = '/Script/Engine.Default__KismetSystemLibrary'

const set = (o = {}) => ({Object: OWNER, PropertyName: 'DataPoints', Value: 5, ...o})
assert.ok(ALLOWED(KISMET, 'SetIntPropertyByName', set()))
for (const bad of [{PropertyName: 'Level'}, {Value: -1}, {Value: 1.5}, {Value: '5'}, {Value: 1e9}, {Object: WORLD}, {Object: OWNER + '.X'}, {Object: null}]) assert.ok(!ALLOWED(KISMET, 'SetIntPropertyByName', set(bad)), JSON.stringify(bad))
assert.ok(!ALLOWED(KISMET, 'SetIntPropertyByName')); assert.ok(!ALLOWED(KISMET, 'ExecuteConsoleCommand', {})); assert.ok(!ALLOWED(STATICS, 'SetIntPropertyByName', set()))
assert.ok(!ALLOWED(STATICS, 'GetAllActorsOfClass', {WorldContextObject: WORLD, ActorClass: '/Script/Engine.Actor'}))
assert.deepEqual([0, 999999999, 1000000000, -1, NaN].map(isPoints), [true, true, false, false, false])

;(async () => {
  let points = 3873113, actors = [OWNER], online = true, readable = true, fails = false, holds = false
  const calls = [], logs = []
  const live = createPointsLive({
    call: async (o, fn, p) => {
      calls.push([fn, p]); if (fails) throw Error('timeout')
      if (fn === 'GetAllActorsOfClass') return {OutActors: actors}
      if (!holds) points = p.Value
      return {}
    }, read: async () => (readable ? points : null), gate: async () => ({online}), log: l => logs.push(l), sleep: async () => {}})
  const code = async v => { try { await live.apply({dataPoints: v}) } catch (e) { assert.ok(e instanceof PointsLiveError, e.stack); return e.code } return null }
  assert.deepEqual(await live.apply({dataPoints: 3874113}), {asked: 3874113, before: 3873113, after: 3874113})
  assert.deepEqual(calls, [['GetAllActorsOfClass', {WorldContextObject: WORLD, ActorClass: '/Script/Chimera.CrCorporationsOwner'}], ['SetIntPropertyByName', set({Value: 3874113})]])
  assert.match(logs[0], /without a restart: 3873113 -> 3874113$/)
  holds = true; assert.deepEqual(await live.apply({dataPoints: 7}), {asked: 7, before: 3874113, after: 3874113}); assert.match(logs.at(-1), /\(asked: 7\)/); holds = false
  readable = false; assert.deepEqual(await live.apply({dataPoints: 8}), {asked: 8, before: null, after: null}); readable = true
  // Nothing written when it is not sure where.
  calls.length = 0
  assert.equal(await code(-1), 'not_allowed'); online = false; assert.equal(await code(5), 'game_offline'); online = true; assert.equal(calls.length, 0)
  for (const a of [[], [OWNER, OWNER], ['/Game/Other.CrCorporationsOwner_1'], null]) { actors = a; assert.equal(await code(5), 'game_error') }
  actors = [OWNER]; assert.ok(calls.every(([fn]) => fn === 'GetAllActorsOfClass')); fails = true; assert.equal(await code(5), 'game_error'); fails = false
  const two = [live.apply({dataPoints: 1}), code(2)]; assert.equal(await two[1], 'busy'); await two[0]; assert.equal(points, 1)
  console.log('PASS: data points changed in the running game, and nothing else')
})().catch(e => { console.error(e); process.exit(1) })
