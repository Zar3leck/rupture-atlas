'use strict'
// Highest value of the shield, calories and hydration read by getall (live/maxima.cjs). Run: node tests/run.cjs live-maxima
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const {createMaxima, maximumOf} = require('../../web/server/live/maxima.cjs')
const {createControl} = require('../../web/server/live/control.cjs')

const LEVEL = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain:PersistentLevel.', P1 = LEVEL + 'BP_PlayerCharacter_C_21', P2 = LEVEL + 'BP_PlayerCharacter_C_2'
const line = (n, name, owner, base, now) => `[2026.12.31-11.40.00:000][  1]${n}) Cr${name}AttributeSet ${owner}.${name}Attributes.Max${name} = (BaseValue=${base}.000000,CurrentValue=${now}.000000)\r\n`
// The line of the character asked for, its CurrentValue; two characters whose names begin alike are not mixed up.
const both = line(0, 'Shield', P1, 50, 70) + line(1, 'Shield', P2, 50, 50)
assert.deepEqual([maximumOf(both, 'Shield', P1), maximumOf(both, 'Shield', P2), maximumOf(both, 'Shield', LEVEL + 'BP_PlayerCharacter_C_3'), maximumOf(both, 'Calories', P1), maximumOf('', 'Shield', P1)], [70, 50, null, null, null])
assert.equal(maximumOf(`0) CrShieldAttributeSet ${P1}.ShieldAttributes.MaxShield = (BaseValue=50.0`, 'Shield', P1), null, 'a line cut short')

;(async () => {
  let clock = 1000, off = false, reads = [], values = {Shield: [70, 50], Calories: [180, 120], Hydration: [180, 120]}
  const control = {log: 'game.log', soft: async f => { try { return await f() } catch { return null } }, getallText: async (cls, prop) => {
    reads.push(cls + ' ' + prop); if (off) throw Error('console off')
    const name = prop.slice(3); return line(0, name, P1, 100, values[name][0]) + line(1, name, P2, 100, values[name][1])
  }}
  const m = createMaxima({control, now: () => clock, every: ms => ms, game: () => ({players: 2}), scope: () => JSON.stringify(['W', 'S'])})
  const a = {id: 'a', pawn: P1}, b = {id: 'b', pawn: P2}, see = p => m.view(p, 'W', 'S')
  await m.tick(); assert.equal(reads.length, 0, 'nobody is looked at')
  assert.deepEqual([see(a), see(b)], [{}, {}])
  await m.tick(); assert.deepEqual(reads, ['CrShieldAttributeSet MaxShield'], 'one attribute a turn')
  assert.deepEqual([see(a), see(b)], [{shield: 70}, {shield: 50}], 'one command for everybody')
  await m.tick(); await m.tick(); assert.deepEqual([see(a), see(b)], [{shield: 70, calories: 180, hydration: 180}, {shield: 50, calories: 120, hydration: 120}])
  await m.tick(); assert.equal(reads.length, 3); clock += 8000; see(a); await m.tick(); assert.equal(reads.length, 4)
  // Changed from the interface: what was read is forgotten and read again at once, for that player.
  values.Shield[0] = 90; m.again('a', ['shield']); m.again('nobody', ['shield']); assert.deepEqual(see(a), {calories: 180, hydration: 180}); clock += 10; await m.tick(); assert.equal(see(a).shield, 90)
  m.again('a', ['shield'], 65); assert.equal(see(a).shield, 65, 'the value just read is shown'); await m.tick(); assert.equal(see(a).shield, 90)
  assert.deepEqual([await m.one(a, 'shield'), await m.one(b, 'calories'), await m.one(a, 'health')], [90, 120, null])
  // Console commands off: nothing is said after a while, and the game is asked once a minute at most.
  off = true; reads = []; for (let i = 0; i < 15; i++) { clock += 3000; see(a); await m.tick() }
  assert.deepEqual(see(a), {}); assert.equal(reads.length, 3); assert.equal(await m.one(a, 'shield'), null)
  assert.deepEqual(m.view(a, 'W', 'T'), {}); assert.deepEqual(m.view({id: 'a', pawn: P2}, 'W', 'S'), {}, 'another character')
  const none = createMaxima({control: {...control, log: null}, now: () => clock, every: ms => ms, game: () => ({players: 1}), scope: () => JSON.stringify(['W', 'S'])}); reads = []
  none.view(a, 'W', 'S'); await none.tick(); assert.deepEqual([reads.length, await none.one(a, 'shield')], [0, null])

  // Through the real console reader: the fixed command, its answer in the log of the game.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-maxima-')), log = path.join(dir, 'game.log'); fs.writeFileSync(log, '')
  try {
    const real = createControl({gameLogFile: log, getallStepMs: 5, fetchImpl: async (u, o) => { const {parameters} = JSON.parse(o.body); assert.equal(parameters.Command, 'getall CrShieldAttributeSet MaxShield'); fs.appendFileSync(log, both); return {ok: true, text: async () => '{}'} }})
    assert.equal(maximumOf(await real.getallText('CrShieldAttributeSet', 'MaxShield'), 'Shield', P1), 70)
    // The cycle and a gauge read again after a change ask for the same thing at the same time: each one has its answer, the second one
    // what the game says after the change. Something else read meanwhile does not wait.
    let shield = 70; const sent = [], game = createControl({gameLogFile: log, getallStepMs: 20, fetchImpl: async (u, o) => {
      const [, cls, prop] = JSON.parse(o.body).parameters.Command.split(' '); sent.push(prop)
      fs.appendFileSync(log, `[2026.12.31-12.00.00:000][  1]0) ${cls} ${P1}.X.${prop} = (BaseValue=100.000000,CurrentValue=${prop === 'MaxShield' ? shield : 120}.000000)\n`); return {ok: true, text: async () => '{}'} }})
    const value = (text, name) => maximumOf(text, name, P1), first = game.getallText('CrShieldAttributeSet', 'MaxShield'); await new Promise(r => setTimeout(r, 5)); shield = 50
    const again = game.getallText('CrShieldAttributeSet', 'MaxShield'), lines = game.getall('CrShieldAttributeSet', 'MaxShield'), other = game.getallText('CrCaloriesAttributeSet', 'MaxCalories')
    let early = true; first.then(() => { early = false }); await new Promise(r => setTimeout(r, 5)); assert.ok(early); assert.deepEqual(sent, ['MaxShield', 'MaxCalories'], 'only the same reading waits')
    assert.deepEqual([value(await first, 'Shield'), value(await again, 'Shield'), value(await other, 'Calories'), (await lines).length], [70, 50, 120, 1])
    await assert.rejects(real.getallText('CrHealthAttributeSet', 'MaxHealth'), /not one of the fixed reads/, 'it lists every monster: never read')
  } finally { fs.rmSync(dir, {recursive: true, force: true}) }
  console.log('PASS: maximum of the shield, calories and hydration read in the running game')
})().catch(e => { console.error(e); process.exit(1) })
