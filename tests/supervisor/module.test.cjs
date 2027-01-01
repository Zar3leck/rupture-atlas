'use strict'
// The server module: put beside the game only when asked and on a checked build, taken away otherwise, never touching a file of others;
// its settings checked and written without anything that could run. Run: node tests/run.cjs module
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const M = require('../../supervisor/module.cjs'), C = require('../../web/server/module-settings.cjs')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-module-'))
const list = (d, b = '') => fs.readdirSync(path.join(d, b), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? [b + e.name + '/', ...list(d, b + e.name + '/')] : [b + e.name])).sort()
const game = (n) => { const d = path.join(root, n); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'Game.exe'), 'game'); return d }
const payload = { 'dwmapi.dll': Buffer.from('loader'), 'ue4ss/UE4SS.dll': Buffer.from('core'), 'ue4ss/Mods/RuptureAtlas/Scripts/main.lua': Buffer.from('script') }
const ask = (dir, o) => M.sync({ dir, enabled: true, build: '27247824', payload, config: 'a=1\n', ...o })
try {
  // Off: nothing is written. On: everything, then taken away without a trace.
  const a = game('a'); assert.equal(ask(a, { enabled: false }).state, 'off'); assert.deepEqual(list(a), ['Game.exe'])
  assert.equal(ask(a).state, 'on'); for (const f of Object.keys(payload)) assert.ok(fs.existsSync(path.join(a, f)))
  assert.equal(fs.readFileSync(path.join(a, M.MOD, 'config.txt'), 'utf8'), 'a=1\n')
  for (const f of ['alive', 'module.log']) fs.writeFileSync(path.join(a, M.MOD, f), 'x')
  assert.equal(ask(a).state, 'on', 'again'); assert.equal(ask(a, { enabled: false }).state, 'off'); assert.deepEqual(list(a), ['Game.exe'])
  // An update of the game: off by itself, and taken away.
  ask(a); assert.equal(ask(a, { build: '27999999' }).state, 'build'); assert.deepEqual(list(a), ['Game.exe'])
  // A new version of the module replaces the old one, a file it no longer has goes.
  ask(a); const { 'ue4ss/UE4SS.dll': _, ...less } = payload; assert.equal(ask(a, { payload: { ...less, 'dwmapi.dll': Buffer.from('loader 2') } }).state, 'on')
  assert.equal(fs.readFileSync(path.join(a, 'dwmapi.dll'), 'utf8'), 'loader 2'); assert.ok(!fs.existsSync(path.join(a, 'ue4ss/UE4SS.dll')))
  // A loader that is not ours: refused, untouched. A file of others in our folders stays.
  const b = game('b'); fs.writeFileSync(path.join(b, 'dwmapi.dll'), 'somebody else'); const r = ask(b); assert.deepEqual([r.state, r.file], ['foreign', 'dwmapi.dll']); assert.deepEqual(list(b), ['Game.exe', 'dwmapi.dll'])
  const c = game('c'); ask(c); fs.writeFileSync(path.join(c, 'ue4ss/Mods/other.txt'), 'mine'); fs.writeFileSync(path.join(c, 'ue4ss/UE4SS.dll'), 'changed')
  assert.deepEqual(ask(c, { enabled: false }).kept, ['ue4ss/UE4SS.dll']); assert.deepEqual(list(c).filter((f) => !f.endsWith('/')), [M.MANIFEST, 'Game.exe', 'ue4ss/Mods/other.txt', 'ue4ss/UE4SS.dll'])
  assert.throws(() => ask(game('d'), { payload: { '../out.dll': Buffer.from('x') } }), /outside/); assert.ok(!fs.existsSync(path.join(root, 'out.dll')))

  // The lock: a crash at the start, or two in a day, turns it off for good on these files; no setting brings it back, other files do.
  const S = require('../../web/server/settings.cjs'), T = 1_800_000_000_000, MIN = 60000
  const data = (n) => { const r = path.join(root, n); fs.mkdirSync(path.join(r, M.PROGRAM), { recursive: true }); return r }
  const go = (r, now, o) => M.prepare({ root: r, dir: '.', build: '27247824', settings: { enabled: true }, config: 'a=1\n', payload, now, ...o })
  const e = data('e'); assert.equal(M.crashed({ root: e, now: T }), false, 'never prepared'); assert.equal(go(e, T).state, 'on'); assert.equal(M.view({ root: e, dir: '.', now: T }).locked, false)
  assert.equal(M.crashed({ root: e, now: T + MIN }), true); assert.deepEqual([M.view({ root: e, dir: '.' }).state, M.view({ root: e, dir: '.' }).locked, M.view({ root: e, dir: '.' }).reason], ['blocked', true, 'start'])
  assert.equal(go(e, T + 2 * MIN).state, 'blocked'); assert.deepEqual(list(path.join(e, M.PROGRAM)), [], 'taken away'); assert.equal(M.crashed({ root: e, now: T + 3 * MIN }), false, 'a crash without it does not count')
  assert.equal(go(e, T + 4 * MIN, { settings: { enabled: false } }).state, 'off'); assert.equal(M.view({ root: e, dir: '.' }).locked, true); assert.equal(go(e, T + 9e9).state, 'blocked', 'time does not lift it')
  assert.equal(go(e, T + 9e9, { payload: { ...payload, 'ue4ss/Mods/RuptureAtlas/Scripts/main.lua': Buffer.from('fixed') } }).state, 'on', 'an update does')
  const f = data('f'); go(f, T); assert.equal(M.crashed({ root: f, now: T + 60 * MIN }), false, 'one crash long after the start'); go(f, T + 61 * MIN); assert.equal(M.crashed({ root: f, now: T + 200 * MIN }), true); assert.equal(M.view({ root: f, dir: '.' }).reason, 'repeated')
  const g = data('g'); go(g, T); M.crashed({ root: g, now: T + 60 * MIN }); go(g, T + 30 * 60 * MIN); assert.equal(M.crashed({ root: g, now: T + 31 * 60 * MIN }), false, 'more than a day apart')
  const h = data('h'); assert.equal(go(h, T, { build: '1' }).state, 'build'); assert.equal(M.view({ root: h, dir: '.' }).locked, true)

  // The chat: what the module wrote, damaged lines left out; messages left one by one; all gone at the next start.
  const own = path.join(g, M.PROGRAM, M.MOD); fs.writeFileSync(path.join(own, 'chat.txt'), '1800000000\tNova\tbonjour à tous\r\nbroken\n\t\t\n1800000005\tÉlan\ta\tb\n')
  assert.deepEqual(M.readChat({ root: g, dir: '.' }), [{ at: 1800000000000, name: 'Nova', text: 'bonjour à tous' }, { at: 1800000005000, name: 'Élan', text: 'a b' }]); assert.deepEqual(M.readChat({ root: h, dir: '.' }), [])
  M.leaveMessage({ root: g, dir: '.', seq: 1, name: 'Nova (web)', text: 'salut' }); assert.equal(fs.readFileSync(path.join(own, 'say-1.txt'), 'utf8'), 'Nova (web)\nsalut\n')
  go(g, T + 40 * 60 * MIN); assert.deepEqual(fs.readdirSync(own).sort(), ['Scripts', 'config.txt'])

  // The levels: whole and recent, or nothing; what is not a level is left out.
  const sk = path.join(own, 'skills.txt'), read = (o = {}) => M.readSkills({ root: g, dir: '.', ...o })
  assert.equal(read(), null); fs.writeFileSync(sk, 'BP_Player_C_7\t0:37:120\t1:50:0\t9:1:1\tx\r\nbad name\t0:1:1\r\nend\r\n')
  assert.deepEqual({ ...read() }, { BP_Player_C_7: [{ skill: 'Movement', level: 37, experience: 120 }, { skill: 'Combat', level: 50, experience: 0 }] })
  assert.equal(read({ now: Date.now() + 20000 }), null, 'too old'); fs.writeFileSync(sk, 'BP_Player_C_7\t0:37'); assert.equal(read(), null, 'being written')
  go(g, T + 40.5 * 60 * MIN); assert.deepEqual(fs.readdirSync(own).sort(), ['Scripts', 'config.txt'])

  // Commands: taken once, in order, the damaged ones dropped; an answer for one player.
  fs.writeFileSync(path.join(own, 'cmd-10.txt'), '7\n76561198000000002\nkey\nNova\n/wave\n-1\n'); fs.writeFileSync(path.join(own, 'cmd-2.txt'), '7\r\n\r\n\r\nNova\r\n/help\r\n?\r\n'); fs.writeFileSync(path.join(own, 'cmd-3.txt'), 'x\n'); fs.writeFileSync(path.join(own, 'cmd-4.txt.tmp'), '7')
  assert.deepEqual(M.takeCommands({ root: g, dir: '.' }), [{ player: 7, steamId: '', key: '', name: 'Nova', text: '/help', wave: null }, { player: 7, steamId: '76561198000000002', key: 'key', name: 'Nova', text: '/wave', wave: -1 }]); assert.deepEqual(M.takeCommands({ root: g, dir: '.' }), [])
  M.leaveMove({ root: g, dir: '.', seq: 1, pawn: 'BP_PlayerCharacter_C_12', x: 1, y: -2, z: 3 }); assert.equal(fs.readFileSync(path.join(own, 'go-1.txt'), 'utf8'), 'BP_PlayerCharacter_C_12\n1\n-2\n3\n')
  M.leaveReply({ root: g, dir: '.', seq: 1, player: 7, color: 'cyan', text: 'ok' }); assert.equal(fs.readFileSync(path.join(own, 'reply-1.txt'), 'utf8'), '7\ncyan\nok\n'); go(g, T + 41 * 60 * MIN); assert.deepEqual(fs.readdirSync(own).sort(), ['Scripts', 'config.txt'])

  // Kept in the settings of the interface: on by default, also for a file written before the module existed.
  const st = data('s'); fs.mkdirSync(path.join(st, 'Web')); fs.writeFileSync(path.join(st, 'Web/settings.json'), '{"version":1}'); const store = S.createStore(st, {}); assert.equal(store.get().module.enabled, true)
  assert.equal(store.updateModule({ enabled: 'no' }), null); assert.equal(store.updateModule({ enabled: false, chat: 'admins' }).chat, 'admins'); assert.deepEqual([S.load(st, {}).settings.module.enabled, S.load(st, {}).settings.module.chat], [false, 'admins'])

  // Settings: on by default; a wrong or unknown value refuses the whole change; a damaged file keeps what is right.
  const s = C.defaults(); assert.equal(s.enabled, true)
  for (const bad of [null, [], { enabled: 1 }, { nope: true }, { chat: 'everybody' }, { language: 'xx' }, { language: '__proto__' }, { signature: '' }, { signature: 'a\nb=1' }, { signature: '<Player_1>' }, { signature: 'x'.repeat(33) },
    { wave: { minutes: [] } }, { wave: { minutes: [3] } }, { wave: { minutes: [5, 5] } }, { wave: { color: 'red' } }, { wave: null }, { arrival: false, wave: { nope: 1 } }]) assert.equal(C.change(s, bad), null, JSON.stringify(bad))
  assert.deepEqual(C.change(s, { wave: { minutes: [1, 30] } }).wave.minutes, [30, 1]); assert.deepEqual(s, C.defaults(), 'the settings given are left as they are')
  const l = C.load({ enabled: false, language: 'xx', signature: 'Nova', wave: { on: false, color: 'nope' }, other: 1 }); assert.deepEqual([l.enabled, l.language, l.signature, l.wave], [false, 'en', 'Nova', { ...s.wave, on: false }])
  assert.deepEqual(C.load('x'), s)
  const fr = C.render(C.change(s, { language: 'fr', signature: 'Éden' }), { restartAt: 1800000000 }); assert.match(fr, /^signature=Éden\narrival=on\nchat=on\ncommands=on\nwave\.color=orange\nwave\.10=Annonce de la prochaine vague dans 10\sminutes\n/); assert.match(fr, /restart\.at=1800000000\n/); assert.match(fr, /dans 1\sminute\n/)
  assert.ok(!/restart/.test(C.render(s)), 'no restart planned, none told'); assert.ok(!/wave/.test(C.render(C.change(s, { wave: { on: false } }))))
  for (const language of C.LANGUAGES) for (const line of C.render({ ...s, language }, { restartAt: 1 }).trimEnd().split('\n')) { assert.match(line, /^[\w.]+=[^\r\n<>{}]+$/); }
  assert.equal(C.LANGUAGES.length, 12)
  console.log('PASS: the server module is tied to a checked build, locks itself after a crash, and leaves nothing behind')
} finally { fs.rmSync(root, { recursive: true, force: true }) }
