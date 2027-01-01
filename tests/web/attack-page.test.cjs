'use strict'
// What the page says of an attack on a base core (attackInfo and the logos of app.js), taken from the page as it is.
// Run: node tests/run.cjs attack-page
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const src = fs.readFileSync(path.join(__dirname, '../../web/public/js/app.js'), 'utf8')
const from = src.indexOf('function attackInfo() {'), to = src.indexOf('// Cores lost to an attack (infection 3', from)
assert.ok(from > 0 && to > from, 'attackInfo is where the test looks for it')
const CORE = {id: 7, x: 1000, y: 2000, level: 2}
const page = {S: {status: null}, gameState: () => 'online', currentCores: () => [CORE], coreById: id => (id === 7 ? CORE : {id, x: null, y: null}),
  nearSaved: (list, x, y) => list.find(c => Math.hypot(c.x - x, c.y - y) < 150) || null}
vm.createContext(page); vm.runInContext(src.slice(from, to) + '\nthis.api = {attackInfo, attackLogo, CORE_LOST_LOGO}', page)
const {attackInfo, attackLogo, CORE_LOST_LOGO} = page.api
const see = status => { page.S.status = status; return attackInfo() }
const hit = [{x: 1010, y: 2000, infection: 1.5}], save = state => ({baseAttack: {state, target: 7, wave: 2, maxWaves: 3}})
const roaming = {src: 'roaming', phase: 'roaming', live: true, core: CORE, x: 1010, y: 2000, integrity: 0.5}, plain = v => JSON.parse(JSON.stringify(v))

// How a core cools after the fire: waiting while it passes, then 20 a second, or 1 a second when overloaded; nothing without heat.
{ const a = src.indexOf('function coreCooling('), b = src.indexOf('function linkCores() {', a); assert.ok(a > 0 && b > a)
  const box = {}; vm.createContext(box); vm.runInContext(src.slice(a, b) + '\nthis.f = coreCooling', box); const f = (...x) => JSON.parse(JSON.stringify(box.f(...x)))
  const hot = {heat: 600, heatAt: 1000}
  assert.equal(f(null, true, null), null); assert.equal(f({infection: 0}, true, null), null)
  assert.deepEqual(f(hot, true, {inProgress: true, stage: 'Fadeout'}), {waiting: true})
  assert.deepEqual([f(hot, true, {inProgress: true, stage: 'Growback'}), f(hot, false, {inProgress: false, stage: 'None'}), f(hot, true, null)], [{until: 601000}, {until: 31000}, {until: 601000}]) }

// Read live: no monolith attack, but aliens on a core.
assert.deepEqual(plain(see({attackLive: {phase: 'none'}, coresLive: hit})), roaming)
assert.equal(see({attackLive: {phase: 'none'}, coresLive: []}), null)
// Not read live: the same aliens are not an attack of the monolith, unless the save has one under way.
for (const attackLive of [undefined, null, {}]) for (const state of [undefined, 'NoAttack', 'CooldownAfterAttack']) assert.deepEqual(plain(see({attackLive, coresLive: hit, world: save(state)})), roaming, String(state))
const real = see({coresLive: hit, world: save('Attack')}); assert.deepEqual([real.phase, real.wave, real.maxWaves, real.src], ['attack', 2, 3, undefined])
assert.equal(see({coresLive: [], world: save('NoAttack')}), null); assert.equal(see({coresLive: [], world: save('ObeliskVisualizationAttackEffect')}).phase, 'obelisk')
// The logo of the monolith is for its attacks only.
const logo = info => path.basename(attackLogo(info))
assert.deepEqual([real, {src: 'live', phase: 'charging'}, {src: 'live', phase: 'attack'}, roaming, {src: 'live', phase: 'lost'}, {src: 'live', phase: 'secured'}].map(logo), ['obelisk.png', 'obelisk.png', 'obelisk.png', 'baseCore.png', 'coreInfected.png', 'coreSecured.png'])
assert.equal(CORE_LOST_LOGO, '/assets/icons/coreInfected.png'); assert.equal(src.split('<img src="${CORE_LOST_LOGO}"').length, 2, 'the band of the lost cores')
const icons = path.join(__dirname, '../../web/assets/icons')
if (fs.existsSync(icons)) for (const f of ['alienSignatures', 'baseCore', 'coreInfected', 'coreSecured', 'obelisk']) assert.ok(fs.existsSync(path.join(icons, f + '.png')), f)

