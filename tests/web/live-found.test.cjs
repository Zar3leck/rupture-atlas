'use strict'
// Abandoned bases searched and gatherables depleted for good, read in the running game (live/found.cjs): the text as the engine writes it,
// then when it is read. Run: node tests/run.cjs live-found
const assert = require('node:assert/strict')
const {createFound, parseBases, parseDepleted, baseKey} = require('../../web/server/live/found.cjs')

const id = n => String(n).repeat(32), item = (n, done) => `(Item=${id(n)}${done ? ',Status=True' : ''})`
const base = (n, lists) => `(AbandonBasePOIId=${id(n)},ExclusionZoneId=${id('F')},${Object.entries(lists).map(([k, l]) => `${k}=(${l.map((d, i) => item(i, d)).join(',')})`).join(',')},ReplicationID=${n},ReplicationKey=0)`
const text = list => `(AbandonBaseData=(${list.join(',')}),Owner="X")`
const F = 'FoundablesCollectedStatus', C = 'BlueprintChestsCollectedStatus'
assert.deepEqual(parseBases(text([base('A', {[F]: [true, false, false], [C]: [false]}), base('B', {[F]: [true, true], [C]: [true], StoryItemsCollectedStatus: [true], InfectionCystsDestroyedStatus: [false, true]}), base('C', {[F]: [false]})])), [
  {id: id('A'), foundables: [1, 3], chests: [0, 1], story: null, cysts: null},
  {id: id('B'), foundables: [2, 2], chests: [1, 1], story: [1, 1], cysts: [1, 2]},
  {id: id('C'), foundables: [0, 1], chests: null, story: null, cysts: null}])
for (const none of [null, undefined, '', '(AbandonBaseData=,Owner="X")', '()', 'AbandonBasePOIId=short']) assert.equal(parseBases(none), null, String(none))
assert.equal(baseKey('abcdef01-2345-6789-abcd-ef0123456789'), 'ABCDEF0123456789ABCDEF0123456789')

const spot = (x, y, z) => `(Location=(X=${x},Y=${y},Z=${z}),Bounds=(Origin=(X=1.0,Y=2.0,Z=3.0),BoxExtent=(X=4.0,Y=5.0,Z=6.0),SphereRadius=172.771649),ReplicationID=1,ReplicationKey=0)`
const depleted = l => `(RepPermanentDepletedGatherables=(${l.map(s => spot(...s)).join(',')}),Owner="X")`
assert.deepEqual(parseDepleted(depleted([[-311185.278964, -78183.857076, -812.96037], [10, 20, 30]])), [[-311185, -78184, -813], [10, 20, 30]])
assert.deepEqual([parseDepleted('(RepPermanentDepletedGatherables=,Owner="X")'), parseDepleted(null), parseDepleted(''), parseDepleted('(Location=(broken))')], [[], null, null, null])

;(async () => {
  let clock = 1e6, hot = false, answer = {bases: text([base('A', {[F]: [false]})]), depleted: depleted([[1, 2, 3]])}, refused = false, scope = 'S', paused = false
  const reads = [], game = {players: 1}
  const found = createFound({now: () => clock, every: ms => ms, game: () => game, scope: () => scope, hot: () => hot, control: {log: 'x', pausedNow: async () => paused,
    getall: async (cls, field) => { if (refused) throw Error('The game refused the request (400)'); reads.push(field); const a = /Abandon/.test(field) ? answer.bases : answer.depleted; return a === null ? [] : [a] }}})
  const turn = async ms => { clock += ms; await found.tick() }
  hot = true; await turn(0); assert.equal(reads.length, 0, 'never during an attack or a charge'); hot = false
  await turn(0); assert.deepEqual(reads, ['AbandonBaseDataContainer', 'RepPermanentDepletedGatherables'])
  const first = found.view(); assert.deepEqual([first.bases.list[0].foundables, first.depleted.list], [[0, 1], [[1, 2, 3]]])
  await turn(30000); assert.equal(reads.length, 2, 'once a minute')
  await turn(30000); assert.equal(found.view().bases.changedAt, first.bases.changedAt, 'nothing new'); assert.ok(found.view().bases.readAt > first.bases.readAt)
  answer.bases = text([base('A', {[F]: [true]})]); await turn(60000); assert.ok(found.view().bases.changedAt > first.bases.changedAt)
  // No line in the answer: the last reading stays, with its age.
  answer.bases = null; const at = found.view().bases.readAt; await turn(60000); assert.equal(found.view().bases.readAt, at)
  const n = reads.length; paused = true; await turn(60000); paused = false; game.players = 0; await turn(60000); game.players = 1; scope = null; await turn(60000); assert.equal(reads.length, n); scope = 'S'
  // Console commands off: asked once, then not before the next start.
  refused = true; await turn(60000); refused = false; await turn(1e9); assert.equal(reads.length, n)
  found.reset(); assert.deepEqual(found.view(), {bases: null, depleted: null}); await turn(0); assert.equal(reads.length, n + 2)
  console.log('PASS: abandoned bases and depleted gatherables read in the running game')
})().catch(e => { console.error(e); process.exit(1) })
