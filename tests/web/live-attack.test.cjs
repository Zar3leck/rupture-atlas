'use strict'
// live.cjs, base attack: getall through the control service, answer read in the game log. A fake game answers in a temporary log.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const {createLive} = require('../../web/server/live.cjs')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-attack-'))
const LOG = path.join(dir, 'StarRupture.log')
fs.writeFileSync(LOG, 'start of the log\n')
const NONE = '(NetID=(Value=0),Entity=(ID=4294967295,CachedHandle=(Index=0,SerialNumber=0)))'
const ent = id => (id == null ? NONE : `(NetID=(Value=1),Entity=(ID=${id},CachedHandle=(Index=1,SerialNumber=1)))`)
const game = {awaiting: null, target: null, type: 'None', integrity: 1, signature: 0, moving: false, levels: {1848: 0, 48359: 2}, lost: {},
  consoleOff: false, paused: false, silent: false}
const commands = []
const value = prop => ({
  BaseCoreAwaitingForBaseAttackAfterUpgrade: ent(game.awaiting), CurrentBaseCoreBaseAttackTarget: ent(game.target),
  HUDAlienActivityType: game.type, HUDAlienActivityCoreIntegrity: game.integrity.toFixed(6), HUDAlienActivityAlienSignature: game.signature.toFixed(6),
  MovingTowardsBaseActor: game.moving ? "/MassEnemyAI/Spawner/BP_BaseAttackMovingTowardsBaseVis.BP_BaseAttackMovingTowardsBaseVis_C'/Game/X:PersistentLevel.V_21'" : 'None',
  AlienObeliskSerializer: '(AlienObelisk=((Agent=(PositionYaw=(Position=(X=-228795.627593,Y=-47146.016473,Z=3239.638865)),AlienObeliskData=(State=AttackInProgress,ChargeValue=0.986787),NetID=(Value=68)),ReplicationID=12,ReplicationKey=0)))',
  BaseCoreDataContainer: '(BaseCoreData=(' + Object.entries(game.levels).map(([id, l]) => `(BaseCore=${ent(id)}${l ? ',UpgradeLevel=' + l : ''}${game.lost[id] ? ',InfectionSphere=True' : ''},CurrentCoolingCapacity=1000.000000,ReplicationID=1,ReplicationKey=0)`).join(',') + '))',
}[prop])
async function fakeFetch(url, opts) {
  const b = JSON.parse(opts.body)
  const reply = (status, body) => ({ok: status < 300, status, text: async () => JSON.stringify(body)})
  if (b.functionName === 'GetGlobalTimeDilation') return reply(200, {ReturnValue: game.paused ? 0.0001 : 1})
  if (b.functionName === 'GetAllActorsOfClass') return reply(200, {OutActors: []}) // no place: the first pass of the places is empty
  if (b.functionName === 'ExecuteConsoleCommand') {
    commands.push(b.parameters.Command)
    if (game.consoleOff) return reply(400, {errorMessage: 'not allowed'})
    const [, cls, prop] = b.parameters.Command.split(' ')
    if (!game.silent) fs.appendFileSync(LOG, `[2026.12.14-19.43.20:123][456]Cmd: ${b.parameters.Command}\n[2026.12.14-19.43.20:124][456]0) ${cls} /Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain:PersistentLevel.${cls}_2147478964.${prop} = ${value(prop)}\n`)
    return reply(200, {})
  }
  return reply(400, {})
}
let clock = 1e9
const gate = {online: true, players: 1, since: 'A', build: '1'}
const live = createLive({fetchImpl: fakeFetch, gameLogFile: LOG, gate: async () => gate, now: () => clock, gapMs: 0, getallStepMs: 1, getallTries: 20,
  waveIntervalMs: 1e12, coresIntervalMs: 1e12, stateIntervalMs: 1e12, attackIdleMs: 10000, attackActiveMs: 2500})
// The places, the wave and the cores are out of this test (no place, the other reads far apart).
const tick = async () => { await live.tick() }

