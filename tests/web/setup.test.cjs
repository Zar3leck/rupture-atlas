'use strict';
// First setup, upload of a save and administrator password, through the real HTTP layer.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { createApi } = require('../../web/server/api.cjs');
const { createHandler } = require('../../web/server/http.cjs');
const { createSessions, createLimiter, createProxyInfo, COOKIE } = require('../../web/server/sessions.cjs');
const { createStore } = require('../../web/server/settings.cjs');
const { createMockSupervisor } = require('../../web/server/supervisor-client.cjs');
const { progressOf, generatePassword } = require('../../web/server/setup.cjs');

const MAIN = '76561198000000001'; const PLAYER = '76561198000000002'; const ADM = '76561198000000004';
const settingsGame = { difficulty: 1 };
const world = { itemData: { GameStateData: {} }, level: 'ChimeraMain', worldTimeSeconds: 7.5, timestamp: '20261212220910', gameVersion: { major: 0, minor: 4, pATCH: 1 }, customGameSettings: settingsGame };
const sav = () => { const t = Buffer.from(JSON.stringify(world)); const h = Buffer.alloc(4); h.writeUInt32LE(t.length); return Buffer.concat([h, zlib.deflateSync(t)]); };
const met = (over = {}) => Buffer.from(JSON.stringify({ timestamp: '20261212220910', worldTimeSeconds: 7.5, gameVersion: { major: 0, minor: 4, pATCH: 1 }, customGameSettings: settingsGame, ...over }));

