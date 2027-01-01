'use strict'
// Monsters around the players, live (17 and 23 December 2026, build 27247824): AiFunctionLibrary.GetDebugMassEnemiesData gives, in one
// call, every enemy the game is simulating against someone (an attack up to about 140 m, with or without a body on the server): place,
// type (GameFeature.Ai.Type.Melee.Tier1), health. Quiet monsters far from everybody are not in it: the game does not list them.
// Read only while someone looks at the page (view() within the last WANTED_MS) and a player is online.
const {WORLD, r1} = require('./control.cjs')
const LIB = '/Script/MassAIPrototypeEnemyRuntime.Default__AiFunctionLibrary'
const KINDS = ['Melee', 'Ranged', 'Exploder'], MAX = 400, WANTED_MS = 15000

/** Answer of the game -> [{id, x, y, z, kind, tier, hp}], the living ones only. */
function parseMonsters(data) {
  const out = []
  for (const [id, e] of Object.entries(data && typeof data === 'object' ? data : {})) {
    const p = e && e.Transform && e.Transform.Translation, hp = Number(e && e.HP)
    if (!p || ![p.X, p.Y, p.Z].every(Number.isFinite) || !(hp > 0)) continue
    const [, kind = '', tier = ''] = /Ai\.Type\.([A-Za-z]+)(?:\.Tier(\d))?/.exec((e.EnemyTag && e.EnemyTag.TagName) || '') || []
    out.push({id: String(id).slice(0, 40), x: r1(p.X), y: r1(p.Y), z: r1(p.Z), kind: KINDS.includes(kind) ? kind : 'Other', tier: tier === '' ? null : Number(tier), hp: Math.ceil(hp)})
    if (out.length >= MAX) break
  }
  return out
}

// ctx: control, now, every, game; scope: the running world, or null.
function createMonsters({control, now, every, game, scope}) {
  let list = null, at = 0, readAt = 0, wanted = -Infinity
  async function tick() {
    if (!scope() || !(game().players > 0)) { list = null; return }
    if (now() < at || now() - wanted > WANTED_MS) return
    at = now() + every(2000)
    const r = await control.soft(() => control.call(LIB, 'GetDebugMassEnemiesData', {WorldContext: WORLD}))
    list = r ? parseMonsters(r.ReturnValue) : null
    readAt = now()
  }
  return {
    tick,
    reset() { list = null; at = 0 },
    // null: not read (nobody online, or the game did not answer lately); []: nothing around.
    view() { wanted = now(); return list && now() - readAt < Math.max(10000, every(6000)) ? list : null },
  }
}

module.exports = {createMonsters, parseMonsters}
