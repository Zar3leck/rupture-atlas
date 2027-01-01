'use strict'
// Reading of a character: the person themselves gets everything; the others, who look at the card of that player, the gauges and the
// passing states (toxicity, radiation, corrosion, infection, drain), read once for everybody (live/hazards.cjs).
const assert = require('node:assert/strict')
const {createCharacter} = require('../../web/server/live/character.cjs'), {createHazards, hazardOf} = require('../../web/server/live/hazards.cjs')

let clock = 1000, calls = []
const control = {log: true, soft: async fn => { try { return await fn() } catch { return null } },
  call: async (path, name) => { calls.push(name); return {ReturnValue: /^Get(Max)?Health/.test(name) ? 100 : 'None'} },
  read: async (path, name) => { calls.push(name); return {} }, getall: async cls => { calls.push(cls); return [] }}
control.getallText = async (cls, prop) => { calls.push(cls + ' ' + prop); return '' }
const make = () => {
  const ctx = {control, now: () => clock, every: ms => ms, game: () => ({players: 1}), scope: () => JSON.stringify(['W', 'S'])}, hazards = createHazards(ctx), c = createCharacter({...ctx, hazards})
  return {...c, gauges: c.tick, tick: async () => { await c.tick(); await hazards.tick() }}
}
const player = {id: 'a', pawn: 'P', state: 'PS'}

;(async () => {
  const c = make()
  assert.equal(c.view(player, 'W', 'S', true), null)
  await c.tick()
  assert.deepEqual(c.view(player, 'W', 'S', true), {vitals: {health: [100, 100]}})
  assert.ok(!calls.some(n => /Weapon|Controller|Death/.test(n)), 'gauges and passing states alone: ' + calls)
  // Every 5 s while someone looks, then no more.
  calls = []; clock += 3000; await c.tick(); assert.equal(calls.length, 0)
  clock += 2000; await c.tick(); assert.ok(calls.length > 0 && !calls.some(n => /AttributeSet|Drain/.test(n)), 'the passing states of the others every 8 s'); clock += 3000; calls = []; await c.tick(); assert.equal(calls.filter(n => /AttributeSet/.test(n)).length, 4)
  calls = []; clock += 21000; await c.tick(); assert.equal(calls.length, 0)
  // The person opens the interface: everything is read at once, even just after a light reading.
  c.view(player, 'W', 'S', true); await c.tick(); calls = []
  c.view(player, 'W', 'S'); await c.tick()
  assert.ok(calls.includes('GetEquippedWeaponItemDataBase'))
  assert.deepEqual(Object.keys(c.view(player, 'W', 'S', true)), ['vitals'], 'the others still get the gauges alone')
  // A long turn does not make the hazards vanish; much later they are no longer said.
  const call = control.call
  control.call = async (path, name) => name === 'GetDrain' ? {ReturnValue: 12} : call(path, name)
  const drain = make()
  drain.view(player, 'W', 'S'); await drain.tick()
  const own = drain.view(player, 'W', 'S').vitals, extra = Object.keys(own).filter(k => k !== 'health')
  assert.ok(extra.length, 'a hazard was read: ' + JSON.stringify(own))
  clock += 15000; assert.ok(extra.every(k => k in drain.view(player, 'W', 'S').vitals), 'still there after a long turn')
  clock += 6000; assert.ok(!extra.some(k => k in (drain.view(player, 'W', 'S')?.vitals || {})), 'too old')
  // A gauge changed from the interface is shown at once; one that was never read is not added.
  drain.view(player, 'W', 'S'); await drain.tick(); drain.told(player.id, 'health', 125); drain.told(player.id, 'shield', 5); drain.told('nobody', 'health', 1)
  const told = drain.view(player, 'W', 'S').vitals; assert.deepEqual([told.health, told.shield], [[125, 100], undefined])
  control.call = call
  // Six people online: nobody waits for more than two turns, and a value read once is kept when the next turns are long.
  const crowd = make(), all = Array.from({length: 6}, (_, i) => ({id: 'p' + i, pawn: 'P' + i, state: 'S' + i})), seen = () => all.filter(p => crowd.view(p, 'W', 'S', true)).length
  assert.equal(seen(), 0)
  await crowd.tick(); assert.equal(seen(), 4)
  await crowd.tick(); assert.equal(seen(), 6)
  clock += 19000; assert.equal(seen(), 6); clock += 19000; assert.equal(seen(), 6, 'not back to the save after 20 s')
  clock += 19000; seen(); clock += 19000; assert.equal(seen(), 0, 'too old: no longer said to be live')
  // The toxicity given to somebody else (31 December 2026: it showed on one's own page only): one command for everybody, the same value on
  // the light reading and on the full one, and no attribute set of another character taken for theirs.
  const L = '/Game/Main.Main:PersistentLevel.BP_PlayerCharacter_C_', A = {id: 'a', pawn: L + '1', state: L + 'S1'}, B = {id: 'b', pawn: L + '2', state: L + 'S2'}, C = {id: 'c', pawn: L + '21', state: L + 'S21'}
  const line = (owner, name, v) => `[1]0) Cr${name}AttributeSet ${owner}.${name}Attributes.Current${name} = (BaseValue=0.000000,CurrentValue=${v})\r\n`
  let toxic = 40, off = false
  control.getallText = async (cls, prop) => { calls.push(cls + ' ' + prop); if (off) throw Error('console off'); const name = prop.slice(7); return name === 'Toxicity' ? line(B.pawn, name, toxic) + line(A.pawn, name, 0) + line(C.pawn, name, 7) : name === 'Radiation' ? line(B.state, name, 0.17) : '' }
  assert.deepEqual([hazardOf(line(B.pawn, 'Toxicity', 5) + line(C.pawn, 'Toxicity', 7), 'Toxicity', [B.pawn, B.state]), hazardOf('', 'Toxicity', [B.pawn]), hazardOf(line(B.pawn, 'Toxicity', 5).repeat(2), 'Toxicity', [B.pawn])], [5, null, null])
  const online = make(), look = p => online.view(p, 'W', 'S', true)?.vitals; for (const p of [A, B, C]) look(p)
  calls = []; await online.tick(); assert.deepEqual([look(A).toxicity, look(B).toxicity, look(C).toxicity, look(B).radiation, look(A).radiation], [[0], [40], [7], [0.17], undefined])
  assert.equal(calls.filter(n => n === 'CrToxicityAttributeSet CurrentToxicity').length, 1, 'once for the three players')
  assert.deepEqual(online.view(B, 'W', 'S').vitals.toxicity, [40], 'the same on their own page')
  online.told('b', 'toxicity', 60); online.told('nobody', 'toxicity', 1); assert.deepEqual(look(B).toxicity, [60], 'changed from the interface: at once'); toxic = 60; clock += 3000; await online.tick(); assert.deepEqual(look(B).toxicity, [60])
  // No answer: the last value is kept a while, then nothing is said, and the game is not asked at every turn.
  off = true; calls = []; for (let i = 0; i < 6; i++) { clock += 3000; for (const p of [A, B, C]) look(p); await online.tick() }
  assert.equal(calls.filter(n => /AttributeSet/.test(n)).length, 4); clock += 3000; assert.equal(look(B).toxicity, undefined)
  // Console commands off: only what the game gives by its functions.
  off = false; control.log = null; const mute = make(); mute.view(B, 'W', 'S', true); calls = []; await mute.tick(); assert.ok(calls.includes('GetDrain') && !calls.some(n => /AttributeSet/.test(n))); control.log = true
  console.log('PASS: full reading for oneself, gauges and passing states for the others')
})().catch(e => { console.error(e); process.exit(1) })