(async () => {
  // Pure helpers.
  assert.deepEqual(progressOf(['x', '2026-12-15 10:37:29 | Steam   | Downloading  ━━━━━┄┄┄  26 %  5.5 GiB of 20.7 GiB']), { phase: 'downloading', percent: 26, done: '5.5 GiB', total: '20.7 GiB' });
  assert.equal(progressOf(['nothing here']), null);
  const pw = generatePassword();
  assert.match(pw, /^[A-HJ-NP-Za-km-z2-9]{20}$/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-setup-api-'));
  const pub = path.join(dir, 'public'); fs.mkdirSync(pub); fs.writeFileSync(path.join(pub, 'index.html'), 'shell');
  const settings = createStore(dir, {});
  settings.addAdmin(ADM);
  const sessions = createSessions({ dir });
  const calls = [];
  const sup = { game: 'preparing', problem: null };
  const supervisor = createMockSupervisor({
    status: () => ({ ok: true, game: sup.game, problem: sup.problem, players: 0, world: '' }),
    log: { ok: true, lines: ['2026-12-15 10:37:29 | Steam   | Downloading  ━━━  26 %  5.5 GiB of 20.7 GiB'] },
    setup: (args) => { calls.push(['setup', args]); fs.writeFileSync(path.join(dir, 'Password.json'), '{}'); sup.game = 'loading'; return { ok: true }; },
    worlds: { ok: true, worlds: [{ name: 'Home' }] },
    'import-world': (args) => { calls.push(['import-world', args]); return { ok: true, world: args.name }; },
    password: (args) => { calls.push(['password', args]); return { ok: true }; },
  });
  const api = createApi({
    settings, sessions, steam: { origin: () => null }, supervisor, save: { load: async () => null, fogTiles: () => null },
    live: { pointsOfInterest: async () => [], players: async () => [] }, knownPlayerIds: () => [PLAYER], adminSteamId: MAIN,
    proxy: createProxyInfo(() => []), limiter: createLimiter({ max: 1000 }), log: () => {}, serverFiles: dir, trackMs: 0,
    joinPasswordFile: path.join(dir, 'Web', 'join-password'),
  });
  const server = http.createServer(createHandler({ publicDir: pub, assetsDir: pub, api }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const as = (id) => `${COOKIE}=${sessions.create({ steamId: id, name: 'x' })}`;
  async function call(method, p, cookie, body, type) {
    const headers = { cookie };
    if (method !== 'GET') { headers['X-Requested-With'] = 'sr-web'; headers.Origin = origin; }
    let payload;
    if (body !== undefined) { payload = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)); headers['Content-Type'] = type || 'application/json'; }
    const res = await fetch(origin + p, { method, headers, body: payload });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json };
  }
  try {
    const main = as(MAIN); const player = as(PLAYER); let adm = as(ADM);
    // Locked while the first setup is pending: only the main administrator gets in.
    assert.equal((await call('GET', '/api/session', main)).json.setup, true);
    assert.equal((await call('GET', '/api/status', player)).status, 401, 'a player waits for the setup');
    assert.equal((await call('GET', '/api/status', adm)).status, 401, 'an added administrator too');
    // Download progress for the wizard.
    const s1 = await call('GET', '/api/setup', main);
    assert.equal(s1.json.needed, true); assert.equal(s1.json.game, 'preparing'); assert.equal(s1.json.progress.percent, 26);
    // Upload of a save: raw bytes only, checked as a pair, a typed refusal for mismatched files.
    const id = 'abcdefABCDEF1234';
    assert.equal((await call('PUT', `/api/import/${id}/sav`, main, sav(), 'application/json')).status, 415);
    assert.equal((await call('PUT', `/api/import/${id}/sav`, main, sav(), 'application/octet-stream')).status, 200);
    assert.equal((await call('POST', `/api/import/${id}/check`, main, {})).json.error, 'files_missing');
    assert.equal((await call('PUT', `/api/import/${id}/met`, main, met({ timestamp: '20261201000000' }), 'application/octet-stream')).status, 200);
    const bad = await call('POST', `/api/import/${id}/check`, main, {});
    assert.equal(bad.status, 422); assert.equal(bad.json.error, 'pair-mismatch'); assert.equal(bad.json.metSavedAt, '2026-12-01T00:00:00');
    await call('PUT', `/api/import/${id}/met`, main, met(), 'application/octet-stream');
    const good = await call('POST', `/api/import/${id}/check`, main, {});
    assert.equal(good.status, 200); assert.equal(good.json.summary.gameVersion, '0.4.1');
    assert.equal((await call('PUT', '/api/import/short/sav', main, sav(), 'application/octet-stream')).status, 404, 'identifiers of 12 to 32 letters and digits only');
    // A large save goes through (above the 64 KiB of ordinary requests).
    assert.equal((await call('PUT', '/api/import/bigbigbigbig1/sav', main, Buffer.alloc(300 * 1024, 1), 'application/octet-stream')).status, 200);
    // End of the setup: refused while the game downloads, then the world starts with the imported save.
    sup.game = 'setup';
    assert.equal((await call('POST', '/api/setup/finish', main, { world: 'Home', mode: 'import', importId: id, join: { required: true, password: 'é' } })).json.error, 'bad_password');
    const done = await call('POST', '/api/setup/finish', main, { world: 'Home', mode: 'import', importId: id, settings:{bDisableBuildingCosts:true}, join: { required: true, password: 'join-me' } });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    const [cmd, args] = calls.find((c) => c[0] === 'setup');
    assert.equal(cmd, 'setup'); assert.equal(args.player, 'join-me'); assert.equal(args.import, `Web/import-${id}`); assert.match(args.admin, /^[A-Za-z0-9]{20}$/);
    assert.equal(args.settings, undefined, 'import uses the original settings of the save');
    assert.equal(settings.get().server.world, 'Home'); assert.equal(settings.get().server.joinPassword, 'required');
    assert.equal((await call('POST', '/api/setup/finish', main, { world: 'Home', mode: 'new', join: { required: false } })).json.error, 'setup_done');
    // Unlocked: the player signs in; the administrator password is shown to the main administrator only.
    // A session refused during the setup was closed: the player signs in again.
    const again = as(PLAYER); adm = as(ADM);
    assert.equal((await call('GET', '/api/status', again)).status, 200);
    const shown = await call('GET', '/api/admin/admin-password', main);
    assert.equal(shown.json.available, true); assert.equal(shown.json.value, args.admin);
    assert.equal((await call('GET', '/api/admin/admin-password', adm)).json.error, 'main_admin_only');
    assert.equal((await call('GET', '/api/admin/admin-password', again)).status, 403);
    assert.equal(fs.statSync(path.join(dir, 'Web', 'admin-password')).mode & 0o777 & (process.platform === 'win32' ? 0 : 0o077), 0, 'mode 600');
    const regenerated = await call('POST', '/api/admin/admin-password', main, {});
    assert.equal(regenerated.json.restartNeeded, true); assert.notEqual(regenerated.json.value, args.admin);
    assert.deepEqual(calls.at(-1), ['password', { kind: 'admin', value: regenerated.json.value }]);
    const state = (await call('GET', '/api/admin/passwords', adm)).json;
    assert.deepEqual(state, { admin: true, player: false, joinRequired: true, adminViewable: true });
    // A join password put aside while the server was open is still there for the page: the next start takes it back.
    const aside = path.join(dir, 'Backups', 'Settings', '2027-01-01_13-28-17-abcdef'); fs.mkdirSync(aside, { recursive: true });
    fs.writeFileSync(path.join(aside, 'PlayerPassword.json'), 'not a password of the game');
    assert.equal((await call('GET', '/api/admin/passwords', adm)).json.player, false);
    fs.writeFileSync(path.join(aside, 'PlayerPassword.json'), [...require('../../supervisor/passwords.cjs').passwords({ PLAYER_PASSWORD: 'for-this-test' }).values()][0]);
    assert.equal((await call('GET', '/api/admin/passwords', adm)).json.player, true);
    fs.rmSync(path.join(dir, 'Backups'), { recursive: true });
    // Later, a save sent from the administration becomes a new world, never over an existing one.
    const id2 = 'secondSave123456';
    await call('PUT', `/api/import/${id2}/sav`, adm, sav(), 'application/octet-stream');
    await call('PUT', `/api/import/${id2}/met`, adm, met(), 'application/octet-stream');
    assert.equal((await call('POST', '/api/admin/import', adm, { world: 'Home', importId: id2 })).json.error, 'world_exists');
    const imported = await call('POST', '/api/admin/import', adm, { world: 'Second', importId: id2 });
    assert.equal(imported.json.world, 'Second'); assert.equal(settings.get().server.world, 'Home');
    assert.deepEqual(calls.at(-1), ['import-world', { name: 'Second', import: `Web/import-${id2}` }]);
    assert.equal((await call('DELETE', `/api/import/${id2}`, adm)).status, 200);
    assert.ok(!fs.existsSync(path.join(dir, 'Web', `import-${id2}`)));

    // A configured password alone does not unlock a first custom world that is still being created.
    const marker = path.join(dir, '.sr-setup-pending');
    fs.writeFileSync(marker, 'custom');
    sup.game = 'setup';
    assert.equal((await call('GET', '/api/session', main)).json.setup,true);
    const defaults = (await call('GET', '/api/setup/world-defaults', main)).json;
    assert.equal(defaults.settings.bDisableBuildingCosts,false);
    assert.equal(defaults.schema.length,21);
    const first = await call('POST', '/api/setup/finish', main, {world:'Custom', mode:'new',
      settings:{bDisableBuildingCosts:true}, join:{required:false}});
    assert.equal(first.status,200);
    assert.equal(calls.at(-1)[1].name,'Custom');
    assert.deepEqual(calls.at(-1)[1].settings,{...defaults.settings,bDisableBuildingCosts:true});
    assert.equal(calls.at(-1)[1].import,undefined);
    assert.equal(calls.at(-1)[1].player,undefined);
  } finally {
    api.close(); server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('PASS: setup lock, download progress, save upload and pair check, end of setup, administrator password, import of a new world');
})().catch((e) => { console.error(e); process.exit(1); });

// The first setup shows the game settings with the labels of the game: the page must have read the texts
// of the game before it opens (26 December 2026: the labels were shown as raw keys, "UICustomGame/…").
{
  const page = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../web/public/js/app.js'), 'utf8')
  const branch = page.slice(page.indexOf('if (session.setup && session.user.main)'))
  const texts = branch.indexOf('loadGameTexts()'), setup = branch.indexOf('showSetup()')
  require('node:assert').ok(texts > 0 && texts < setup, 'first setup opens after the texts of the game are read')
}