// The alien signatures move as in the game: each bar around its own level, never still, except a full one.
{
  const a = src.indexOf('const SIG_N = '), b = src.indexOf('// The history belongs to one attack', a)
  assert.ok(a > 0 && b > a)
  const p = {}; vm.createContext(p); vm.runInContext(src.slice(a, b) + '\nthis.api = {sigBar, sigMove, sigCut}', p)
  const {sigBar, sigMove, sigCut} = p.api
  for (const level of [0, 0.3, 0.7, 1.2]) for (let n = 0; n < 50; n++) {
    const bar = sigBar(level), cuts = new Set(); let turns = 0, up = bar.up
    for (let i = 0; i < 180; i++) {
      const before = bar.v; sigMove(bar, 1 / 60); cuts.add(sigCut(bar))
      assert.ok(Math.abs(bar.v - before) <= 0.21 / 60 + 1e-9 && Math.abs(bar.v - level) <= 0.1 + 1e-9, 'constant speed, near its level')
      if (bar.up !== up) { turns++; up = bar.up }
    }
    assert.ok(turns >= 2, 'it turns back')
    if (level === 1.2) assert.deepEqual([...cuts], ['0.0'], 'a full bar stands still'); else if (level) assert.ok(cuts.size > 50, 'it never stops moving')
  }
}

// The lost cores, with the real functions of the page. Read live, the list decides, against the save both ways.
{
  const a = src.indexOf('const nearSaved = '), b = src.indexOf('function linkCores() {', a)
  assert.ok(a > 0 && b > a)
  const p = {S: {status: null}, gameState: () => 'online', gameLevel: l => l + 1}
  vm.createContext(p); vm.runInContext(src.slice(a, b) + '\nthis.api = {lostCores, currentCores, attackInfo}', p)
  const lost = status => { p.S.status = status; return plain(p.api.lostCores()).map(c => [c.id, c.x, c.kystes || 0]) }
  const saved = o => ({world: {baseCores: [{id: 7, x: 1000, y: 2000, level: 2, infection: false, infectionLevel: 0, foci: 0, ...o}]}})
  const liveList = (isLost, o) => ({attackLive: {phase: 'none', cores: [{id: 7, x: 1000, y: 2000, level: 2, lost: isLost, upgradingTo: null}], ...o}})
  const hurt = {infection: true, infectionLevel: 3, foci: 3}, near = infection => ({coresLive: [{x: 1000, y: 2000, infection}]})
  // Lost since the save: shown at once, without a number of tumours.
  assert.deepEqual(lost({...saved(), ...liveList(true)}), [[7, 1000, 0]])
  // The save has it lost too: as many tumours as its level in the game.
  assert.deepEqual(lost({...saved(hurt), ...liveList(true)}), [[7, 1000, 3]])
  // Repaired since the save: no longer lost, whatever the save and its tumours say.
  assert.deepEqual(lost({...saved(hurt), ...liveList(false)}), []); assert.deepEqual(lost({...saved({foci: 6}), ...liveList(false)}), [])
  assert.deepEqual([p.api.currentCores()[0].infection, p.api.currentCores()[0].foci], [false, 0])
  // The list outlives a late reading of the attack (phase null), which tells no attack by itself.
  assert.deepEqual(lost({...saved(), ...liveList(true, {phase: null})}), [[7, 1000, 0]]); assert.equal(p.api.attackInfo(), null)
  assert.deepEqual(lost({...saved(hurt), ...liveList(false, {phase: null})}), [])
  // No list: the save, and the infection of the cores near a player.
  for (const attackLive of [null, undefined, {phase: 'none', cores: null}]) {
    assert.deepEqual(lost({...saved(hurt), attackLive}), [[7, 1000, 3]]); assert.deepEqual(lost({...saved(), attackLive}), [])
    assert.deepEqual(lost({...saved(), attackLive, ...near(3)}), [[7, 1000, 0]]); assert.deepEqual(lost({...saved(hurt), attackLive, ...near(3)}), [[7, 1000, 3]], 'once only')
  }
}
console.log('PASS: aliens without a monolith are not announced as its attack')
