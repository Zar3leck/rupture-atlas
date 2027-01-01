'use strict'
// Teleportation onto a base of the players built on platforms held by pillars, and beside the Forgotten Engine: the three cases measured
// in the game on 31 December 2026, with a game that has a floor, a ground under it and places that are taken. Run: node tests/run.cjs teleport-base
const assert = require('node:assert/strict'), path = require('node:path')
const {createTeleport} = require('../../web/server/teleport.cjs'), {loadTerrain} = require('../../web/server/terrain.cjs')

const P = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain:PersistentLevel.'
const PAWN = P + 'BP_PlayerCharacter_C_1', PC = P + 'PC_PlayerControllerBase_C_2', DEV = P + 'BP_FE_Teleporter_Device_C_3'
const CORE = {x: -218100, y: -57500}, FLOOR = 4300, GROUND = 3400, LEDGE = 3950
const terrain = {zone: () => 'ground', safeAltitude: () => GROUND, bareAltitude: () => GROUND}

// deck(x, y): whether the platform is there. blocked(p): whether something solid touches that point. refuses(L): the game does not move
// the player there. late: the player is read at his old place for one more reading after a teleportation.
function game({deck = () => true, blocked = () => false, refuses = () => false, late = 0} = {}) {
  const asked = [], logs = []
  let at = {X: 0, Y: 0, Z: 0}, next = null, wait = 0
  const under = (x, y, from) => (deck(x, y) && from > FLOOR ? FLOOR : from > LEDGE ? LEDGE : GROUND)
  const call = async (o, fn, p) => {
    if (fn === 'GetController') return {ReturnValue: PC}
    if (fn === 'GetAllActorsOfClass') return {OutActors: [DEV]}
    if (fn === 'ActivateTeleporter') {
      const L = p.InTeleportationData.Location
      asked.push(L)
      // The first landing, 3 m above the ground of the grid, is under the platform: he stands on a rock there.
      if (!refuses(L)) { next = {X: L.X, Y: L.Y, Z: (L.Z < LEDGE ? LEDGE - 50 : under(L.X, L.Y, L.Z)) + 98}; wait = asked.length > 1 ? late : 0 }
      return {}
    }
    if (fn === 'K2_GetActorLocation') { if (next && wait-- <= 0) { at = next; next = null } return {ReturnValue: at} }
    if (fn === 'SphereTraceSingle') return {ReturnValue: blocked(p.Start, at)}
    const z = under(p.Start.X, p.Start.Y, p.Start.Z)
    return z < p.End.Z ? {ReturnValue: false} : {ReturnValue: true, OutHit: {ImpactPoint: {X: 0, Y: 0, Z: z}, Distance: p.Start.Z - z}}
  }
  const tp = createTeleport({call, terrain, gate: async () => ({online: true}), log: l => logs.push(l), sleep: async () => {}, arriveMs: 2000})
  return {asked, logs, at: () => at, go: o => tp.teleport({pawn: PAWN, ...o})}
}