;(async () => {
  assert.deepEqual(await live.attack(), {available: false, error: 'The attack has not been read yet'})
  // Nothing at all: two reads (waiting core and target), then the list of cores once. The first cycle reads the (empty) places.
  await tick(); assert.equal(commands.length, 0); await tick()
  assert.deepEqual(commands, ['getall CrBaseCoreReplicationHelper BaseCoreAwaitingForBaseAttackAfterUpgrade', 'getall CrBaseCoreReplicationHelper CurrentBaseCoreBaseAttackTarget', 'getall CrBaseCoreReplicationHelper BaseCoreDataContainer'])
  let a = await live.attack()
  assert.equal(a.available, true); assert.equal(a.phase, 'none')
  assert.deepEqual(a.cores.map(c => [c.id, c.level]), [[1848, 0], [48359, 2]])
  commands.length = 0
  clock += 5000; await tick(); assert.equal(commands.length, 0, 'no attack: every 10 s only')
  clock += 5000; await tick(); assert.equal(commands.length, 2, 'then the two reads again, without the list')

  // Upgrade of 48359: waiting core, then target, waves, secured.
  game.awaiting = 48359; game.levels[48359] = 3
  commands.length = 0; clock += 10000; await tick()
  a = await live.attack()
  assert.equal(a.phase, 'charging'); assert.equal(a.core, 48359); assert.equal(a.level, 3, 'the list read again: new level'); assert.equal(a.maxWaves, 3)
  assert.ok(commands.includes('getall CrBaseCoreReplicationHelper HUDAlienActivityType'), 'everything is read once a core waits')
  game.awaiting = null; game.target = 48359
  clock += 2500; await tick(); assert.equal((await live.attack()).phase, 'gathering', 'every 2.5 s during an attack')
  game.type = 'AlienSignaturesDetected'; game.moving = true
  for (const sig of [0.735, 0.56, 0.345, 0.76, 0.45, 0.185, 1.115, 0.6, 0.1]) { game.signature = sig; clock += 2500; await tick() }
  a = await live.attack()
  assert.equal(a.phase, 'attack'); assert.equal(a.wave, 3, 'three waves counted'); assert.equal(a.moving, true)
  // Read through the real list of fixed commands: missing from it, this read was refused in silence on the running game.
  assert.deepEqual(a.obelisks, [{x: -228796, y: -47146, state: 'AttackInProgress', charge: 0.986787}], 'the attacking monolith is read')
  game.target = null; game.signature = 0; game.moving = false
  clock += 2500; await tick(); assert.equal((await live.attack()).phase, 'ending')
  game.type = 'NoHostileActivity'
  clock += 2500; await tick()
  a = await live.attack()
  assert.equal(a.phase, 'secured'); assert.deepEqual(a.outcome, {core: 48359, kind: 'secured', waves: 3})

  // Only the fixed reads, never anything else.
  const allowed = /^getall (CrBaseCoreReplicationHelper (BaseCoreAwaitingForBaseAttackAfterUpgrade|CurrentBaseCoreBaseAttackTarget|HUDAlienActivityType|HUDAlienActivityCoreIntegrity|HUDAlienActivityAlienSignature|BaseCoreDataContainer)|BaseSiteAttackSubsystem MovingTowardsBaseActor|CrMassAlienObeliskClientBubbleInfo AlienObeliskSerializer)$/
  assert.ok(commands.every(c => allowed.test(c)), 'fixed commands only: ' + commands.filter(c => !allowed.test(c)))

  // Nobody connected or world paused: nothing sent.
  game.type = 'None'; clock += 70000; await tick()
  commands.length = 0; gate.players = 0; clock += 20000; await tick(); assert.equal(commands.length, 0, 'nobody connected: no read')
  gate.players = 1; game.paused = true; clock += 20000; await tick(); assert.equal(commands.length, 0, 'paused world: no read'); game.paused = false

  // The game log started again (game restart): read from its start.
  fs.writeFileSync(LOG, 'new log\n'); clock += 20000; await tick()
  assert.equal((await live.attack()).ageSec, 0, 'read again after the log was replaced')

  // Console commands off: refused once, then not asked again until the game starts again (the setting applies at a start),
  // instead of filling the game log with a refusal every minute.
  game.consoleOff = true; commands.length = 0; clock += 20000; await tick()
  assert.equal(commands.length, 1); clock += 30000; await tick(); clock += 3600000; await tick()
  assert.equal(commands.length, 1, 'no new try while the same game runs')
  game.consoleOff = false; gate.online = false; clock += 1000; await tick(); gate.online = true; gate.since = 'B'; clock += 20000; await tick(); clock += 20000; await tick()
  assert.ok(commands.length >= 2, 'tried again after a new start of the game')

  // A lost core: the list at every turn (10 s), so a core given back (tumours destroyed) shows quickly.
  game.lost[1848] = true; game.type = 'None'
  clock += 400000; await tick(); assert.equal((await live.attack()).cores.find(c => c.id === 1848).lost, true)
  delete game.lost[1848]; commands.length = 0
  clock += 10000; await tick()
  assert.ok(commands.some(c => /BaseCoreDataContainer/.test(c)), 'the list again after 10 s')
  assert.equal((await live.attack()).cores.find(c => c.id === 1848).lost, false, 'given back')
  commands.length = 0; clock += 10000; await tick(); assert.ok(!commands.some(c => /BaseCoreDataContainer/.test(c)), 'none lost: not every 10 s')
  // Another start of the game, its stop unseen: the cores of the one before are forgotten.
  gate.world = 'W'; clock += 1000; await tick(); clock += 10000; await tick(); assert.equal((await live.attack()).available, true)
  gate.since = 'C'; gate.players = 0; clock += 1000; await tick(); assert.equal((await live.attack()).available, false, 'nothing kept from another start')

  // The game stops: everything forgotten.
  gate.online = false; clock += 20000; await tick()
  assert.equal((await live.attack()).available, false)
  fs.rmSync(dir, {recursive: true, force: true})
  console.log('live-attack.test.cjs: all tests passed')
})().catch(e => { fs.rmSync(dir, {recursive: true, force: true}); console.error(e); process.exit(1) })
