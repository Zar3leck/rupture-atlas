'use strict'
// Teleportation onto the map (teleport.cjs): only the teleporter device of the game, never K2_TeleportTo nor RespawnPlayerInBase,
// the height from the ground plus 3 m, and the sea, cave entrances and the reactor interior refused. Run: node tests/run.cjs teleport

const assert = require('node:assert/strict')
const path = require('node:path')
const {createTeleport, loadStanding, inside, inDanger, TeleportError, MARGIN_CM} = require('../../web/server/teleport.cjs')

const PAWN = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain:PersistentLevel.BP_PlayerCharacter_C_2147473967'
const PC = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain:PersistentLevel.PC_PlayerControllerBase_C_2147473974'
const DEV = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain:PersistentLevel.BP_FE_Teleporter_Device_C_UAID_D85ED32CC0E62B2102_1396965415'
const terrain = {
  zone: (x, y) => (y > 400000 ? 'reactor' : x === 1 ? 'hole' : x === 2 ? 'void' : 'ground'),
  safeAltitude: () => 5206.4,
}

;(async () => {
  const calls = [], logs = []
  // solid(point): whether something solid touches this point (the answer of the game to the sphere); floor: the floor the rays find.
  let devices = [DEV], online = true, at = null, surface = null, solid = () => false, floor = null
  const call = async (objectPath, fn, parameters) => {
    calls.push({objectPath, fn, parameters})
    if (fn === 'GetController') return {ReturnValue: PC}
    if (fn === 'GetAllActorsOfClass') return {OutActors: devices}
    if (fn === 'ActivateTeleporter') { at = {...parameters.InTeleportationData.Location} ; return {} }
    if (fn === 'K2_GetActorLocation') return {ReturnValue: at}
    if (fn === 'SphereTraceSingle' && parameters.Radius === 20) return {ReturnValue: floor !== null, OutHit: {Distance: 100}}
    if (fn === 'SphereTraceSingle') return {ReturnValue: solid(parameters.Start), OutHit: {}}
    // A ray going down over a few metres looks for the floor of a place; the long one from the sky, for the surface above the player.
    if (fn === 'LineTraceSingle' && parameters.Start.Z - parameters.End.Z < 1000) return floor === null ? {ReturnValue: false, OutHit: {}} : {ReturnValue: true, OutHit: {ImpactPoint: {X: 0, Y: 0, Z: floor}, Distance: parameters.Start.Z - floor}}
    if (fn === 'LineTraceSingle') return surface === null ? {ReturnValue: false, OutHit: {}} : {ReturnValue: true, OutHit: {ImpactPoint: {X: 0, Y: 0, Z: surface}, Distance: parameters.Start.Z - surface}}
    return {}
  }
  const tp = createTeleport({call, terrain, gate: async () => ({online}), log: l => logs.push(l), sleep: async () => {}, arriveMs: 200})
  assert.equal(tp.available(), true)
  assert.deepEqual(tp.target(-207300, -38000), {zone: 'ground', ground: 5206, z: 5206 + MARGIN_CM})
  // The edge of the radiation (a ring) limits teleportation unless the main administrator allowed beyond it.
  const RING = [[-300000, -100000], [-100000, -100000], [-100000, 100000], [-300000, 100000]]
  assert.equal(tp.target(-207300, -38000, RING).zone, 'ground')
  assert.equal(tp.target(0, 0, RING).zone, 'limit')
  assert.equal(tp.target(0, 0).zone, 'ground', 'no ring: anywhere on the landscape')

  const r = await tp.teleport({pawn: PAWN, name: 'Zar3leck', x: -207300, y: -38000})
  assert.equal(r.z, 5506)
  assert.deepEqual(calls.filter(c => c.fn !== 'K2_GetActorLocation').map(c => c.fn), ['GetController', 'GetAllActorsOfClass', 'ActivateTeleporter', 'SphereTraceSingle'], 'nothing touches the player: one teleport, no ray')
  const last = calls.find(c => c.fn === 'ActivateTeleporter')
  assert.equal(last.objectPath, DEV)
  assert.deepEqual(last.parameters.InTeleportationData, {PlayerCharacter: PAWN, PlayerController: PC, Location: {X: -207300, Y: -38000, Z: 5506}, Rotation: {Pitch: 0, Yaw: 0, Roll: 0}})
  assert.ok(!/Zar3leck/.test(logs.join()), 'never a name in the log'); assert.match(logs.at(-1), /A player was teleported .* 3 m above the ground/)

  // With the server module: no teleporter where there is a floor; no floor, a refusal, a player who did not move or stays in the air: the teleporter.
  {
    const asked = [], from = {X: -207300, Y: -39000, Z: 5500}; let moves = true, accepts = true, drop = 200
    const quick = async p => { asked.push(p); if (accepts && moves) at = {X: p.x, Y: p.y, Z: p.z - drop}; return accepts }
    const fast = createTeleport({call, terrain, quick, gate: async () => ({online}), log: l => logs.push(l), sleep: async () => {}, arriveMs: 200}), device = () => calls.filter(c => c.fn === 'ActivateTeleporter').length
    const run = async (x, y) => { calls.length = asked.length = 0; at = {...from}; await fast.teleport({pawn: PAWN, name: 'Zar3leck', x, y}); return [asked.length, device()] }
    assert.deepEqual(await run(-207300, -38000), [0, 1], 'no floor found')
    floor = 5200; assert.deepEqual(await run(-207300, -38000), [1, 0]); assert.deepEqual(asked[0], {pawn: PAWN, x: -207300, y: -38000, z: 5506})
    assert.deepEqual(await run(-107300, -38000), [1, 0], '1 km away')
    // Beside a thing of a base, chosen with the save: the free platform at its height, never the one with a machine on it nor the pillar of a higher one.
    const beside = async (around, height) => { calls.length = asked.length = 0; at = {...from}; await fast.teleport({pawn: PAWN, x: -207300, y: -38000, near: true, height, around}); return [asked.length, device(), asked[0].x + 207300, asked[0].y + 38000, asked[0].z] }
    const P = (x, y, z, name = 'DA_Modular_BasePlatform') => ({name, x: -207300 + x, y: -38000 + y, z})
    assert.deepEqual(await beside([P(0, 0, 9000, 'DA_BaseCore'), P(800, 0, 8970), P(800, 0, 9000, 'DA_Crafter'), P(0, 1600, 8970), P(0, 0, 8970)], 9000), [1, 0, 0, 1600, 9150])
    assert.deepEqual(await beside([P(0, 0, 5200, 'DA_MechanicalDrill'), P(800, 0, 6200), P(700, 300, 6200), P(0, 0, 6200, 'DA_Modular_ConnectingPlatform')], 5200), [1, 0, 306, 739, 5356])
    drop = 0; assert.deepEqual(await run(-207300, -38000), [1, 1], 'stays in the air'); assert.match(logs.at(-1), /the teleporter of the game was used/)
    // Far away his game loads the place first: he hangs there for 60 s, then goes down. Waited for, never sent a second time.
    {
      let slept = 0; const hang = createTeleport({call, terrain, quick, gate: async () => ({online}), log: l => logs.push(l), sleep: async ms => { slept += ms; if (slept >= 60000 && at.Z > 5400) at = {...at, Z: 5306} }, arriveMs: 200})
      calls.length = asked.length = 0; at = {...from}; await hang.teleport({pawn: PAWN, name: 'Zar3leck', x: -207300, y: -38000})
      assert.deepEqual([asked.length, device(), slept >= 60000], [1, 0, true], 'waited while the place loads')
    }
    moves = false; assert.deepEqual(await run(-207300, -38000), [1, 1], 'not moved')
    accepts = false; assert.deepEqual(await run(-207300, -38000), [1, 1], 'module off'); calls.length = 0; floor = null
  }

  // Landed inside a wall: the nearest free place with a floor under it (1 m away here), body and head free.
  calls.length = 0; floor = 5300; solid = p => p.X === -207300 && p.Y === -38000
  const rw = await tp.teleport({pawn: PAWN, name: 'Zar3leck', x: -207300, y: -38000})
  let tps = calls.filter(c => c.fn === 'ActivateTeleporter')
  assert.deepEqual([tps.length, tps[1].parameters.InTeleportationData.Location, rw.moved, rw.corrected, rw.x, rw.z], [2, {X: -207200, Y: -38000, Z: 5430}, true, true, -207200, 5430])
  const sphere = calls.find(c => c.fn === 'SphereTraceSingle').parameters
  assert.deepEqual([sphere.WorldContextObject, sphere.TraceChannel, sphere.Radius, sphere.ActorsToIgnore], ['/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain', 'TraceTypeQuery2', 30, [PAWN]], 'channel 2: channel 1 is stopped by the model of the player')
  assert.match(logs.at(-1), /moved out of what he had landed in/)
  // A place whose floor ray starts inside something (distance 0) is taken too: the next one is tried.
  calls.length = 0; solid = p => p.X === -207300 && p.Y === -38000
  const base = call, inside0 = async (o, fn, p) => (fn === 'LineTraceSingle' && p.Start.X === -207200 ? {ReturnValue: true, OutHit: {ImpactPoint: {X: 0, Y: 0, Z: p.Start.Z}, Distance: 0}} : base(o, fn, p))
  const rn = await createTeleport({call: inside0, terrain, gate: async () => ({online}), sleep: async () => {}, arriveMs: 200}).teleport({pawn: PAWN, x: -207300, y: -38000})
  assert.ok(rn.moved && rn.x !== -207200, 'not the place whose ray started inside something')
  // Inside a big rock, no free place within 8 m: put on the surface a ray from the sky finds above him.
  calls.length = 0; solid = () => true; surface = 5700
  const rr = await tp.teleport({pawn: PAWN, name: 'Zar3leck', x: -207300, y: -38000})
  tps = calls.filter(c => c.fn === 'ActivateTeleporter')
  assert.deepEqual([tps.length, tps[1].parameters.InTeleportationData.Location.Z, rr.corrected, rr.moved, rr.z], [2, 5950, true, false, 5950])
  assert.match(logs.at(-1), /put back on the surface/)
  // Under a platform or a roof, nothing touching him: he stays where he landed, one teleport only, whatever is above.
  calls.length = 0; solid = () => false; surface = 5850
  const under = await tp.teleport({pawn: PAWN, name: 'Zar3leck', x: -207300, y: -38000})
  assert.deepEqual([calls.filter(c => c.fn === 'ActivateTeleporter').length, under.corrected, under.z], [1, false, 5506])
  surface = null; floor = null
  // The game refuses a point inside something solid (the player does not move): one more try 6 m higher, then a clear failure.
  {
    const asked = []; let where = {X: 0, Y: 0, Z: 0}
    const refusing = most => async (o, fn, p) => {
      if (fn === 'ActivateTeleporter') { const L = p.InTeleportationData.Location; asked.push(L.Z); if (L.Z > most) where = {...L}; return {} }
      if (fn === 'K2_GetActorLocation') return {ReturnValue: where}
      return call(o, fn, p)
    }
    const make = most => createTeleport({call: refusing(most), terrain, gate: async () => ({online: true}), sleep: async () => {}, arriveMs: 200})
    const up = await make(5600).teleport({pawn: PAWN, x: -207300, y: -38000})
    assert.deepEqual([asked, up.z, up.corrected], [[5506, 6106], 6106, true], 'second try above what stands there')
    asked.length = 0; where = {X: 0, Y: 0, Z: 0}
    await assert.rejects(make(99999).teleport({pawn: PAWN, x: -207300, y: -38000}), e => e.code === 'teleport_blocked')
    assert.equal(asked.length, 2)
  }
  // Beside a thing (geoscanner…): never at its point, on the ring of 10 m around it.
  calls.length = 0
  const b = tp.beside(-207300, -38000)
  assert.equal(Math.round(Math.hypot(b.x + 207300, b.y + 38000)), 1000)
  const rb = await tp.teleport({pawn: PAWN, name: 'Zar3leck', x: -207300, y: -38000, near: true})
  const loc = calls.filter(c => c.fn === 'ActivateTeleporter').at(-1).parameters.InTeleportationData.Location
  assert.equal(Math.round(Math.hypot(loc.X + 207300, loc.Y + 38000)), 1000, 'landed beside, not inside')
  assert.equal(rb.z, 5506)
  // Dangerous areas (heat, corrosion, infection, deadly walls): never a landing point, the ring widens to 20 or 30 m if needed.
  const HEAT = [{kind: 'heat', circle: [-207300, -38000, 1200]}]
  assert.deepEqual([tp.target(-207300, -38000, null, HEAT).zone, tp.target(-207300, -38000, null, HEAT).danger], ['danger', 'heat'])
  const far = tp.beside(-207300, -38000, null, HEAT)
  assert.equal(Math.round(Math.hypot(far.x + 207300, far.y + 38000)), 2000, 'out of the heat and its margin')
  const WALL = [{kind: 'killbox', box: [0, 0, 26000, 2000, 90]}]
  assert.equal(tp.target(0, 20000, null, WALL).zone, 'danger', 'inside a turned wall')
  assert.equal(tp.target(20000, 0, null, WALL).zone, 'ground', 'beside a turned wall')
  await assert.rejects(tp.teleport({pawn: PAWN, x: -207300, y: -38000, dangers: HEAT}), e => e.code === 'teleport_danger')
  // Refused before any call: cave entrance, sea, reactor interior, outside the map, a path that is not a player, the game offline.
  calls.length = 0
  for (const [x, y, code] of [[1, 0, 'teleport_hole'], [2, 0, 'teleport_outside'], [0, 430000, 'teleport_reactor']]) {
    await assert.rejects(tp.teleport({pawn: PAWN, x, y}), e => e instanceof TeleportError && e.code === code, `${x},${y}`)
  }
  await assert.rejects(tp.teleport({pawn: PAWN, x: 0, y: 0, limit: RING}), e => e.code === 'teleport_limit')
  await assert.rejects(tp.teleport({pawn: PAWN, x: 0, y: 0, near: true, limit: RING}), e => e.code === 'teleport_limit')
  await assert.rejects(tp.teleport({pawn: '/Script/Engine.Default__KismetSystemLibrary', x: 0, y: 0}), e => e.code === 'player_offline')
  online = false
  await assert.rejects(tp.teleport({pawn: PAWN, x: 0, y: 0}), e => e.code === 'game_offline')
  online = true
  assert.equal(calls.length, 0)
  // No teleporter loaded: unavailable, nothing moved.
  devices = []
  await assert.rejects(tp.teleport({pawn: PAWN, x: 0, y: 0}), e => e.code === 'teleport_unavailable')
  assert.ok(!calls.some(c => c.fn === 'ActivateTeleporter'))
  // Inside the Forgotten Engine: the nearest place to stand on the floor asked for, no ray (it would find the roof), nothing too far away.
  devices = [DEV]
  const standing = {floors: {'-1': {z: 5093, points: [[100, 430100]]}, 0: {z: 6293, points: [[0, 430000], [1000, 430000], [3000, 430000, 6500]]}}}
  const ti = createTeleport({call, terrain, standing, gate: async () => ({online}), log: l => logs.push(l), sleep: async () => {}, arriveMs: 200})
  calls.length = 0; surface = 9000
  const ri = await ti.teleport({pawn: PAWN, name: 'Zar3leck', x: 900, y: 430100, floor: 0, limit: RING})
  const at0 = calls.filter(c => c.fn === 'ActivateTeleporter').map(c => c.parameters.InTeleportationData.Location)
  assert.deepEqual([at0, ri.ground, ri.corrected], [[{X: 1000, Y: 430000, Z: 6443}], 6293, false])
  assert.ok(!calls.some(c => /Trace/.test(c.fn)), 'never a ray nor a sphere inside')
  assert.match(logs.at(-1), /inside the Forgotten Engine, floor 0/)
  assert.equal(ti.indoor(0, 3000, 430200).ground, 6500, 'a raised floor keeps its own height')
  assert.equal(ti.indoor(-1, 0, 430000).ground, 5093)
  assert.equal(ti.indoor(1, 0, 430000), null)
  calls.length = 0
  await assert.rejects(ti.teleport({pawn: PAWN, x: 9000, y: 430000, floor: 0}), e => e.code === 'teleport_no_room')
  await assert.rejects(tp.teleport({pawn: PAWN, x: 0, y: 430000, floor: 0}), e => e.code === 'teleport_no_room', 'without the data, refused')
  assert.equal(calls.length, 0)
  // Fell through a floor that was not loaded yet: put back once.
  let first = true
  const falling = createTeleport({call: async (o, fn, p) => { const r = await call(o, fn, p); if (fn === 'K2_GetActorLocation' && first && r.ReturnValue) { first = false; return r } return fn === 'K2_GetActorLocation' ? {ReturnValue: {...r.ReturnValue, Z: 1200}} : r },
    terrain, standing, gate: async () => ({online: true}), sleep: async () => {}, arriveMs: 200})
  calls.length = 0
  assert.equal((await falling.teleport({pawn: PAWN, x: 0, y: 430000, floor: 0})).corrected, true)
  assert.equal(calls.filter(c => c.fn === 'ActivateTeleporter').length, 2)
  // A place refused by the game: the next one 3 m away at least; refused everywhere, or still on the floor above, it is said, never told as done.
  {
    let where = {X: 1000, Y: 430000, Z: 7642}, open = () => false
    const walls = createTeleport({call: async (o, fn, p) => { if (fn === 'ActivateTeleporter') { calls.push({fn, parameters: p}); const l = p.InTeleportationData.Location; if (open(l)) where = {...l, Z: l.Z - 50}; return {} } return fn === 'K2_GetActorLocation' ? {ReturnValue: where} : call(o, fn, p) },
      terrain, standing, gate: async () => ({online: true}), log: l => logs.push(l), sleep: async () => {}, arriveMs: 200}), sent = () => calls.filter(c => c.fn === 'ActivateTeleporter').map(c => c.parameters.InTeleportationData.Location.X)
    calls.length = 0; await assert.rejects(walls.teleport({pawn: PAWN, name: 'Zar3leck', x: 1000, y: 430000, floor: 0}), e => e.code === 'teleport_blocked'); assert.deepEqual(sent(), [1000, 0]); assert.match(logs.at(-1), /was not teleported .* floor 0/)
    calls.length = 0; open = l => l.X === 0; const r2 = await walls.teleport({pawn: PAWN, name: 'Zar3leck', x: 1000, y: 430000, floor: 0}); assert.deepEqual([sent(), r2.x, r2.ground], [[1000, 0], 0, 6293])
  }
  // The data of the product: every floor has places, all inside the reactor; the structures on the horizon have flat, safe ground beside them.
  const assets = path.join(__dirname, '..', '..', 'web', 'assets'), real = loadStanding(path.join(assets, 'data', 'reactor-standing.json'))
  for (const n of ['-1', '0', '1']) {
    const f = real.floors[n]
    assert.ok(f.points.length > 300, `floor ${n}`)
    for (const [x, y, z] of f.points) assert.ok(x > -3000 && x < 24000 && y > 431000 && y < 453000 && (z === undefined || Math.abs(z - f.z) < 400))
  }
  const zones = require(path.join(assets, 'data', 'world-zones.json')), ground = require('../../web/server/terrain.cjs').loadTerrain(path.join(assets, 'terrain'))
  const dangers = [...(zones.heat || []).map(h => ({circle: [h.x, h.y, h.r]})), ...['corrosion', 'killbox'].flatMap(k => (zones[k] || []).map(b => ({box: [b.x, b.y, b.ex, b.ey, b.yaw]}))),
    ...['before', 'after'].flatMap(k => ((zones.corrosionGas || {})[k] || []).map(ring => ({ring})))]
  for (const s of require(path.join(assets, 'data', 'far-structures.json')).structures) {
    const [x, y] = s.land, around = [[0, 0], [300, 0], [-300, 0], [0, 300], [0, -300]].map(([a, b]) => ground.altitude(x + a, y + b))
    assert.equal(ground.zone(x, y), 'ground', s.id)
    assert.ok(Math.max(...around) - Math.min(...around) < 200, `${s.id}: flat`)
    assert.equal(inDanger(dangers, x, y), null, `${s.id}: no danger`)
    assert.ok(!inside(zones.radiationLayers.find(l => l.when === 'after').rings[0], x, y), `${s.id}: beyond the radiation, the option is needed`)
  }
  // The functions that crashed the server are never sent.
  assert.ok(!calls.some(c => /K2_TeleportTo|RespawnPlayerInBase|TeleportTo/.test(c.fn)))
  // Without the ground grid, nothing is possible.
  const none = createTeleport({call, terrain: null})
  assert.equal(none.available(), false)
  await assert.rejects(none.teleport({pawn: PAWN, x: 0, y: 0}), e => e.code === 'teleport_unavailable')
  console.log('teleport: ok')
})().catch(e => { console.error(e); process.exit(1) })
