'use strict'
// Monsters around the players, live (build 27247824): shape of AiFunctionLibrary.GetDebugMassEnemiesData, read only
// while someone looks and a player is online, forgotten when the game stops answering. Run: node tests/run.cjs live-monsters
const assert = require('node:assert/strict')
const {createLive} = require('../../web/server/live.cjs')
const {parseMonsters} = require('../../web/server/live/monsters.cjs')

const one = (type, x, hp, extra = {}) => ({EnemyActorRef: '', Transform: {Rotation: {X: 0, Y: 0, Z: 0, W: 1}, Translation: {X: x, Y: -38000.4, Z: 5200}, Scale3D: {X: 1, Y: 1, Z: 1}},
  EnemyTag: {TagName: type && 'GameFeature.Ai.Type.' + type}, HP: hp, AggroTarget: '', ...extra})
assert.deepEqual(parseMonsters({41: one('Melee.Tier1', -207300.6, 174.2), 42: one('Ranged.Tier2', 5, 80), 43: one('Boss', 6, 10), 44: one('', 7, 10)}), [
  {id: '41', x: -207301, y: -38000, z: 5200, kind: 'Melee', tier: 1, hp: 175}, {id: '42', x: 5, y: -38000, z: 5200, kind: 'Ranged', tier: 2, hp: 80},
  {id: '43', x: 6, y: -38000, z: 5200, kind: 'Other', tier: null, hp: 10}, {id: '44', x: 7, y: -38000, z: 5200, kind: 'Other', tier: null, hp: 10}])
// Dead ones and broken entries are left out; an attack of any size stays bounded.
assert.deepEqual(parseMonsters({1: one('Melee.Tier0', 0, 0), 2: {}, 3: null, 4: one('Melee.Tier0', NaN, 5)}), [])
assert.deepEqual([parseMonsters(null), parseMonsters(''), parseMonsters([])], [[], [], []])
assert.equal(parseMonsters(Object.fromEntries(Array.from({length: 900}, (_, i) => [i, one('Melee.Tier0', i, 5)]))).length, 400)

let clock = 1e6, reads = 0, answer = {41: one('Melee.Tier1', 100, 175)}
const ok = data => ({ok: true, status: 200, text: async () => JSON.stringify(data)})
async function fetchImpl(url, opts) {
  const b = JSON.parse(opts.body)
  assert.ok(!url.endsWith('/batch'))
  if (b.functionName === 'GetDebugMassEnemiesData') { reads++; assert.match(b.parameters.WorldContext, /ChimeraMain$/); if (answer) return ok({ReturnValue: answer}) }
  if (b.functionName === 'GetAllActorsOfClass') return ok({OutActors: []})
  if (b.functionName === 'GetGlobalTimeDilation') return ok({ReturnValue: 1})
  return {ok: false, status: 400, text: async () => '{}'}
}
const gate = {online: true, players: 1, since: 'S', world: 'T', build: '1'}
const live = createLive({fetchImpl, gate: async () => gate, now: () => clock, gapMs: 0, waveIntervalMs: 1e9, coresIntervalMs: 1e9, attackIdleMs: 1e9, progressIntervalMs: 1e9})
const view = () => live.monsters('T', 'S'), turn = async ms => { clock += ms; await live.tick() }
;(async () => {
  await turn(0); await turn(30000)
  assert.equal(reads, 0, 'nobody looks: the game is not read')
  assert.equal(view(), null)
  await turn(100)
  assert.deepEqual([reads, view().map(m => m.id)], [1, ['41']])
  assert.equal(live.monsters('Other', 'S'), null)
  await turn(500); assert.equal(reads, 1, 'every 2 s at most')
  answer = {}; view(); await turn(2000)
  assert.deepEqual([reads, view()], [2, []], 'nothing around any more')
  answer = null; view(); await turn(3000)
  assert.equal(view(), null, 'the game did not answer')
  // The last player leaves: nothing is read, nothing is shown.
  answer = {41: one('Melee.Tier1', 100, 175)}; view(); await turn(3000); assert.equal(view().length, 1)
  gate.players = 0; const n = reads; await turn(5000)
  assert.deepEqual([reads, view()], [n, null])
  live.stop()
  console.log('live monsters: ok')
})().catch(e => { console.error(e); process.exit(1) })
