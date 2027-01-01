'use strict'
// A machine turned off and on in the running game (machines-live.cjs), against a simulated game.
const assert = require('node:assert'), { createMachines, ALLOWED, switchable } = require('../../web/server/machines-live.cjs')
const LEVEL = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain:PersistentLevel.'
;(async () => {
  for (const ok of ['DA_Smelter', 'DA_SmelterTier2_Variant', 'DA_Smelter_variant', 'DA_FactoryVariant', 'DA_MilitaryCrafter_Variant', 'DA_MechanicalDrillTier2', 'DA_GasExtractor', 'DA_TurretTier1', 'DA_ExporterTier_Variants', 'DA_Exporter']) assert.equal(switchable(ok), ok !== 'DA_ExporterTier_Variants', ok)
  for (const no of ['DA_BaseCore', 'DA_SolarPowerGenerator', 'DA_Analyzer', 'DA_Foundable_GasExtractor_A', 'DA_Modular_BasePlatform', 'Smelter', null, 4]) assert.equal(switchable(no), false)
  const A = LEVEL + 'BP_Crafter_C_12', P = LEVEL + 'BP_Modular_BasePlatform_C_3', place = { x: -216400, y: -52000, z: 4650 }
  let off = false, stuck = false, online = true, here = [P, A], at = { X: -216400, Y: -52000, Z: 4650 }, broken = false
  const calls = [], said = []
  const call = async (o, f, p) => {
    calls.push(f); if (broken) throw Error('no answer')
    if (f === 'SphereOverlapActors') return { OutActors: here }
    assert.equal(o, A, 'only the machine is called')
    if (f === 'K2_GetActorLocation') return { ReturnValue: at }
    if (f === 'IsBuildingDisabled') return { ReturnValue: off }
    if (!stuck) off = f === 'DisableBuilding'
    return {}
  }
  const M = createMachines({ call, gate: async () => ({ online }), log: (l) => said.push(l), sleep: async () => {} }), fails = (p, code) => assert.rejects(p, (e) => e.code === code)
  assert.deepEqual(await M.state(place), { near: true, on: true })
  assert.deepEqual(await M.turn(place, false), { near: true, on: false }); assert.equal(off, true); assert.match(said[0], /turned off.*Crafter/)
  calls.length = 0; await M.turn(place, false); assert.ok(!calls.includes('DisableBuilding'), 'already off: nothing is asked')
  assert.deepEqual(await M.turn(place, true), { near: true, on: true }); assert.equal(off, false)
  stuck = true; await fails(M.turn(place, false), 'game_error'); stuck = false
  const two = [M.turn(place, false), M.turn(place, true)]; await fails(two[1], 'busy'); await two[0]; await M.turn(place, true)
  // Another machine close by, nobody near, the game stopped or silent, a wrong place.
  at = { X: -216400, Y: -52020, Z: 4650 }; assert.deepEqual(await M.state(place), { near: false }); at = { X: -216400, Y: -52000, Z: 4650 }
  here = [P]; assert.deepEqual(await M.state(place), { near: false }); await fails(M.turn(place, false), 'machine_far'); here = undefined; assert.deepEqual(await M.state(place), { near: false }); here = [A]
  for (const bad of [null, {}, { x: 1, y: 2 }, { x: 1, y: 2, z: '3' }, { x: 1, y: 2, z: Infinity }, { x: 1e9, y: 0, z: 0 }]) await fails(M.state(bad), 'not_allowed')
  await fails(M.turn(place, 'yes'), 'not_allowed')
  online = false; calls.length = 0; await fails(M.turn(place, false), 'game_offline'); assert.equal(calls.length, 0); online = true
  broken = true; await fails(M.state(place), 'game_error')
  for (const [o, f] of [[A, 'DestructBuilding'], [P, 'DisableBuilding'], [LEVEL + 'BP_BaseCore_C_1', 'DisableBuilding'], [LEVEL + 'BP_SolarPowerGenerator_C_1', 'DisableBuilding'], ['/Script/X', 'DisableBuilding']]) assert.equal(ALLOWED(o, f), false)
  console.log('PASS: machines turned off and on in the running game')
})().catch((e) => { console.error(e); process.exit(1) })
