'use strict'
// Administrator actions on the enemies (enemies.cjs): only the allowed calls are sent, the radius goes in
// centimetres around the position of the player, the loop kills every 2 s and ends by itself when the game stops or restarts.
// Run: node tests/run.cjs enemies

const assert = require('node:assert/strict')
const {createEnemies, EnemiesError} = require('../../web/server/enemies.cjs')

const LIB = '/Script/MassAIPrototypeEnemyRuntime.Default__AiFunctionLibrary'
const PAWN = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain:PersistentLevel.BP_PlayerCharacter_C_2147473968'
const sleep = ms => new Promise(r => setTimeout(r, ms))

;(async () => {
  const calls = [], logs = []
  let game = {online: true, since: 'start-1'}, failing = false
  const call = async (objectPath, fn, parameters) => {
    calls.push({objectPath, fn, parameters})
    if (failing) throw Error('no answer')
    if (fn === 'K2_GetActorLocation') return {ReturnValue: {X: -207300.5, Y: -39300, Z: 5378}}
    return {}
  }
  const enemies = createEnemies({call, gate: async () => game, log: l => logs.push(l), loopMs: 20, maxFailures: 3})

  // Kill all: one call of the game function, with the world as context.
  await enemies.killAll()
  assert.deepEqual(calls.at(-1), {objectPath: LIB, fn: 'DebugSetZeroHPForAllEnemies', parameters: {WorldContext: '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain'}})
  assert.match(logs.at(-1), /All the enemies of the map were killed/)

  // Around a player: the position of the pawn is the point of the sphere, the radius goes in centimetres, buildings untouched.
  calls.length = 0
  await enemies.killAround({pawn: PAWN, radius: 30, name: 'Zar3leck'})
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], {objectPath: PAWN, fn: 'K2_GetActorLocation', parameters: {}})
  const p = calls[1].parameters
  assert.equal(calls[1].fn, 'DealDamageToEntityAtProjectileHitLocation')
  assert.equal(p.ProjectileActor, PAWN)
  assert.deepEqual(p.ProjectileHitTransform.Translation, {X: -207300.5, Y: -39300, Z: 5378})
  assert.equal(p.EntitySearchExtents, 3000)
  assert.equal(p.BuildingSearchExtents, 0)
  assert.equal(p.BuildingInfectionDamage, 0)
  assert.equal(p.PlayerDamageEffect, undefined)
  assert.match(p.AiDamageEffect, /GE_PanicButtonAIDamage/)
  assert.match(logs.at(-1), /within 30 m of a player/)
  assert.ok(!/Zar3leck/.test(logs.join()), 'never a name in the log')

  // Refused: radius out of bounds, a path that is not a player, the game offline. Nothing is sent.
  calls.length = 0
  for (const radius of [0, 4, 501, NaN, 'x']) await assert.rejects(enemies.killAround({pawn: PAWN, radius}), e => e instanceof EnemiesError && e.code === 'bad_radius')
  await assert.rejects(enemies.killAround({pawn: '/Script/Engine.Default__KismetSystemLibrary', radius: 30}), e => e.code === 'player_offline')
  game = {online: false, since: ''}
  await assert.rejects(enemies.killAll(), e => e.code === 'game_offline')
  await assert.rejects(enemies.startLoop(), e => e.code === 'game_offline')
  assert.equal(calls.length, 0)

  // A game that does not answer: game_error, never the inner message.
  game = {online: true, since: 'start-1'}; failing = true
  await assert.rejects(enemies.killAll(), e => e.code === 'game_error')
  failing = false

  // Loop: on, kills at each tick, status for every player, off from the interface.
  calls.length = 0
  assert.deepEqual(enemies.status(), {off: false, scope: null, since: null, passes: 0, player: null, radius: null})
  assert.equal(await enemies.startLoop(), true)
  assert.equal(await enemies.startLoop(), false)
  await sleep(90)
  const st = enemies.status()
  assert.equal(st.off, true)
  assert.ok(st.passes >= 2, 'several passes')
  assert.ok(calls.every(c => c.fn === 'DebugSetZeroHPForAllEnemies'))
  assert.equal(enemies.stopLoop(), true)
  assert.equal(enemies.stopLoop(), false)
  assert.match(logs.at(-1), /turned off from the web interface/)
  const n = calls.length
  await sleep(60)
  assert.equal(calls.length, n, 'no call after the loop stopped')

  // Waits for the end of the loop itself, not a fixed time: the computer may be busy with the other tests.
  const loopEnded = async () => { for (let k = 0; k < 200 && enemies.status().off; k++) await sleep(15) }
  // The loop ends by itself when the game restarts (another start) or stops.
  await enemies.startLoop()
  game = {online: true, since: 'start-2'}
  await loopEnded()
  assert.equal(enemies.status().off, false)
  assert.match(logs.at(-1), /the game stopped or restarted/)

  // ... and after several failures in a row.
  await enemies.startLoop()
  failing = true
  await loopEnded()
  assert.equal(enemies.status().off, false)
  assert.match(logs.at(-1), /did not answer several times/)
  failing = false

  // Protection of one player: the enemies around that player every pass, wherever the player goes; ends when the player leaves.
  calls.length = 0
  let here = {pawn: PAWN, name: 'Zar3leck'}
  assert.equal(await enemies.protect({resolve: async () => here, radius: 40}), true)
  await sleep(60)
  let ps = enemies.status()
  assert.deepEqual([ps.off, ps.scope, ps.player, ps.radius], [true, 'around', 'Zar3leck', 40])
  assert.ok(calls.some(c => c.fn === 'DealDamageToEntityAtProjectileHitLocation' && c.parameters.EntitySearchExtents === 4000))
  assert.ok(!calls.some(c => c.fn === 'DebugSetZeroHPForAllEnemies'), 'only around the player')
  // Turning the enemies off for the whole map replaces it, and back.
  await enemies.startLoop()
  assert.equal(enemies.status().scope, 'all')
  await enemies.protect({resolve: async () => here, radius: 40})
  assert.equal(enemies.status().scope, 'around')
  here = null
  await sleep(60)
  assert.equal(enemies.status().off, false)
  assert.match(logs.at(-1), /protection around a player ended: the player left/)
  await assert.rejects(enemies.protect({resolve: async () => null, radius: 40}), e => e.code === 'player_offline')
  await assert.rejects(enemies.protect({resolve: async () => ({pawn: PAWN}), radius: 900}), e => e.code === 'bad_radius')

  // No log line ever carries an identifier.
  assert.ok(logs.every(l => !/\d{17}/.test(l)))
  enemies.close()
  console.log('enemies: ok')
})().catch(e => { console.error(e); process.exit(1) })