;(async () => {
  // Cases A and B: beside the core. What touches the player under the platform must never send him to a free place down there.
  for (const height of [4450, 4700]) for (const late of [0, 2]) {
    const g = game({late, blocked: (p, at) => p.Z < FLOOR && at.Z < FLOOR})
    const r = await g.go({...CORE, near: true, height})
    assert.deepEqual([g.asked.length, g.at().Z, r.z, r.lifted, r.moved], [2, FLOOR + 98, FLOOR + 130, true, false], `height ${height}, late ${late}`)
    assert.match(g.logs[0], /on a floor at the height of the thing\. It took 2 attempts, about \d+ s: the first place was under the thing/)
    assert.match(g.logs[1], /the player 44 m, floor at that height: found$/)
  }
  // The floor reached is taken once he stands on it: another floor at the same height, never lower.
  {
    let first = null
    const g = game({blocked: (p, at) => { if (at.Z < FLOOR) return false; first ??= at; return p.X === first.X && p.Y === first.Y }})
    const r = await g.go({...CORE, near: true, height: 4450})
    assert.deepEqual([g.asked.length, r.z, g.at().Z], [3, FLOOR + 130, FLOOR + 98])
    assert.ok(g.asked.slice(1).every(L => L.Z > FLOOR)); assert.match(g.logs[0], /It took 3 attempts/)
  }
  // Everything is taken up there: he stays on the platform, after three floors at most.
  {
    const g = game({blocked: (p, at) => at.Z > FLOOR && Math.hypot(p.X - at.X, p.Y - at.Y) < 1})
    await g.go({...CORE, near: true, height: 4450})
    assert.deepEqual([g.asked.length <= 4, g.at().Z], [true, FLOOR + 98]); assert.match(g.logs[0], /where something solid touches them/)
  }
  // Part of the base only has a platform: the ledge 5 m lower is not preferred to it.
  {
    const g = game({deck: x => x < CORE.x - 800})
    await g.go({...CORE, near: true, height: 4450}); assert.equal(g.at().Z, FLOOR + 98)
  }
  // The game never puts him up there: the place told is the one where he stands.
  {
    const g = game({refuses: L => L.Z > FLOOR}), r = await g.go({...CORE, near: true, height: 4450})
    assert.deepEqual([r.lifted, r.z, g.at().Z], [false, LEDGE - 50 + 98, LEDGE - 50 + 98]); assert.match(g.logs[1], /did not put the player on it/)
  }
  // On a platform, inside something, not beside a thing: the free place 3.5 m lower is not taken.
  {
    const g = game({deck: (x, y) => x === -217192 && y === -57892, blocked: (p, at) => p.X === at.X && p.Y === at.Y})
    await g.go({x: -217192, y: -57892, built: {top: FLOOR}})
    assert.ok(g.asked.every(L => L.Z > FLOOR))
  }
  // Case C: a point of the map over the base. Its platform is known: aimed at, in one attempt. Not known: said in the log.
  {
    const g = game(), r = await g.go({x: -217192, y: -57892, built: {top: FLOOR}})
    assert.deepEqual([g.asked.map(L => L.Z), g.at().Z, r.z], [[FLOOR + 300], FLOOR + 98, FLOOR + 300])
    assert.match(g.logs[0], /3 m above the platform built there/); assert.ok(!/attempts/.test(g.logs[0]))
    const u = game(); await u.go({x: -217192, y: -57892, built: {top: null}})
    assert.equal(u.asked[0].Z, GROUND + 300); assert.match(u.logs[1], /put on the ground under it/)
    const n = game(); await n.go({x: -217192, y: -57892}); assert.equal(n.logs.length, 1)
  }

  // The Forgotten Engine, with the real grids: the place measured in front of its entrance, never the top of its model (428 m).
  const assets = path.join(__dirname, '../../web/assets'), ground = loadTerrain(path.join(assets, 'terrain'))
  const real = createTeleport({call: async () => ({}), terrain: ground})
  assert.ok(ground.safeAltitude(-180748, -138396) - ground.bareAltitude(-180748, -138396) > 30000, 'the measured surface is the top of the engine')
  assert.deepEqual(real.beside(-180748, -138396), {x: -182661, y: -138179, zone: 'ground', ground: 15172, z: 15472})
  const zones = require(path.join(assets, 'data/world-zones.json'))
  for (const when of ['before', 'after']) assert.ok(real.beside(-180748, -138396, zones.radiationLayers.find(l => l.when === when).rings[0]), when)
  // Elsewhere around the engine: a landing point beside a thing stays near the ground, a point of its top is refused.
  for (const [x, y] of [[-179000, -138000], [-181500, -139500], [-183500, -138000]]) {
    const b = real.beside(x, y)
    if (b) assert.ok(b.ground - ground.bareAltitude(b.x, b.y) <= 3000, `${x},${y}`)
  }
  assert.equal(real.target(-180748, -138396).zone, 'roof')
  await assert.rejects(real.teleport({pawn: PAWN, x: -180748, y: -138396}), e => e.code === 'teleport_roof')
  console.log('PASS: on the platforms of a base, never under them; never on the top of the Forgotten Engine')
})().catch(e => { console.error(e); process.exit(1) })
