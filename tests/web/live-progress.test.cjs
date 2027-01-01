'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {createLive} = require('../../web/server/live.cjs')
const {parseProgress} = require('../../web/server/corporation-progress.cjs')

const container = '(CorporationsData=((Name=StartingCorporation,Level=5,bHidden=True,LevelRewardsClaimed=(1,2)),(Name=CleverCorporation,Reputation=4,Level=6,UpgradedBuildingsClaimed=((Name=Unused,Level=100)))))'
const corporations = [
  {name: 'StartingCorporation', level: 5, reputation: 0, hidden: true},
  {name: 'CleverCorporation', level: 6, reputation: 4, hidden: false},
]
assert.deepEqual(parseProgress('0', container), {dataPoints: 0, corporations})
assert.equal(parseProgress('42', container.slice(0, -3)), null)
assert.equal(parseProgress('42', container.replace('Level=5', 'Level=oops')), null)
assert.equal(parseProgress('42 garbage', container), null)
assert.equal(parseProgress('42', container.replace('CleverCorporation', 'StartingCorporation')), null)

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-progress-'))
const gameLogFile = path.join(dir, 'game.log')
fs.writeFileSync(gameLogFile, 'game log\n')
let clock = 100000, points = '42', list = container, failed = false
const balances = []
const gate = {online: true, players: 1, since: 'start-1', world: 'Test'}
const reads = []
const reply = (status, data) => ({ok: status === 200, status, text: async () => JSON.stringify(data)})
async function fetchImpl(_, opts) {
  const {functionName, parameters} = JSON.parse(opts.body)
  if (functionName === 'GetAllActorsOfClass') return reply(200, {OutActors: []})
  if (functionName === 'GetGlobalTimeDilation') return reply(200, {ReturnValue: 1})
  const cmd = parameters?.Command
  if (!cmd?.startsWith('getall CrCorporationsOwner ')) return reply(400, {})
  const key = cmd.split(' ').at(-1)
  reads.push(key)
  if (failed && key === 'CorporationsContainer') return reply(400, {})
  fs.appendFileSync(gameLogFile, `0) CrCorporationsOwner /Game/Map.Owner.${key} = ${key === 'DataPoints' ? (balances.shift() ?? points) : list}\n`)
  return reply(200, {})
}
const live = createLive({fetchImpl, gate: async () => gate, gameLogFile, now: () => clock, gapMs: 0,
  waveIntervalMs: 1e9, coresIntervalMs: 1e9, attackIdleMs: 1e9, getallStepMs: 1})

;(async () => {
  try {
    await live.tick()
    await live.tick()
    assert.deepEqual(reads, ['DataPoints', 'CorporationsContainer', 'DataPoints'])
    assert.deepEqual(live.progress('Test', 'start-1').corporations, corporations)
    assert.equal(live.progress('Test', 'start-1').dataPoints, 42)
    assert.equal(live.progress('Other', 'start-1'), null)
    assert.equal(live.progress('Test', 'start-2'), null)
    points = '47'
    clock += 10000; await live.tick()
    assert.equal(live.progress('Test', 'start-1').dataPoints, 47)
    const before = reads.length
    balances.push('47', '0', '0')
    list = container.replace('Reputation=4', 'Reputation=51')
    clock += 10000; await live.tick()
    assert.deepEqual(reads.slice(before), ['DataPoints', 'CorporationsContainer', 'DataPoints', 'CorporationsContainer', 'DataPoints'])
    assert.equal(live.progress('Test', 'start-1').dataPoints, 0)
    assert.equal(live.progress('Test', 'start-1').corporations[1].reputation, 51)
    balances.push('47', '12', '0')
    clock += 10000; await live.tick()
    assert.equal(live.progress('Test', 'start-1'), null, 'a repeatedly changing balance never publishes a mixed snapshot')
    list = '(CorporationsData=((Name=CleverCorporation,Level=broken)))'
    clock += 30000; await live.tick()
    assert.equal(live.progress('Test', 'start-1'), null, 'invalid societies invalidate the whole reading')
    list = container
    clock += 30000; await live.tick()
    assert.equal(live.progress('Test', 'start-1').dataPoints, 47)
    failed = true
    clock += 10000; await live.tick()
    assert.equal(live.progress('Test', 'start-1'), null, 'failure discards the previous reading')
    const count = reads.length
    clock += 100000; await live.tick()
    assert.equal(reads.length, count, 'a refusal stops the console reads for this run')
    failed = false
    gate.world = 'Other'
    gate.since = 'start-2'
    await live.tick(); await live.tick()
    assert.equal(live.progress('Other', 'start-2').dataPoints, 47)
    assert.equal(live.progress('Test', 'start-1'), null)
    gate.online = false
    await live.tick()
    assert.equal(live.progress('Other', 'start-2'), null)
  } finally {
    fs.rmSync(dir, {recursive: true, force: true})
  }
})().catch(error => { console.error(error); process.exitCode = 1 })
