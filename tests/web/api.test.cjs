'use strict';
// End to end tests of the routes, through the real HTTP layer, with doubles for Steam, the supervisor,
// the save reader and the live reader. No network, no game.
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { createApi } = require('../../web/server/api.cjs');
const { createHandler } = require('../../web/server/http.cjs');
const { createSteam } = require('../../web/server/steam.cjs');
const { createSessions, createLimiter, createProxyInfo } = require('../../web/server/sessions.cjs');
const { createStore } = require('../../web/server/settings.cjs');
const { createMockSupervisor } = require('../../web/server/supervisor-client.cjs');

const MAIN = '76561198000000001';
const P2 = '76561198000000002'; // in the save
const P3 = '76561198000000003'; // in the save
const ADM = '76561198000000004'; // added administrator (by the test)
const EXTRA = '76561198000000005'; // web.extraPlayers
const STRANGER = '76561198000000009';
const PROFILE_NAMES = { [MAIN]: 'Main Boss', [P2]: 'Pilot Two', [P3]: 'Pilot Three', [ADM]: 'Second Boss', [EXTRA]: 'Guest', [STRANGER]: 'Nobody' };

const ID_RE = /7656119\d{10}/;
const logs = [];
let nonce = 0;

function fakeFetch(url, opts = {}) {
  if (url === 'https://steamcommunity.com/openid/login') return Promise.resolve({ ok: true, text: async () => 'ns:x\nis_valid:true\n' });
  const m = /profiles\/(\d{17})\?xml=1/.exec(url);
  if (m && PROFILE_NAMES[m[1]]) return Promise.resolve({ ok: true, text: async () => `<profile><steamID64>${m[1]}</steamID64><steamID><![CDATA[${PROFILE_NAMES[m[1]]}]]></steamID></profile>` });
  return Promise.resolve({ ok: false, text: async () => '' });
}

const fogOf = (p) => { const u = new Uint8Array(768 * 768); u[0] = p.id === P2 ? 22 : 33; return u; };
const SAVE = {
  saveTimestamp: '20261214075542', gameVersion: { major: 0, minor: 4 },
  world: { reactor: { forgotten_Engine: 'Inactive' }, radiationLevel: 0, geoscanners: [{ state: 'Infected' }, { state: 'Charged' }] },
  players: [
    { id: P2, profession: 'Engineer', skills: [{ skill: 'Combat', level: 3, experience: 1 }], discoveredBuildings: 47, position: { x: 1, y: 2, z: 3 }, death: { x: -9, y: 8, z: 1 }, footsteps: [[1, 2]] },
    { id: P3, profession: 'Pilot', skills: [], discoveredBuildings: 5, position: { x: 9, y: 9, z: 9 }, footsteps: [[9, 9]] },
  ],
  buildingNames: ['Foo'], buildings: [[0, 1, 2]], storages: { 0: { id: 77, columns: 3, rows: 2, items: [{ c: 1, r: 0, id: 'I_TitaniumOre', n: 9 }] } }, foundables: [[3, 4]], corporations: [{ name: 'Corp' }],
};
const POIS = [
  { type: 'AbandonedBase', state: 'Hidden', name: 'Secret', x: 1, y: 2 },
  { type: 'AbandonedBase', state: 'Visible', name: 'Seen', x: 3, y: 4 },
];

// A machine at 1, 2, 3; nobody is near anything else (machines-live.cjs).
function fakeMachines() {
  let on = true
  const fail = (code) => { throw Object.assign(Error(code), { code }) }
  const seen = (p) => { if (![p.x, p.y, p.z].every(Number.isFinite)) fail('not_allowed'); return p.x === 1 }
  return { state: async (p) => (seen(p) ? { near: true, on } : { near: false }), turn: async (p, v) => { if (!seen(p)) fail('machine_far'); on = v; return { near: true, on } } }
}
async function build({ waveLive = null, pointsLive = null,  limiterMax = 1000, env = {}, donation = null, ringsDemo = false, liveOverride = null, noAdmin = false, playersSeed = null, saveOverride = null, saveOnDisk = false, management = null, readSaveFile, enemies = null, teleport = null, inventoryLive = null, vitalsLive = null, effectsLive = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-api-'));
  const pub = path.join(dir, 'public'); const assets = path.join(dir, 'assets');
  fs.mkdirSync(pub); fs.mkdirSync(path.join(assets, 'icons'), { recursive: true });
  fs.writeFileSync(path.join(pub, 'index.html'), 'shell');
  fs.writeFileSync(path.join(assets, 'icons', 'round-32.png'), 'png');
  fs.writeFileSync(path.join(assets, 'secret.json'), '{"a":1}');
  if (playersSeed) { fs.mkdirSync(path.join(dir, 'Web')); fs.writeFileSync(path.join(dir, 'Web', 'players.json'), JSON.stringify({ version: 1, names: playersSeed })); }
  const settings = createStore(dir, env);
  if (saveOnDisk) fs.writeFileSync(path.join(dir,'Password.json'),'{}');
  settings.update({ web: { extraPlayers: [EXTRA] } });
  const sessions = createSessions({ dir });
  const clock = { t: Date.now() };
  const supState = { game: 'online', players: 2, fail: false, saveFail: false };
  const supervisor = createMockSupervisor({
    status: () => { if (supState.fail) throw Object.assign(new Error('down'), { code: 'SUPERVISOR_UNAVAILABLE' }); return { ok: true, game: supState.game, since: 'S', openAt: null, world: 'MyWorld', players: supState.players, build: '1', version: '0.4', ...(supState.extra || {}) }; },
    start: { ok: true }, stop: { ok: true }, restart: { ok: true },
    save: () => (supState.saveFail ? { ok: false, error: 'game is not online' } : { ok: true, file: '/home/steam/x/AutoSave0.sav' }),
    worlds: { ok: true, worlds: [{ name: 'MyWorld', active: true, lastSave: 'T', sizeBytes: 1, restored: false }, { name:'Inactive', active:false, hasSave:true }, {name:'R-2026',active:false}] },
    'world-settings': ({name}) => name === 'Inactive' ? {ok:true, revision:supState.editRevision || 'a'.repeat(64),
      settings:require('../../web/server/gamesettings.cjs').worldDefaults()} : {ok:false,code:'busy'},
    'load-world-settings': ({revision}) => revision === (supState.editRevision || 'a'.repeat(64))
      ? {ok:true,saveName:'Manual.sav'} : {ok:false,code:'world_save_changed'},
    'use-world': { ok: true }, 'new-world': { ok: true }, 'delete-world': ({name}) => name === 'MyWorld' ? {ok:false,code:'world_in_use'} : {ok:true},
    'delete-archive': ({revision}) => revision === 'latest' ? {ok:true} : {ok:false,code:'archive_changed'},
    archives: { ok: true, archives: [{ name: 'a1', time: 'T', sizeBytes: 2, daily: false }] },
    restore: { ok: true, world: 'R-1' }, password: { ok: true },
    inventory: (args) => { supState.inventory = args; return supState.inventoryReply || { ok: true }; },
    storage: (args) => { supState.storage = args; return supState.storageReply || { ok: true }; },
    progress: (args) => { supState.progress = args; return supState.discoveryBusy ? { ok: false, code: 'busy' } : { ok: true }; },
    discovery: (args) => { supState.discovery = args; return supState.discoveryBusy ? { ok: false, code: 'busy' } : { ok: true }; },
    // Settings mode, as supervisor.cjs answers it.
    'settings-mode': () => { if (supState.mode) return { ok: false, error: 'Settings mode in progress' }; supState.mode = 'settings'; supState.game = 'settings'; supState.extra = { mode: 'settings', settingsUntil: '2026-12-14T13:15:00.000Z' }; return { ok: true, settingsUntil: '2026-12-14T13:15:00.000Z' }; },
    'settings-applying': () => { if (supState.mode !== 'settings') return { ok: false, error: 'Not in settings mode' }; supState.mode = 'applying'; supState.game = 'online'; supState.extra = { mode: 'applying', settingsUntil: null }; return { ok: true }; },
    'settings-leave': () => { supState.mode = null; supState.game = 'online'; supState.extra = { mode: null, settingsUntil: null }; return { ok: true }; },
    module: () => ({ ok: true, state: 'on', build: '27247824', locked: false, reason: null, since: null, alive: 2, running: true, ...supState.module }),
    'module-config': { ok: true, applied: true }, chat: { ok: true, messages: [{ at: 1, name: 'Pilot Two', text: 'hi' }] },
    skills: () => ({ ok: true, players: supState.skills || null }),
    say: (args) => { supState.said = args; return supState.module ? { ok: false, error: 'off' } : { ok: true }; },
    log: { ok: true, lines: ['Player joined from 203.0.113.5', `Account ${P2} saved`, 'Plain line'], levels: ['good', 'bogus', ''] },
  });
  // The donation link is a fixed fact of the project (project.cjs), injected here.
  const api = createApi({
    donationLink: donation || '',
    settings, sessions, steam: createSteam({ fetch: fakeFetch }), supervisor,
    save: { load: async () => typeof saveOverride === 'function' ? saveOverride() : saveOverride || SAVE, fogTiles: ringsDemo ? () => new Uint8Array(768 * 768).fill(255) : fogOf },
    live: liveOverride || {
      pointsOfInterest: async () => (ringsDemo ? [...POIS, { type: 'Antena', state: 'VisibleDiscovered', name: 'A', x: -180000, y: -80000 }, { type: 'Antena', state: 'Hidden', name: 'B', x: -180000, y: -80000 }, { type: 'Antena', state: 'VisibleDiscovered', name: 'C', x: 90000000, y: 0 }] : POIS), time: async () => ({ available: true, paused: true, dilation: 0 }), wave: async () => ({ phase: 'Calm', progress: 0.5 }),
      players: async () => [{ name: 'Pilot Two', id: P2, position: { x: 5, y: 6, z: 7 } }, { name: 'Pilot Three', id: P3, position: { x: 8, y: 8, z: 8 } }],
    },
    knownPlayerIds: () => [P2, P3], adminSteamId: noAdmin ? '' : MAIN, playersFile: path.join(dir, 'Web', 'players.json'),
    proxy: createProxyInfo(() => settings.get().web.trustedProxies),
    limiter: createLimiter({ max: limiterMax }), now: () => clock.t, log: (m) => logs.push(m),
    management, enemies, teleport, inventoryLive, vitalsLive, pointsLive, machines: fakeMachines(), effectsLive, waveLive, activeWorld: () => ({ session: 'MyWorld', saveName: 'AutoSave0.sav' }), sleep: () => new Promise((r) => setImmediate(r)),
    serverFiles: saveOnDisk ? dir : null, readSaveFile,
    historyFile: path.join(dir, 'Web', 'history.json'), joinPasswordFile: path.join(dir, 'Web', 'join-password'), trackMs: 0,
    cgroupDir: (fs.mkdirSync(path.join(dir, 'cg')), fs.writeFileSync(path.join(dir, 'cg', 'memory.current'), '5368709120\n'), fs.writeFileSync(path.join(dir, 'cg', 'memory.max'), '15032385536\n'), path.join(dir, 'cg')),
  });
  const server = http.createServer(createHandler({ publicDir: pub, assetsDir: assets, api, log: (m) => logs.push(m) }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;

  function call(method, p, { cookie, headers = {}, body, write = method !== 'GET' && method !== 'HEAD', raw } = {}) {
    return new Promise((resolve, reject) => {
      const h = { ...headers };
      if (cookie) h.cookie = cookie;
      if (write) { h['X-Requested-With'] = h['X-Requested-With'] ?? 'sr-web'; h.Origin = h.Origin ?? origin; }
      const payload = body === undefined ? undefined : (raw ? body : JSON.stringify(body));
      if (payload !== undefined) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(payload); }
      const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: h }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const bytes = Buffer.concat(chunks);
          const text = bytes.toString('utf8');
          let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
          resolve({ status: res.statusCode, headers: res.headers, text, json, bytes });
        });
      });
      r.on('error', reject);
      r.end(payload);
    });
  }

  /** Real sign-in flow with a signed-looking Steam response. Returns {cookie, res}. */
  async function login(steamId, extraHeaders = {}) {
    const start = await call('GET', '/auth/steam', { headers: extraHeaders });
    assert.strictEqual(start.status, 302);
    const to = new URL(start.headers.location);
    const returnTo = to.searchParams.get('openid.return_to');
    nonce += 1;
    const q = new URLSearchParams({
      'openid.ns': 'http://specs.openid.net/auth/2.0', 'openid.mode': 'id_res', 'openid.op_endpoint': 'https://steamcommunity.com/openid/login',
      'openid.claimed_id': `https://steamcommunity.com/openid/id/${steamId}`, 'openid.identity': `https://steamcommunity.com/openid/id/${steamId}`,
      'openid.return_to': returnTo, 'openid.response_nonce': `${new Date().toISOString().slice(0, 19)}Zn${nonce}`, 'openid.assoc_handle': '1',
      'openid.signed': 'signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle', 'openid.sig': 'c2ln',
    });
    const res = await call('GET', `/auth/steam/return?${q}`, { headers: extraHeaders });
    const jar = (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]);
    const session = jar.find((c) => c.startsWith('sr_session=') && c.length > 'sr_session='.length);
    const flash = jar.find((c) => c.startsWith('sr_login=') && c.length > 'sr_login='.length);
    return { res, cookie: session || flash || '', hasSession: Boolean(session) };
  }

  const close = () => { api.close(); server.close(); sessions.flush(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { call, login, close, api, settings, supervisor, supState, clock, port, origin, dir, sessions };
}

(async () => {
  const s = await build();
  const { call, login } = s;

  // ---- 1. nothing without a session
  const protectedRoutes = [
    ['GET', '/api/status'], ['GET', '/api/me'], ['GET', '/api/map'], ['GET', '/api/recipes'], ['GET', '/api/map/player/1'], ['GET', '/events'],
    ['GET', '/api/admin/settings'], ['PUT', '/api/admin/settings'], ['POST', '/api/admin/game'], ['GET', '/api/admin/worlds'],
    ['POST', '/api/admin/worlds'], ['GET', '/api/admin/archives?world=MyWorld'], ['POST', '/api/admin/restore'],
    ['GET', '/api/admin/admins'], ['POST', '/api/admin/admins'], ['DELETE', '/api/admin/admins'], ['POST', '/api/admin/password'],
    ['GET', '/api/admin/log'], ['GET', '/api/unknown'], ['GET', '/api'], ['GET', '/assets/secret.json'], ['GET', '/assets/nothing'],
  ];
  for (const [m, p] of protectedRoutes) {
    const r = await call(m, p, { write: false });
    assert.strictEqual(r.status, 401, `${m} ${p}`);
    assert.deepStrictEqual(r.json, { error: 'unauthenticated' });
    const w = await call(m, p, { write: true, body: m === 'GET' ? undefined : {} });
    assert.strictEqual(w.status, 401, `${m} ${p} with csrf headers ${w.text}`);
  }
  assert.strictEqual((await call('GET', '/api/session')).text, '{"user":null}');
  assert.strictEqual((await call('GET', '/')).text, 'shell');
  assert.strictEqual((await call('GET', '/assets/icons/round-32.png')).status, 200);
  assert.strictEqual((await call('GET', '/api/me', { cookie: 'sr_session=' + 'x'.repeat(43), write: false })).status, 401);

  // ---- 2. unknown Steam account refused, no session
  const stranger = await login(STRANGER);
  assert.strictEqual(stranger.res.status, 302);
  assert.strictEqual(stranger.hasSession, false);
  const refused = await call('GET', '/api/session', { cookie: stranger.cookie });
  assert.strictEqual(refused.text, '{"user":null,"refused":true}', 'without the short cookie, no identifier');
  // The refused person gets their own identifier, once, in their own answer.
  const ownCookie = stranger.res.headers['set-cookie'].map((c) => c.split(';')[0]).find((c) => c.startsWith('sr_own=') && c.length > 7);
  assert.ok(ownCookie, 'short cookie set for the refused person');
  assert.ok(/HttpOnly/.test(stranger.res.headers['set-cookie'].find((c) => c.startsWith('sr_own='))));
  assert.ok(!stranger.res.headers.location.includes(STRANGER), 'never in a URL');
  const ownAnswer = await call('GET', '/api/session', { cookie: `${stranger.cookie}; ${ownCookie}` });
  assert.deepStrictEqual([ownAnswer.json.refused, ownAnswer.json.ownSteamId, ownAnswer.json.noAdmin], [true, STRANGER, false]);
  assert.ok(ownAnswer.headers['set-cookie'].some((c) => /^sr_own=;/.test(c)), 'the short cookie is cleared after use');
  assert.ok(!logs.some((m) => m.includes(STRANGER)), 'the identifier is never logged');
  assert.ok(!('ownSteamId' in (await call('GET', '/api/session')).json), 'absent for a visitor');
  assert.strictEqual((await call('GET', '/api/status', { cookie: stranger.cookie, write: false })).status, 401);
  assert.strictEqual(s.sessions.size(), 0);

  // bad responses
  const noLogin = await call('GET', '/auth/steam/return?openid.mode=id_res');
  assert.strictEqual(noLogin.status, 302);
  assert.strictEqual((await call('GET', '/api/session', { cookie: 'sr_login=failed' })).json.error, 'login_failed');

  // ---- 3. player
  const p2 = await login(P2);
  assert.strictEqual(p2.hasSession, true);
  assert.deepStrictEqual((await call('GET', '/api/session', { cookie: p2.cookie })).json, { user: { name: 'Pilot Two', role: 'player', main: false, inSave: true } });
  const setCookie = p2.res.headers['set-cookie'].find((c) => c.startsWith('sr_session='));
  assert.ok(/HttpOnly/.test(setCookie) && /SameSite=Lax/.test(setCookie) && !/Secure/.test(setCookie) && /Max-Age=2592000/.test(setCookie));
  const st = await call('GET', '/api/status', { cookie: p2.cookie });
  assert.strictEqual(st.status, 200);
  assert.strictEqual(st.json.game.state, 'online');
  assert.deepStrictEqual(st.json.players, { count: 2, names: ['Pilot Two', 'Pilot Three'], professions: ['Engineer', 'Pilot'] });
  assert.deepStrictEqual(st.json.wave, { phase: 'Calm', progress: 0.5 });
  assert.deepStrictEqual(st.json.world.geoscanners, { total: 2, byState: { Infected: 1, Charged: 1 } });
  assert.strictEqual(st.json.paused, true);
  assert.strictEqual(st.json.lastSave, '20261214075542');
  assert.ok(!ID_RE.test(st.text), 'no SteamID in the status');
  const me = await call('GET', '/api/me', { cookie: p2.cookie });
  assert.strictEqual(me.status, 200);
  assert.strictEqual(me.json.number, 1);
  assert.deepStrictEqual(me.json.position, { x: 5, y: 6, z: 7 }, 'live position wins');
  assert.deepStrictEqual(me.json.death, { x: -9, y: 8, z: 1 }, 'own place of death (Death Spot)');
  const fog = zlib.inflateSync(Buffer.from(me.json.fog.data, 'base64'));
  assert.strictEqual(fog.length, 768 * 768);
  assert.strictEqual(fog[0], 22, 'own fog only');
  assert.ok(!ID_RE.test(me.text));
  const map = await call('GET', '/api/map', { cookie: p2.cookie });
  assert.strictEqual(map.json.pois.length, 2);
  assert.ok(!ID_RE.test(map.text));
  // player on admin routes: forbidden, whatever the method
  for (const [m, p] of [['GET', '/api/admin/settings'], ['PUT', '/api/admin/settings'], ['POST', '/api/admin/game'], ['GET', '/api/admin/worlds'], ['GET', '/api/admin/admins'],
    ['POST', '/api/admin/password'], ['GET', '/api/admin/log'], ['GET', '/api/map/player/1'], ['POST', '/api/admin/restore'], ['POST', '/api/admin/progress'], ['POST', '/api/admin/discovery'], ['GET', '/api/admin/inventory'], ['POST', '/api/admin/inventory'], ['GET', '/api/admin/storage/77'], ['POST', '/api/admin/storage'], ['DELETE', '/api/admin/admins']]) {
    const r = await call(m, p, { cookie: p2.cookie, body: {} });
    assert.strictEqual(r.status, 403, `${m} ${p}`);
    assert.deepStrictEqual(r.json, { error: 'forbidden' });
  }
  assert.deepStrictEqual(s.supervisor.calls.filter((c) => c.cmd !== 'status'), [], 'a player never reaches the supervisor');

  // ---- 4. extra player without a save entry
  const ex = await login(EXTRA);
  assert.deepStrictEqual((await call('GET', '/api/session', { cookie: ex.cookie })).json.user, { name: 'Guest', role: 'player', main: false, inSave: false });
  assert.strictEqual((await call('GET', '/api/me', { cookie: ex.cookie })).json.error, 'not_in_save');

  // ---- 5. main administrator
  const adm = await login(MAIN);
  const A = adm.cookie;
  assert.deepStrictEqual((await call('GET', '/api/session', { cookie: A })).json.user, { name: 'Main Boss', role: 'admin', main: true, inSave: false });
  // request protection
  assert.deepStrictEqual((await call('PUT', '/api/admin/settings', { cookie: A, headers: { 'X-Requested-With': 'other' }, body: {} })).json, { error: 'csrf' });
  assert.deepStrictEqual((await call('POST', '/api/admin/game', { cookie: A, headers: { 'X-Requested-With': '' }, body: { action: 'stop' } })).json, { error: 'csrf' });
  assert.deepStrictEqual((await call('POST', '/api/admin/game', { cookie: A, headers: { Origin: 'http://evil.example' }, body: { action: 'stop' } })).json, { error: 'bad_origin' });
  assert.deepStrictEqual((await call('POST', '/api/admin/game', { cookie: A, headers: { Origin: 'null' }, body: { action: 'stop' } })).json, { error: 'bad_origin' });
  assert.strictEqual((await call('POST', '/auth/logout', { headers: { Origin: 'http://evil.example' } })).status, 403);
  assert.strictEqual(s.supervisor.calls.filter((c) => c.cmd === 'stop').length, 0);

  // settings
  const cur = await call('GET', '/api/admin/settings', { cookie: A });
  assert.strictEqual(cur.json.server.autosave, '15');
  assert.ok(!('admins' in cur.json));
  const invalid = await call('PUT', '/api/admin/settings', { cookie: A, body: { server: { snapshots: 99, autosave: '20' } } });
  assert.strictEqual(invalid.status, 400);
  assert.strictEqual(invalid.json.error, 'invalid_settings');
  assert.deepStrictEqual(invalid.json.fields.map((f) => f.field).sort(), ['server.autosave', 'server.snapshots']);
  assert.strictEqual((await call('PUT', '/api/admin/settings', { cookie: A, body: { admins: [{ steamId: STRANGER }] } })).status, 400);
  assert.strictEqual(s.settings.get().admins.length, 0, 'nothing written by a refused request');
  assert.strictEqual(s.settings.get().server.snapshots, 5);
  const ok = await call('PUT', '/api/admin/settings', { cookie: A, body: { server: { snapshots: 8 } } });
  assert.deepStrictEqual([ok.status, ok.json.restartNeeded, ok.json.server.snapshots], [200, true, 8]);
  assert.strictEqual((await call('PUT', '/api/admin/settings', { cookie: A, body: { web: { fogDefault: 'black' } } })).json.restartNeeded, false);

  // server module and chat of the game
  {
    { // Commands from the page: signed in, a text that begins with "/", the rights of the settings, the language of the page.
      const { cookie: P } = await login(P2), run = (body, cookie = P) => call('POST', '/api/commands/run', { cookie, body })
      assert.strictEqual((await call('POST', '/api/commands/run', { body: { text: '/help' } })).status, 401)
      for (const bad of [{}, { text: 'help' }, { text: '/say <b>' }, { text: '/' + 'x'.repeat(200) }]) assert.strictEqual((await run(bad)).status, 400)
      const help = (await run({ text: '/help', lang: 'fr' })).json.lines; assert.match(help[0].text, /^Commandes/); assert.strictEqual(help[0].ok, true); assert.match((await run({ text: '/help', lang: 'xx' })).json.lines[0].text, /^Commands/)
      const form = (await call('GET', '/api/commands?form=1', { cookie: P })).json; assert.ok(form.items.length > 50 && form.items.every((i) => /^I_/.test(i)) && Array.isArray(form.players)); assert.strictEqual((await call('GET', '/api/commands', { cookie: P })).json.items, undefined)
      assert.match((await run({ text: '/wave', wave: 65 })).json.lines[0].text, /1:05/); const no = (await run({ text: '/kill' })).json.lines; assert.deepStrictEqual([no.length, no[0].ok], [1, false])
      assert.strictEqual((await call('PUT', '/api/admin/module', { cookie: A, body: { commands: false } })).status, 200); assert.strictEqual((await run({ text: '/help' })).status, 403); assert.deepStrictEqual((await call('GET', '/api/commands', { cookie: P })).json.commands, [])
      await call('PUT', '/api/admin/module', { cookie: A, body: { commands: true } })
    }
    { // A machine turned off and on: administrators only, by its place; the server passes the refusals of the game on.
      const { cookie: P } = await login(P2), at = { x: 1, y: 2, z: 3 }
      assert.strictEqual((await call('GET', '/api/admin/machine?x=1&y=2&z=3')).status, 401); assert.strictEqual((await call('POST', '/api/admin/machine', { cookie: P, body: { ...at, on: false } })).status, 403)
      assert.deepStrictEqual((await call('GET', '/api/admin/machine?x=1&y=2&z=3', { cookie: A })).json, { near: true, on: true }); assert.strictEqual((await call('GET', '/api/admin/machine?x=1&y=2', { cookie: A })).status, 400)
      assert.deepStrictEqual((await call('POST', '/api/admin/machine', { cookie: A, body: { ...at, on: false } })).json, { near: true, on: false }); const far = await call('POST', '/api/admin/machine', { cookie: A, body: { ...at, x: 9, on: false } }); assert.deepStrictEqual([far.status, far.json.error], [409, 'machine_far'])
    }
    { // Automatic restarts: administrators only, checked, kept; the next one is in the state given to everybody.
      const { cookie: P } = await login(P2), R = '/api/admin/restarts', put = (body, cookie = A) => call('PUT', R, { cookie, body })
      assert.deepStrictEqual([(await call('GET', R, { cookie: P })).status, (await put({ mode: 'every' }, P)).status, (await put({ mode: 'x' })).status, (await put({ times: [] })).status], [403, 403, 400, 400])
      assert.strictEqual((await call('GET', R, { cookie: A })).json.next, null)
      const r = (await put({ mode: 'times', times: ['18:00', '06:00'], days: [1, 5] })).json; assert.deepStrictEqual([r.plan.times, r.plan.days, r.next > Date.now()], [['06:00', '18:00'], [1, 5], true])
      assert.deepStrictEqual([(await call('GET', '/api/status', { cookie: P })).json.game.restartAt, (await put({ mode: 'off' })).json.next], [null, null])
    }
    const { cookie: P } = await login(P2), mod = (body, cookie = A) => call('PUT', '/api/admin/module', { cookie, body }), say = (text, cookie = P) => call('POST', '/api/chat', { cookie, body: { text } });
    assert.deepStrictEqual([(await call('GET', '/api/admin/module', { cookie: P })).status, (await mod({ enabled: false }, P)).status, (await call('GET', '/api/chat')).status, (await call('POST', '/api/chat', { body: { text: 'x' } })).status], [403, 403, 401, 401]);
    const m = (await call('GET', '/api/admin/module', { cookie: A })).json;
    assert.deepStrictEqual([m.settings.enabled, m.status.state, m.status.locked, m.choices.languages.length], [true, 'on', false, 12]);
    assert.strictEqual((await mod({ wave: { color: 'pink' } })).status, 400); assert.strictEqual((await mod({ wave: { color: 'violet' } })).json.settings.wave.color, 'violet');
    const c = (await call('GET', '/api/chat', { cookie: P })).json; assert.deepStrictEqual([c.available, c.write, c.messages.length], [true, true, 1]);
    for (const bad of ['', '   ', 'a<b', 'a\nb', 'x'.repeat(201), 5]) assert.strictEqual((await say(bad)).status, 400);
    assert.strictEqual((await say(' hello ')).status, 200); assert.deepStrictEqual([s.supState.said.name, s.supState.said.text], ['Pilot Two (web)', 'hello']);
    assert.strictEqual((await say('again')).status, 429); s.clock.t += 2500; assert.strictEqual((await say('again')).status, 200);
    await mod({ chat: 'admins' }); s.clock.t += 2500; assert.strictEqual((await say('x')).status, 403); assert.strictEqual((await say('x', A)).status, 200);
    // Locked: turned off it cannot come back; the page cannot talk to the game.
    s.supState.module = { state: 'blocked', locked: true }; s.clock.t += 2500;
    assert.strictEqual((await say('x', A)).status, 409); assert.strictEqual((await call('GET', '/api/chat', { cookie: P })).json.available, false);
    assert.strictEqual((await mod({ enabled: false })).status, 200); assert.deepStrictEqual((await mod({ enabled: true })).json, { error: 'module_locked' }); assert.strictEqual(s.settings.get().module.enabled, false);
    delete s.supState.module; assert.strictEqual((await mod({ enabled: true, chat: 'off' })).status, 200); assert.deepStrictEqual((await call('GET', '/api/chat', { cookie: A })).json, { available: false, write: false, messages: [] });
    assert.ok(!logs.some((l) => /hello|again/.test(l)), 'a message is never in a log');
  }

  // game actions
  for (const a of ['save', 'start', 'stop', 'restart']) {
    const r = await call('POST', '/api/admin/game', { cookie: A, body: { action: a } });
    assert.strictEqual(r.status, 200, a);
  }
  assert.deepStrictEqual(s.supervisor.calls.filter((c) => ['save', 'start', 'stop', 'restart'].includes(c.cmd)).map((c) => c.cmd), ['save', 'start', 'stop', 'restart']);
  const saved = await call('POST', '/api/admin/game', { cookie: A, body: { action: 'save' } });
  assert.strictEqual(saved.json.file, 'AutoSave0.sav', 'only the file name is returned');
  assert.strictEqual((await call('POST', '/api/admin/game', { cookie: A, body: { action: 'rm -rf' } })).status, 400);
  assert.strictEqual((await call('POST', '/api/admin/game', { cookie: A, body: { action: '__proto__' } })).status, 400);
  s.supState.saveFail = true;
  const refusedSave = await call('POST', '/api/admin/game', { cookie: A, body: { action: 'save' } });
  assert.deepStrictEqual([refusedSave.status, refusedSave.json.error, refusedSave.json.detail], [409, 'game_refused', 'game is not online']);
  s.supState.saveFail = false;

  // worlds, archives, restore
  assert.strictEqual((await call('GET', '/api/admin/worlds', { cookie: A })).json.worlds[0].name, 'MyWorld');
  assert.strictEqual((await call('POST', '/api/admin/worlds', { cookie: A, body: { action: 'use', name: 'MyWorld' } })).status, 200);
  assert.strictEqual((await call('POST','/api/admin/worlds',{cookie:A,body:{action:'delete',name:'MyWorld'}})).status,400);
  assert.strictEqual((await call('POST','/api/admin/worlds',{cookie:A,body:{action:'delete',name:'MyWorld',confirm:'MyWorld'}})).json.error,'world_in_use');
  assert.strictEqual((await call('POST','/api/admin/worlds',{cookie:A,body:{action:'delete',name:'R-2026',confirm:'R-2026'}})).status,200);
  const removeArchive = {world:'MyWorld',archive:'2026-12-15_11-15-00',saveName:'Manual.sav',revision:'latest'};
  assert.equal((await call('DELETE','/api/admin/archives',{cookie:p2.cookie,body:removeArchive})).status,403);
  assert.equal((await call('DELETE','/api/admin/archives',{cookie:A,body:{...removeArchive,revision:'stale'}})).json.error,'archive_changed');
  assert.equal((await call('DELETE','/api/admin/archives',{cookie:A,body:removeArchive})).status,200);
  assert.strictEqual((await call('POST', '/api/admin/worlds', { cookie: A, body: { action: 'new', name: '../etc' } })).status, 400);
  assert.strictEqual((await call('GET', '/api/admin/archives?world=MyWorld', { cookie: A })).json.archives.length, 1);
  assert.strictEqual((await call('GET', '/api/admin/archives?world=..%2Fx', { cookie: A })).status, 400);
  assert.strictEqual((await call('GET', '/api/admin/archives', { cookie: A })).status, 400);
  // Map discovery: numbers from the page, identifiers for the supervisor only.
  const discover = (body, cookie = A) => call('POST', '/api/admin/discovery', { cookie, body });
  assert.deepStrictEqual((await discover({ mode: 'share', players: [2, 1] })).json, { ok: true });
  assert.strictEqual(s.supState.discovery.mode, 'share');
  assert.strictEqual(s.supState.discovery.players.length, 2); assert.ok(s.supState.discovery.players.every((id) => typeof id === 'string' && id));
  assert.strictEqual((await discover({ mode: 'reveal', players: [99] })).status, 404);
  for (const bad of [{}, { mode: 'hide', players: [1] }, { mode: 'reveal', players: [] }, { mode: 'reveal', players: ['1'] }, { mode: 'share', players: [1] }, { mode: 'share', players: [1, 1] }]) assert.strictEqual((await discover(bad)).status, 400);
  assert.strictEqual((await discover({ mode: 'reveal', players: [1] }, p2.cookie)).status, 403);
  // Inventory of a player: read by number, never an identifier; the change goes to the supervisor with the identifier.
  const bag = await call('GET', '/api/admin/inventory?player=2', { cookie: A });
  assert.strictEqual(bag.status, 200); assert.strictEqual(bag.json.player, 2); assert.ok('inventory' in bag.json && bag.json.players.length >= 2); assert.ok(!/7656119/.test(JSON.stringify(bag.json)));
  assert.strictEqual((await call('GET', '/api/admin/inventory', { cookie: A })).status, 200);
  for (const n of ['0', '99', 'x', '1.5']) assert.strictEqual((await call('GET', '/api/admin/inventory?player=' + n, { cookie: A })).status, 404);
  assert.strictEqual((await call('GET', '/api/admin/inventory?player=1', { cookie: p2.cookie })).status, 403);
  const change = (body, cookie = A) => call('POST', '/api/admin/inventory', { cookie, body }), one = { c: 0, r: 0, from: null, item: 'I_MeteorCore', amount: 5 };
  assert.deepStrictEqual((await change({ player: 1, cells: [one] })).json, { ok: true });
  assert.ok(typeof s.supState.inventory.player === 'string' && s.supState.inventory.cells[0].amount === 5);
  assert.strictEqual((await change({ player: 99, cells: [one] })).status, 404); assert.strictEqual((await change({ player: 1, cells: [one] }, p2.cookie)).status, 403);
  for (const bad of [{}, { player: '1', cells: [one] }, { player: 1 }, { player: 1, cells: [{ ...one, amount: 99999 }] }, { player: 1, cells: [{ ...one, item: 'I_AirlockBlueprint' }] }]) assert.strictEqual((await change(bad)).status, 400);
  for (const [reply, code] of [[{ ok: false, code: 'busy' }, 'busy'], [{ ok: false, error: 'The inventory changed in the meantime' }, 'inventory_changed'], [{ ok: false, error: 'x' }, 'game_refused']]) { s.supState.inventoryReply = reply; assert.strictEqual((await change({ player: 1, cells: [one] })).json.error, code); }
  s.supState.inventoryReply = null;
  // Content of a storage: administrators only, on the map (how full) as in its own window; the change goes to the supervisor.
  assert.deepStrictEqual((await call('GET', '/api/map', { cookie: A })).json.storages, { 0: [77, 1, 6] });
  assert.ok(!('storages' in (await call('GET', '/api/map', { cookie: p2.cookie })).json));
  assert.deepStrictEqual((await call('GET', '/api/admin/storage/77', { cookie: A })).json, { storage: 77, inventory: { columns: 3, rows: 2, items: [{ c: 1, r: 0, id: 'I_TitaniumOre', n: 9 }] } });
  assert.strictEqual((await call('GET', '/api/admin/storage/78', { cookie: A })).status, 404);
  assert.strictEqual((await call('GET', '/api/admin/storage/77', { cookie: p2.cookie })).status, 403);
  const fill = (body, cookie = A) => call('POST', '/api/admin/storage', { cookie, body });
  assert.deepStrictEqual((await fill({ storage: 77, cells: [one] })).json, { ok: true }); assert.strictEqual(s.supState.storage.storage, 77);
  assert.strictEqual((await fill({ storage: 77, cells: [one] }, p2.cookie)).status, 403);
  for (const bad of [{}, { storage: '77', cells: [one] }, { storage: 77, cells: [{ ...one, amount: 99999 }] }]) assert.strictEqual((await fill(bad)).status, 400);
  for (const [reply, code] of [[{ ok: false, code: 'busy' }, 'busy'], [{ ok: false, error: 'The storage changed in the meantime' }, 'storage_changed']]) { s.supState.storageReply = reply; assert.strictEqual((await fill({ storage: 77, cells: [one] })).json.error, code); }
  s.supState.storageReply = null;
  // World progress: the values wanted, checked before the supervisor.
  const progress = (body, cookie = A) => call('POST', '/api/admin/progress', { cookie, body });
  assert.deepStrictEqual((await progress({ dataPoints: 500, corporations: [{ name: 'MoonCorporation', level: 7 }] })).json, { ok: true });
  assert.strictEqual(s.supState.progress.dataPoints, 500); assert.strictEqual(s.supState.progress.corporations[0].level, 7);
  for (const bad of [{}, { dataPoints: '5' }, { dataPoints: -1 }, { corporations: [{ name: 'MoonCorporation', level: 99 }] }]) assert.strictEqual((await progress(bad)).status, 400);
  assert.strictEqual((await progress({ dataPoints: 5 }, p2.cookie)).status, 403);
  s.supState.discoveryBusy = true; assert.strictEqual((await progress({ dataPoints: 5 })).json.error, 'busy');
  s.supState.discoveryBusy = true; assert.strictEqual((await discover({ mode: 'reveal', players: [1] })).json.error, 'busy'); s.supState.discoveryBusy = false;
  assert.strictEqual((await call('POST', '/api/admin/restore', { cookie: A, body: { archive: 'a1' } })).json.world, 'R-1');
  assert.strictEqual((await call('POST', '/api/admin/restore', { cookie: A, body: { archive: '../../etc/passwd' } })).status, 400);
  assert.strictEqual((await call('POST', '/api/admin/restore', { cookie: A, body: {} })).status, 400);

  // password: never echoed, never logged
  const SECRET = 'Tr0ub4dor&3-secret';
  const pw = await call('POST', '/api/admin/password', { cookie: A, body: { kind: 'player', value: SECRET } });
  assert.deepStrictEqual(pw.json, { ok: true, restartNeeded: true });
  assert.ok(!pw.text.includes(SECRET));
  assert.deepStrictEqual(s.supervisor.calls.find((c) => c.cmd === 'password').args, { kind: 'player', value: SECRET });
  assert.strictEqual((await call('POST', '/api/admin/password', { cookie: A, body: { kind: 'root', value: 'x' } })).status, 400);
  assert.strictEqual((await call('POST', '/api/admin/password', { cookie: A, body: { kind: 'admin', value: '' } })).status, 400);
  assert.strictEqual((await call('POST', '/api/admin/password', { cookie: A, body: { kind: 'admin', value: 'a\nb' } })).status, 400);

  // game log redaction
  const lg = await call('GET', '/api/admin/log', { cookie: A });
  assert.deepStrictEqual(lg.json.lines, ['Player joined from [ip]', 'Account [id] saved', 'Plain line']);
  assert.deepStrictEqual(lg.json.levels, ['good', '', ''], 'levels pass through, unknown ones become normal colour');

  // other player's fog by number only
  const other = await call('GET', '/api/map/player/2', { cookie: A });
  assert.strictEqual(other.status, 200);
  assert.strictEqual(other.json.number, 2);
  assert.strictEqual(zlib.inflateSync(Buffer.from(other.json.fog.data, 'base64'))[0], 33);
  assert.ok(!ID_RE.test(other.text));
  assert.strictEqual((await call('GET', '/api/map/player/9', { cookie: A })).status, 404);
  assert.strictEqual((await call('GET', '/api/map/player/0', { cookie: A })).status, 404);

  // administrators
  let list = (await call('GET', '/api/admin/admins', { cookie: A })).json.admins;
  assert.deepStrictEqual(list.map((a) => [a.steamId, a.main]), [[MAIN, true]]);
  assert.strictEqual(list[0].name, 'Main Boss');
  assert.strictEqual((await call('POST', '/api/admin/admins', { cookie: A, body: { input: 'not a profile' } })).json.error, 'invalid_profile');
  assert.strictEqual((await call('POST', '/api/admin/admins', { cookie: A, body: { input: MAIN } })).json.error, 'already_admin');
  const added = await call('POST', '/api/admin/admins', { cookie: A, body: { input: `https://steamcommunity.com/profiles/${ADM}` } });
  assert.strictEqual(added.status, 200);
  assert.deepStrictEqual(added.json.admins.map((a) => [a.steamId, a.main]), [[MAIN, true], [ADM, false]]);
  assert.strictEqual(added.json.admins[1].name, 'Second Boss');
  assert.strictEqual((await call('POST', '/api/admin/admins', { cookie: A, body: { input: ADM } })).json.error, 'already_admin');
  // the main administrator cannot be removed
  const rm = await call('DELETE', `/api/admin/admins?steamId=${MAIN}`, { cookie: A });
  assert.deepStrictEqual([rm.status, rm.json.error], [403, 'main_admin_protected']);
  assert.deepStrictEqual((await call('DELETE', '/api/admin/admins', { cookie: A, body: { steamId: MAIN } })).json, { error: 'main_admin_protected' });
  assert.strictEqual(s.settings.get().admins.some((a) => a.steamId === MAIN), false);
  assert.strictEqual((await call('GET', '/api/admin/admins', { cookie: A })).json.admins[0].steamId, MAIN);
  // a new administrator signs in, then loses the right: the session stops working at once
  const adm2 = await login(ADM);
  assert.strictEqual((await call('GET', '/api/session', { cookie: adm2.cookie })).json.user.role, 'admin');
  assert.strictEqual((await call('GET', '/api/admin/settings', { cookie: adm2.cookie })).status, 200);
  assert.strictEqual((await call('DELETE', '/api/admin/admins', { cookie: A, body: { steamId: ADM } })).status, 200);
  assert.strictEqual((await call('DELETE', '/api/admin/admins', { cookie: A, body: { steamId: ADM } })).status, 404);
  assert.strictEqual((await call('DELETE', '/api/admin/admins', { cookie: A, body: { steamId: 'abc' } })).status, 400);
  const revoked = await call('GET', '/api/admin/settings', { cookie: adm2.cookie });
  assert.strictEqual(revoked.status, 401);
  assert.ok(revoked.headers['set-cookie'][0].startsWith('sr_login=refused'));
  assert.strictEqual((await call('GET', '/api/session', { cookie: adm2.cookie })).text, '{"user":null}', 'the session is gone');
  assert.strictEqual((await call('GET', '/api/session', { cookie: 'sr_login=refused' })).text, '{"user":null,"refused":true}');

  // wrong methods on real paths
  const bad405 = await call('PATCH', '/api/status', { cookie: A });
  assert.strictEqual(bad405.status, 405);
  assert.strictEqual((await call('POST', '/api/status', { cookie: A, body: {} })).headers.allow, 'GET');
  assert.strictEqual((await call('GET', '/api/nothing', { cookie: A })).status, 404);

  // assets with a session
  assert.strictEqual((await call('GET', '/assets/secret.json', { cookie: A })).status, 200);

  // A prepared world keeps its overrides until the custom creation succeeds.
  const world = body => call('POST', '/api/admin/worlds', {cookie:A, body});
  assert.equal((await world({action:'new', name:'Prepared', loadNow:false, settings:{bDisableBuildingCosts:true}})).json.pending,true);
  assert.equal((await world({action:'use', name:'Prepared'})).json.error, 'world_players_changed');
  assert.equal((await world({action:'use', name:'Prepared', allowDisconnect:true})).status,200);
  assert.equal(s.supervisor.calls.filter(c=>c.cmd==='new-world').at(-1).args.settings.bDisableBuildingCosts, true);
  assert.equal(s.settings.get().server.world,'Prepared');
  assert.equal(s.settings.get().worldDrafts.length,0);
  assert.equal((await world({action:'new', name:'Standard', loadNow:true, allowDisconnect:true, settings:{bDisableBuildingCosts:false}})).status,200);
  assert.deepEqual(s.supervisor.calls.filter(c=>c.cmd==='new-world').at(-1).args,{name:'Standard'});

  // The inactive world edit is queued separately and applied only after Use explicitly confirms it.
  const inactiveUrl = '/api/admin/world-settings?world=Inactive';
  assert.equal((await call('GET', inactiveUrl, {cookie:p2.cookie})).status,403);
  const inactive = (await call('GET', inactiveUrl, {cookie:A})).json;
  assert.equal(inactive.settings.bDisableBuildingCosts,false);
  const editWorld = {action:'edit-world-settings',name:'Inactive',revision:inactive.revision,settings:{bDisableBuildingCosts:true}};
  assert.equal((await world(editWorld)).status,200);
  assert.equal(s.settings.get().server.world,'Standard','preparing an edit never switches the active world');
  assert.equal((await world({action:'use',name:'Inactive',allowDisconnect:true})).json.error,'world_save_changed','confirmation includes the reviewed settings');
  const prepared = (await call('GET', inactiveUrl, {cookie:A})).json;
  assert.deepEqual(prepared.pendingSettings,{bDisableBuildingCosts:true});
  const useEdit = {action:'use',name:'Inactive',editToken:prepared.editToken,allowDisconnect:true};
  s.supState.editRevision = 'b'.repeat(64);
  assert.equal((await world(useEdit)).json.error,'world_save_changed');
  assert.equal(s.settings.get().worldEdits.length,1,'failed use retains the draft');
  assert.equal((await world({...editWorld,revision:s.supState.editRevision,editToken:prepared.editToken})).status,200);
  const rereadEdit = (await call('GET', inactiveUrl, {cookie:A})).json;
  assert.equal((await world({...useEdit,editToken:rereadEdit.editToken})).status,200);
  assert.equal(s.settings.get().server.world,'Inactive');
  assert.equal(s.settings.get().server.saveName,'Manual.sav');
  assert.equal(s.settings.get().worldEdits.length,0);

  // supervisor unreachable: the interface still answers
  s.supState.fail = true; s.clock.t += 10000;
  const down = await call('GET', '/api/status', { cookie: p2.cookie });
  assert.strictEqual(down.status, 200);
  assert.strictEqual(down.json.supervisor, 'unavailable');
  assert.strictEqual(down.json.game.state, 'unknown');
  const downGame = await call('POST', '/api/admin/game', { cookie: A, body: { action: 'save' } });
  assert.strictEqual(downGame.status, 200); // the mock handler for save does not throw: transport errors are tested below
  s.supState.fail = false; s.clock.t += 10000;

  // whole map off: hidden points withheld from players, not from administrators
  await call('PUT', '/api/admin/settings', { cookie: A, body: { web: { wholeMapForPlayers: false } } });
  const mp = await call('GET', '/api/map', { cookie: p2.cookie });
  assert.deepStrictEqual([mp.json.wholeMap, mp.json.pois.map((p) => p.name), mp.json.foundables], [false, ['Seen'], []]);
  const ma = await call('GET', '/api/map', { cookie: A });
  assert.deepStrictEqual([ma.json.wholeMap, ma.json.pois.length], [true, 2]);

  // admin gets the numbered list of the save's players (never identifiers), players get none
  assert.deepStrictEqual(ma.json.players, [
    { number: 1, profession: 'Engineer', name: 'Pilot Two', self: false, online: true, position: { x: 5, y: 6, z: 7 }, savedPosition: { x: 1, y: 2, z: 3 } },
    { number: 2, profession: 'Pilot', name: 'Pilot Three', self: false, online: true, position: { x: 8, y: 8, z: 8 }, savedPosition: { x: 9, y: 9, z: 9 } }]);
  assert.deepStrictEqual(mp.json.players, []);
  assert.ok(!ID_RE.test(ma.text));
  assert.deepStrictEqual([ma.json.poisAvailable, ma.json.fogDefault, ma.json.rings], [true, s.settings.get().web.fogDefault, []], 'no Geo Scanner point: no ring');
  assert.strictEqual((await call('GET', '/api/status', { cookie: A })).json.lastSaveAt, new Date(2026, 11, 14, 7, 55, 42).toISOString(), 'save time as an instant');

  // Geo Scanner rings: only discovered scanners, measured in the fog common to every player
  const cold = await build({ liveOverride: { pointsOfInterest: async () => ({ available: false, loading: true, pois: [] }) } });
  try {
    cold.supState.extra = { build: '27247824' };
    cold.settings.update({ web: { wholeMapForPlayers: false } });
    const admin = (await cold.login(MAIN)).cookie;
    const player = (await cold.login(P2)).cookie;
    const dashboard = await cold.call('GET', '/api/status', { cookie: player });
    assert.deepStrictEqual(dashboard.json.world.caves, { total: 96, visited: 0 });
    const whole = (await cold.call('GET', '/api/map', { cookie: admin })).json;
    assert.strictEqual(whole.pois.filter(p => p.type === 'Obelisk').length, 75);
    assert.strictEqual(whole.wholeRings.length, 39);
    assert.ok(whole.wholeRings.every(r => r.estimated && r.r === 20000));
    const restricted = (await cold.call('GET', '/api/map', { cookie: player })).json;
    assert.strictEqual(restricted.pois.length, 0);
    assert.ok(!('wholeRings' in restricted));
  } finally { await cold.close(); }
  const updatedSave = structuredClone(SAVE);
  let overviewReads = 0;
  const changing = await build({saveOverride:()=>structuredClone(updatedSave), saveOnDisk:true, readSaveFile:async () => {
    overviewReads++;
    return {players:[{id:P2,position:{x:1,y:2}},{id:P3}],world:{playtime:260,
      reactor:{forgotten_Engine:'Active'},geoscanners:[{state:'Activated'},{state:'Hidden'}],dataPoints:42,baseCores:[{level:1},{level:4}],
      abandonedBases:[{chests:[0,3]},{story:[1,2]}],corporations:[{name:'StartingCorporation',level:5},{name:'MoonCorporation',level:7},{name:'CleverCorporation',level:0,hidden:true}]},
      buildingNames:['BD_Smelter','BD_SolarPowerGenerator'],buildings:[[0],[0],[1]]};
  }});
  try {
    const cookie = (await changing.login(MAIN)).cookie;
    const dir = path.join(changing.dir,'StarRupture','Saved','SaveGames','MyWorld');
    const file = path.join(dir,'AutoSave0.sav');
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(file,'first');
    const archiveDir = path.join(changing.dir,'Backups','Worlds','MyWorld','a1');
    fs.mkdirSync(archiveDir,{recursive:true});
    fs.copyFileSync(file,path.join(archiveDir,'AutoSave0.sav'));
    const overview = (await changing.call('GET','/api/admin/worlds?overview=1',{cookie})).json.worlds[0].overview;
    assert.deepEqual(overview,{players:2,locatedPlayers:1,playtime:260,reactor:true,geoscanners:{total:2,activated:1},dataPoints:42,
      built:{cores:0,producing:2,harvesting:0,energy:1},cores:{count:2,level:4},bases:{total:2,searched:1},corporations:[{name:'MoonCorporation',level:7}],people:[]});
    const archive = (await changing.call('GET','/api/admin/archives?overview=1&world=MyWorld',{cookie})).json.archives[0];
    assert.deepEqual(archive.overview,overview);
    await changing.call('GET','/api/admin/worlds?overview=1',{cookie});
    assert.equal(overviewReads,2,'repeat listings use the compact per-file cache');
    const initial = await changing.call('GET','/api/status',{cookie});
    assert.strictEqual(initial.json.world.dataPoints,null);
    // Keep the mock clock inside the cache window. The changed file invalidates the old read.
    const next = new Date(initial.json.saveStamp+1000);
    fs.writeFileSync(file,'next');
    fs.utimesSync(file,next,next);
    updatedSave.world.dataPoints = 14200;
    const current = await changing.call('GET','/api/status',{cookie});
    assert.strictEqual(current.json.world.dataPoints,14200);
    assert.notStrictEqual(current.json.saveStamp,initial.json.saveStamp);

    // Standard ZIPs contain only the selected .sav/.met, or a structured world with saved slots and archives.
    fs.writeFileSync(file,'123456789');
    fs.writeFileSync(path.join(dir,'AutoSave0.met'),'live metadata');
    fs.writeFileSync(path.join(dir,'Manual.sav'),'other slot');
    fs.writeFileSync(path.join(dir,'Manual.met'),'other metadata');
    fs.writeFileSync(path.join(dir,'private.txt'),'unrelated');
    const included = path.join(changing.dir,'Backups','Worlds','MyWorld','Manual','2026-12-15_12-00-00');
    fs.mkdirSync(included,{recursive:true});
    fs.copyFileSync(path.join(dir,'Manual.sav'),path.join(included,'Manual.sav'));
    fs.copyFileSync(path.join(dir,'Manual.met'),path.join(included,'Manual.met'));
    fs.writeFileSync(path.join(included,'created-utc.txt'),'2026-12-15T12:00:00Z');
    const old = path.join(changing.dir,'SR-Backups','versions','MyWorld','AutoSave0.sav','20261215-120000-123456789');
    fs.mkdirSync(old,{recursive:true});
    fs.copyFileSync(file,path.join(old,'AutoSave0.sav'));
    fs.copyFileSync(path.join(dir,'AutoSave0.met'),path.join(old,'AutoSave0.met'));
    function entries(zip) {
      const end = zip.length-22;
      assert.equal(zip.readUInt32LE(end),0x06054b50);
      let offset = zip.readUInt32LE(end+16);
      const result = {};
      for (let i=0; i<zip.readUInt16LE(end+10); i++) {
        assert.equal(zip.readUInt32LE(offset),0x02014b50);
        const length = zip.readUInt16LE(offset+28), local = zip.readUInt32LE(offset+42);
        const name = zip.subarray(offset+46,offset+46+length).toString();
        assert.equal(zip.readUInt32LE(local),0x04034b50);
        const start = local+30+zip.readUInt16LE(local+26)+zip.readUInt16LE(local+28);
        result[name] = {data:zip.subarray(start,start+zip.readUInt32LE(offset+20)).toString(),crc:zip.readUInt32LE(offset+16)};
        offset += 46+length+zip.readUInt16LE(offset+30)+zip.readUInt16LE(offset+32);
      }
      return result;
    }
    const prefix = '/api/admin/download?world=MyWorld&kind=';
    const signedPlayer = (await changing.login(P2)).cookie;
    assert.equal((await changing.call('GET',prefix+'world',{cookie:signedPlayer})).status,403);
    assert.equal((await changing.call('GET',prefix+'save&save=..%2FPassword.json',{cookie})).status,400);
    const single = await changing.call('GET',prefix+'save',{cookie});
    assert.equal(single.status,200);
    assert.equal(single.headers['content-type'],'application/zip');
    assert.match(single.headers['content-disposition'],/^attachment;/);
    assert.deepEqual(Object.keys(entries(single.bytes)),['AutoSave0.sav','AutoSave0.met']);
    assert.deepEqual(entries(single.bytes)['AutoSave0.sav'],{data:'123456789',crc:0xcbf43926});
    const dated = await changing.call('GET',prefix+'archive&archive=2026-12-15_12-00-00&save=Manual.sav',{cookie});
    assert.equal(dated.status,200);
    assert.deepEqual(Object.keys(entries(dated.bytes)),['Manual.sav','Manual.met']);
    const all = await changing.call('GET',prefix+'world',{cookie});
    assert.equal(all.status,200);
    assert.deepEqual(Object.keys(entries(all.bytes)).sort(),[
      'MyWorld/Archives/Manual/2026-12-15_12-00-00/Manual.met',
      'MyWorld/Archives/Manual/2026-12-15_12-00-00/Manual.sav',
      'MyWorld/Archives/Manual/2026-12-15_12-00-00/created-utc.txt',
      'MyWorld/Legacy archives/AutoSave0/20261215-120000-123456789/AutoSave0.met',
      'MyWorld/Legacy archives/AutoSave0/20261215-120000-123456789/AutoSave0.sav',
      'MyWorld/Saves/AutoSave0.met','MyWorld/Saves/AutoSave0.sav','MyWorld/Saves/Manual.met','MyWorld/Saves/Manual.sav',
    ]);
    fs.unlinkSync(path.join(dir,'Manual.met'));
    assert.equal((await changing.call('GET',prefix+'save&save=Manual.sav',{cookie})).status,503);
    const { collectDownload, writeSaveZip } = require('../../web/server/save-download.cjs');
    const pending = collectDownload(changing.dir,{world:'MyWorld',kind:'save',saveName:'AutoSave0.sav'});
    fs.appendFileSync(file,'new data while preparing download');
    await assert.rejects(writeSaveZip(path.join(changing.dir,'aborted.zip'),pending),{code:'world_save_changed'});
  } finally { await changing.close(); }
  const demo = await build({ ringsDemo: true });
  const dm = await demo.login(P2);
  const dmap = await demo.call('GET', '/api/map', { cookie: dm.cookie });
  assert.deepStrictEqual(dmap.json.rings, [{ x: -180000, y: -80000, r: 32000 }]);
  demo.close();

  // Visited caves: the API gives a count per cave (never the positions of the gatherables); the wave and corporation fields come from the save
  const cavePois = [
    { type: 'Cave', state: 'VisibleDiscovered', name: 'C1', x: -311000, y: -78000 }, { type: 'Cave', state: 'VisibleDiscovered', name: 'C2', x: 0, y: 0 },
    { type: 'Cave', state: 'Hidden', name: 'C3', x: 50000, y: 50000 }, { type: 'Obelisk', state: 'VisibleDiscovered', name: 'O1', x: -311000, y: -78000 }];
  const timerActor = { nextTime: 67745.7578125, nextPhase: 3, bPause: false };
  const richSave = { ...SAVE, worldTimeSeconds: 67609.18, world: { ...SAVE.world, depletedGatherables: [[-311185, -78184, -813], [-310000, -77000, 0], [49000, 51000, 0], [900000, 0, 0]],
    waveTimerActor: timerActor, wave: { wave: 'Heat', stage: 'Growback', progress: 0.814 }, waveTimer: { nextWaveTimer: 119.5 }, startingCorporationMaxedOut: true,
    corporations: [{ name: 'StartingCorporation', level: 5, hidden: false }] } };
  const cv = await build({ saveOverride: richSave, liveOverride: { pointsOfInterest: async () => cavePois, players: async () => null, wave: async () => null, time: async () => null } });
  const cvl = await cv.login(P2);
  const cvA = await cv.login(MAIN);
  await cv.call('PUT', '/api/admin/settings', { cookie: cvA.cookie, body: { web: { wholeMapForPlayers: false } } });
  const cmap = await cv.call('GET', '/api/map', { cookie: cvl.cookie });
  assert.deepStrictEqual(cmap.json.pois.map((p) => [p.name, p.depleted]), [['C1', 2], ['C2', 0], ['O1', undefined]], 'player: hidden cave withheld; count per cave, none on other places');
  assert.ok(!/depletedGatherables|-311185/.test(cmap.text), 'gatherable positions are never sent');
  assert.deepStrictEqual((await cv.call('GET', '/api/map', { cookie: cvA.cookie })).json.pois.filter((p) => p.name === 'C3').map((p) => p.depleted), [1], 'administrator sees the hidden cave and its count');
  const cst = (await cv.call('GET', '/api/status', { cookie: cvl.cookie })).json;
  assert.strictEqual(cst.startingCorporationMaxedOut, true);
  assert.deepStrictEqual(cst.savedWave.timerActor, timerActor);
  assert.strictEqual(cst.savedWave.worldTime, 67609.18);
  assert.strictEqual(cst.savedWave.wave.wave, 'Heat');
  assert.strictEqual((await call('GET', '/api/status', { cookie: p2.cookie })).json.startingCorporationMaxedOut, false, 'absent in the save: not maxed out');
  cv.close();

  // donation link: absent unless the web settings hold an http(s) address, same answer for the sign-in page
  assert.strictEqual((await call('GET', '/api/session')).json.donationUrl, undefined);
  const don = await build({ donation: 'https://example.invalid/donate' });
  assert.deepStrictEqual((await don.call('GET', '/api/session')).json, { user: null, donationUrl: 'https://example.invalid/donate' });
  const dp = await don.login(P2);
  assert.strictEqual((await don.call('GET', '/api/session', { cookie: dp.cookie })).json.donationUrl, 'https://example.invalid/donate');
  don.close();
  const bad = await build({ donation: 'javascript:alert(1)' });
  assert.deepStrictEqual((await bad.call('GET', '/api/session')).json, { user: null });
  bad.close();

  // ---- 6. server-sent events
  const firstPlayerEvent = (port, cookie) => new Promise((resolve, reject) => {
    const r = http.get({ host: '127.0.0.1', port, path: '/events', headers: { cookie } }, (res) => {
      assert.strictEqual(res.statusCode, 200);
      assert.ok(/text\/event-stream/.test(res.headers['content-type']));
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (d) => {
        buf += d;
        if (buf.includes('event: players')) { r.destroy(); resolve(buf); }
      });
    });
    r.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
    setTimeout(() => reject(new Error('no SSE data')), 4000).unref();
  });
  const events = await firstPlayerEvent(s.port, p2.cookie);
  assert.ok(events.includes('event: status'));
  assert.ok(!ID_RE.test(events));
  const pl = JSON.parse(/event: players\ndata: (.*)\n/.exec(events)[1]);
  assert.deepStrictEqual(pl.players.map((p) => [p.number, p.name, p.self]), [[1, 'Pilot Two', true], [2, 'Pilot Three', false]]);
  assert.deepStrictEqual(pl.players.map((p) => p.position !== null), [true, true], 'players see where the others are');
  s.settings.update({ web: { otherPlayers: 'none' } });
  const alone = JSON.parse(/event: players\ndata: (.*)\n/.exec(await firstPlayerEvent(s.port, p2.cookie))[1]);
  assert.deepStrictEqual(alone.players.map((p) => p.position !== null), [true, false], 'other positions withheld when the setting says so');
  s.settings.update({ web: { otherPlayers: 'details' } });
  for (let i = 0; i < 20 && s.api._clients.size; i += 1) await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(s.api._clients.size, 0, 'client removed when the connection closes');
  assert.strictEqual((await call('GET', '/events', { write: false })).status, 401);

  const privateData = { vitals: { health: [0, 125] }, hotbar: [], death: null };
  const liveMap = { radiation: 0, buildings: [{ x: 990012, y: 1, type: 'BaseCore' }], foundables: [] };
  const lightReads = [];
  const liveProfile = await build({ liveOverride: {
    players: async () => [
      { name: 'Pilot Two', id: P2, pawn: 'private-path', profession: 'Builder', position: { x: 5, y: 6, z: 7 } },
      { name: 'Pilot Three', id: P3, pawn: 'other-path' },
    ],
    profile: (p, world, since, light) => { if (light) lightReads.push(p.id); return world === 'MyWorld' && since === 'S' && p.id === P2 ? privateData : null; },
    map: (world, since) => world === 'MyWorld' && since === 'S' ? liveMap : null,
    reactor: (world, since) => world === 'MyWorld' && since === 'S' ? { state: 'Inactive', progress: 0.974 } : null,
    monsters: (world, since) => world === 'MyWorld' && since === 'S' ? [{ id: '41', x: 14000, y: 6, z: 7, kind: 'Melee', tier: 1, hp: 175 }, { id: '42', x: 16000, y: 6, z: 7, kind: 'Ranged', tier: 2, hp: 80 }] : null,
  } });
  try {
    const me = await liveProfile.login(P2), other = await liveProfile.login(P3), admin = await liveProfile.login(MAIN);
    await liveProfile.call('PUT', '/api/admin/settings', { cookie: admin.cookie, body: { web: { wholeMapForPlayers: false } } });
    const contents = (stream, event) => JSON.parse(new RegExp(`event: ${event}\\ndata: (.*)\\n`).exec(stream)[1]);
    const selfStream = await firstPlayerEvent(liveProfile.port, me.cookie);
    assert.deepStrictEqual(contents(selfStream, 'players').character, { ...privateData, profession: 'Builder' });
    assert.deepStrictEqual(contents(selfStream, 'map-live').data, { radiation: 0, reactor: { state: 'Inactive', progress: 0.974 } }, 'world markers respect whole-map permission, the Forgotten Engine is public');
    assert.doesNotMatch(selfStream, /private-path|other-path|990012/);
    assert.strictEqual(contents(await firstPlayerEvent(liveProfile.port, other.cookie), 'players').character, null);
    const adminStream = await firstPlayerEvent(liveProfile.port, admin.cookie);
    // Monsters: within 150 m of the player for a player, none without a known position, all of them for an administrator.
    assert.deepStrictEqual(contents(selfStream, 'players').monsters, [['41', 14000, 6, 7, 'Melee', 1, 175]]);
    assert.deepStrictEqual(contents(await firstPlayerEvent(liveProfile.port, other.cookie), 'players').monsters, []);
    assert.deepStrictEqual(contents(adminStream, 'players').monsters.map((m) => m[0]), ['41', '42']);
    assert.strictEqual(contents(adminStream, 'players').character, null, 'admin cannot see another character');
    assert.deepStrictEqual(contents(adminStream, 'map-live').data, { ...liveMap, reactor: { state: 'Inactive', progress: 0.974 } });
    const details = (await liveProfile.call('GET', '/api/me', { cookie: me.cookie })).json;
    assert.deepStrictEqual(details.character, { ...privateData, profession: 'Builder' });
    assert.deepStrictEqual(details.position, { x: 5, y: 6, z: 7 });
    assert.notDeepStrictEqual(details.savedPosition, details.position);
    // With the server module the levels are those of the running game; an answer too old gives those of the save back.
    liveProfile.supState.skills = { 'private-path': [{ skill: 'Combat', level: 50, experience: 12 }] }; liveProfile.clock.t += 4000
    const view = async () => (await liveProfile.call('GET', '/api/me', { cookie: me.cookie })).json.character
    await view(); await new Promise((r) => setTimeout(r, 20)); assert.deepStrictEqual((await view()).skills, [{ skill: 'Combat', level: 50, experience: 12 }])
    const card = async () => (await liveProfile.call('GET', '/api/player?name=Pilot%20Two', { cookie: other.cookie, write: false })).json
    assert.deepStrictEqual([(await card()).skills, (await card()).skillsLive], [[{ skill: 'Combat', level: 50 }], true])
    delete liveProfile.supState.skills; liveProfile.clock.t += 16000; await card(); assert.strictEqual((await card()).skillsLive, undefined); lightReads.length = 0
    // Another player who is online: gauges and levels, never the inventory nor an identifier; what is allowed is a setting.
    const look = (cookie, name) => liveProfile.call('GET', '/api/player?name=' + encodeURIComponent(name), { cookie, write: false });
    const seen = await look(other.cookie, 'Pilot Two');
    assert.deepStrictEqual(seen.json, { name: 'Pilot Two', profession: 'Builder', live: true, vitals: { health: [0, 125] }, skills: [{ skill: 'Combat', level: 3 }] });
    assert.deepStrictEqual(lightReads, [P2], 'only the gauges are asked for');
    const everybody = (cookie) => liveProfile.call('GET', '/api/players', { cookie, write: false });
    const crowd = await everybody(other.cookie);
    assert.deepStrictEqual(crowd.json.players.find((p) => p.name === 'Pilot Two'), seen.json, 'the same card for everybody who is online');
    assert.doesNotMatch(JSON.stringify(crowd.json), /inventory|private|other-path|\b7656\d+|"id"/);
    assert.strictEqual((await everybody(undefined)).status, 401);
    assert.strictEqual((await look(other.cookie, 'Nobody')).status, 404);
    assert.strictEqual((await look(undefined, 'Pilot Two')).status, 401);
    for (const value of ['position', 'none']) {
      liveProfile.settings.update({ web: { otherPlayers: value } });
      assert.strictEqual((await look(other.cookie, 'Pilot Two')).status, 403, value);
      assert.strictEqual((await look(admin.cookie, 'Pilot Two')).status, 200, 'administrators always');
      assert.deepStrictEqual([(await everybody(other.cookie)).status, (await everybody(admin.cookie)).status], [403, 200], value);
    }
  } finally { liveProfile.close(); }

  // The main page gets the same live-or-saved progression in its initial response and subsequent status events.
  const savedCorp = { name: 'CleverCorporation', level: 2, reputation: 31, rewardsClaimed: 2 };
  let reading = { dataPoints: 0, corporations: [{ name: 'CleverCorporation', level: 3, reputation: 4, hidden: false }] };
  const progression = await build({
    saveOverride: { ...SAVE, world: { ...SAVE.world, dataPoints: 42, corporations: [savedCorp] } },
    liveOverride: { players: async () => [], progress: (world, since) => world === 'MyWorld' && since === 'S' ? reading : null },
  });
  const pr = await progression.login(P2);
  const getProgress = () => progression.call('GET', '/api/status', { cookie: pr.cookie });
  const liveStatus = (await getProgress()).json;
  assert.strictEqual(liveStatus.world.dataPoints, 0, 'zero live points are not replaced with the saved balance');
  assert.deepStrictEqual(liveStatus.corporations, [{ ...savedCorp, level: 3, reputation: 4, hidden: false }]);
  assert.strictEqual(liveStatus.progress.source, 'live');
  const streamProgress = await new Promise((resolve, reject) => {
    const request = http.get({ host: '127.0.0.1', port: progression.port, path: '/events', headers: { cookie: pr.cookie } }, response => {
      let buffer = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        buffer += chunk;
        const status = /event: status\ndata: (.*)\n\n/.exec(buffer);
        if (status) { request.destroy(); resolve(JSON.parse(status[1]).progress); }
      });
    });
    request.setTimeout(4000, () => request.destroy(new Error('no progression in the stream')));
    request.on('error', reject);
  });
  assert.deepStrictEqual(streamProgress, liveStatus.progress);
  reading = null;
  assert.deepStrictEqual((await getProgress()).json.progress, {
    source: 'save', dataPoints: 42, corporations: [savedCorp], startingCorporationMaxedOut: false,
  });
  progression.close();

  // live reader without identifiers: the player is recognised by a unique display name
  const nameOnly = createApi({
    settings: s.settings, sessions: s.sessions, steam: createSteam({ fetch: fakeFetch }), supervisor: s.supervisor, adminSteamId: MAIN,
    save: { load: async () => SAVE, fogTiles: fogOf }, knownPlayerIds: () => [P2, P3],
    live: { pointsOfInterest: async () => [], wave: async () => null, players: async () => [{ name: 'Pilot Two', position: { x: 1, y: 1, z: 1 } }, { name: 'Pilot Three', position: null }] },
    proxy: createProxyInfo(() => []), limiter: createLimiter({}),
  });
  const fakeReq = (c) => ({ headers: { cookie: c }, socket: { remoteAddress: '127.0.0.1' } });
  assert.strictEqual(await nameOnly.isAuthenticated(fakeReq(p2.cookie)), true);
  nameOnly.close();

  // ---- 7. logout
  assert.strictEqual((await call('POST', '/auth/logout', { cookie: p2.cookie, headers: { 'X-Requested-With': '' } })).status, 403);
  const out = await call('POST', '/auth/logout', { cookie: p2.cookie });
  assert.strictEqual(out.status, 200);
  assert.ok(/Max-Age=0/.test(out.headers['set-cookie'][0]));
  assert.strictEqual((await call('GET', '/api/status', { cookie: p2.cookie, write: false })).status, 401);

  // ---- 8. HTTPS behind a trusted proxy only
  const viaProxy = { 'X-Forwarded-Proto': 'https' };
  let l = await login(P3, viaProxy);
  assert.ok(!/Secure/.test(l.res.headers['set-cookie'][0]), 'forwarded proto ignored from an unknown peer');
  // The main administrator is told which proxy to declare; an ordinary request says nothing.
  const boss = (await login(MAIN)).cookie, seenBy = async (headers) => (await call('GET', '/api/admin/settings', { cookie: boss, headers, write: false })).json.proxySeen;
  assert.deepStrictEqual([await seenBy({}), await seenBy({ 'X-Forwarded-For': '203.0.113.9' })], [null, '127.0.0.1']);
  s.settings.update({ web: { trustedProxies: ['127.0.0.1'] } });
  assert.strictEqual(await seenBy({ 'X-Forwarded-For': '203.0.113.9' }), null, 'declared: nothing more to say');
  const startSecure = await call('GET', '/auth/steam', { headers: viaProxy });
  assert.ok(new URL(startSecure.headers.location).searchParams.get('openid.return_to').startsWith('https://127.0.0.1:'));
  l = await login(P3, viaProxy).catch(() => null);
  // the helper replays the return with http headers of the same peer: the https return_to must match
  assert.ok(l && l.res.headers['set-cookie'].some((c) => /^sr_session=.+; Secure$/.test(c) || /; Secure/.test(c)));
  assert.ok(!(await call('GET', '/auth/steam')).headers.location.includes('return_to=https'), 'without the header the realm stays http');

  // ---- 9. no secret or identifier in the journal
  const journal = logs.join('\n');
  assert.ok(!ID_RE.test(journal), 'no SteamID in the logs');
  assert.ok(!journal.includes(SECRET), 'no password in the logs');
  assert.ok(!/sr_session=/.test(journal));
  assert.ok(logs.some((m) => /Sign-in refused/.test(m)));

  s.close();

  // ---- 9b. slow places: no request waits for the game
  const slow = { calls: 0, snapshot: { available: false, loading: true, pois: [] }, listeners: [] };
  const lv = await build({ liveOverride: {
    pointsOfInterest: async () => { slow.calls += 1; await new Promise((r) => setTimeout(r, 3000)); return slow.snapshot; }, // a reader that would block
    players: async () => null, wave: async () => null, time: async () => null,
  } });
  const la = await lv.login(MAIN);
  let t0 = Date.now();
  const lst = await lv.call('GET', '/api/status', { cookie: la.cookie });
  const lmp = await lv.call('GET', '/api/map', { cookie: la.cookie });
  const took = Date.now() - t0;
  console.log('api.test.cjs: /api/status + /api/map answered in ' + took + ' ms while the places reader was blocked');
  assert.ok(took < 1500, 'status and map do not wait for a slow reader');
  assert.strictEqual(lst.json.poisAvailable, false); assert.strictEqual(lst.json.poisLoading, true);
  assert.deepStrictEqual([lmp.json.poisAvailable, lmp.json.poisLoading, lmp.json.pois], [false, true, []]);
  lv.close();
  // a reader with a ready snapshot (as live.cjs gives) and its change events
  const subs = [];
  const ready = await build({ liveOverride: {
    pointsOfInterest: async () => ({ available: true, loading: false, pois: POIS }),
    players: async () => null, wave: async () => null, time: async () => null, onPoisChange: (fn) => subs.push(fn),
  } });
  const ra = await ready.login(MAIN);
  assert.strictEqual((await ready.call('GET', '/api/map', { cookie: ra.cookie })).json.pois.length, 2);
  assert.strictEqual((await ready.call('GET', '/api/status', { cookie: ra.cookie })).json.poisAvailable, true);
  await ready.call('PUT', '/api/admin/settings', { cookie: ra.cookie, body: { web: { wholeMapForPlayers: false } } });
  const rp = await ready.login(P2);
  const got = { admin: [], player: [] };
  const open = (cookie, list) => new Promise((resolve) => {
    const r = http.get({ host: '127.0.0.1', port: ready.port, path: '/events', headers: { cookie } }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (d) => { for (const m of d.matchAll(/event: pois\ndata: (.*)\n/g)) list.push(JSON.parse(m[1])); });
      resolve(r);
    });
  });
  const r1 = await open(ra.cookie, got.admin); const r2 = await open(rp.cookie, got.player);
  await new Promise((r) => setTimeout(r, 150));
  subs.forEach((fn) => fn({ full: false, changes: [{ type: 'AbandonedBase', state: 'Hidden', name: 'Secret', details: 'd', x: 1, y: 2 }, { type: 'AbandonedBase', state: 'Visible', name: 'Seen', details: 'd', x: 3, y: 4 }] }));
  await new Promise((r) => setTimeout(r, 150));
  r1.destroy(); r2.destroy();
  assert.strictEqual(got.admin[0].changes[0].name, 'Secret', 'administrators get everything');
  assert.deepStrictEqual(got.player[0].changes[0], { x: 1, y: 2, state: 'Hidden' }, 'a hidden place is not described to a player');
  assert.strictEqual(got.player[0].changes[1].name, 'Seen');
  ready.close();

  // ---- 9c. join information of the server (from the supervisor)
  const info = await build();
  const ia = await info.login(MAIN);
  const stat = async () => (await info.call('GET', '/api/status', { cookie: ia.cookie })).json.game;
  assert.deepStrictEqual([(await stat()).address, (await stat()).passwordRequired], [null, null], 'absent fields stay null');
  info.supState.extra = { address: '203.0.113.7:7777', passwordRequired: true };
  assert.strictEqual((await stat()).portClosed, null);
  info.clock.t += 10000;
  assert.deepStrictEqual([(await stat()).address, (await stat()).passwordRequired, (await stat()).build], ['203.0.113.7:7777', true, '1']);
  info.supState.extra = { ...info.supState.extra, port: 7777, portPublished: false };
  info.clock.t += 10000;
  assert.strictEqual((await stat()).portClosed, 7777, 'not opened by Docker: said on the server page');
  info.supState.extra = { address: '203.0.113.7:7777', passwordRequired: true };
  info.clock.t += 10000;
  await info.call('PUT', '/api/admin/settings', { cookie: ia.cookie, body: { server: { publicAddress: 'hide' } } });
  info.clock.t += 10000;
  assert.deepStrictEqual([(await stat()).address, (await stat()).passwordRequired], [null, true], 'the address is hidden when publicAddress is hide');
  // live wave values are given only while the game runs
  assert.ok((await info.call('GET', '/api/status', { cookie: ia.cookie })).json.wave, 'online: live wave');
  info.supState.game = 'stopped'; info.clock.t += 10000;
  assert.strictEqual((await info.call('GET', '/api/status', { cookie: ia.cookie })).json.wave, null, 'stopped: no live wave');
  info.close();

  // restored world names are accepted
  const { WORLD_NAME } = require('../../web/server/settings.cjs');
  assert.ok(WORLD_NAME.test('R-2026-12-14_10-37-54'));
  const rst = await build();
  const rsa = await rst.login(MAIN);
  assert.strictEqual((await rst.call('GET', '/api/admin/archives?world=R-2026-12-14_10-37-54', { cookie: rsa.cookie })).status, 200);
  rst.close();

  // no administrator declared: the signed-in person gets their own identifier (to declare themselves)
  const na = await build({ noAdmin: true });
  const nap = await na.login(P2);
  const naSession = (await na.call('GET', '/api/session', { cookie: nap.cookie })).json;
  assert.deepStrictEqual([naSession.ownSteamId, naSession.noAdmin], [P2, true]);
  na.close();
  const s3 = await build();
  const p3 = await s3.login(P2);
  assert.ok(!('ownSteamId' in (await s3.call('GET', '/api/session', { cookie: p3.cookie })).json), 'an authorised player does not get it when an administrator exists');
  const A3 = (await s3.login(MAIN)).cookie;

  // last known names: kept on disk (mode 600), only names are returned, attached to numbers
  const file = path.join(s3.dir, 'Web', 'players.json');
  await s3.call('GET', '/api/map', { cookie: A3 });
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepStrictEqual(disk.names, { [P2]: 'Pilot Two', [P3]: 'Pilot Three' });
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  s3.close();
  const off = await build({ playersSeed: { [P2]: 'Old Name' }, liveOverride: { pointsOfInterest: async () => [], players: async () => null, wave: async () => null, time: async () => null } });
  const oa = await off.login(MAIN);
  const offMap = await off.call('GET', '/api/map', { cookie: oa.cookie });
  assert.strictEqual(offMap.json.players[0].name, 'Old Name', 'offline player: last known name');
  assert.ok(!offMap.text.includes(P2) && !offMap.text.includes('players.json'));
  off.close();

  // ---- 10. login attempts are limited
  const small = await build({ limiterMax: 3 });
  for (let i = 0; i < 3; i += 1) assert.strictEqual((await small.call('GET', '/auth/steam')).status, 302);
  const limited = await small.call('GET', '/auth/steam');
  assert.strictEqual(limited.status, 429);
  assert.strictEqual(limited.json.error, 'rate_limited');
  assert.ok(Number(limited.headers['retry-after']) >= 1);
  assert.strictEqual((await small.call('GET', '/auth/steam/return')).status, 429);
  assert.strictEqual((await small.call('GET', '/api/session')).status, 200, 'the session probe is not limited');
  small.close();

  // ---- 11. first start from the environment, then the variable is ignored
  const env = await build({ env: { JOIN_PASSWORD: 'None', BACKUP_COUNT: '12' } });
  const e1 = await env.login(MAIN);
  assert.strictEqual((await env.call('GET', '/api/admin/settings', { cookie: e1.cookie })).json.server.joinPassword, 'none');
  assert.strictEqual(env.settings.get().server.snapshots, 12);
  env.close();

  // ---- 12. settings mode: the official management of the game, never the password or the token in an answer
  const DEFAULTS = { survivalStatsDepletionRate: 1, enemiesHpModifier: 1, enemiesDamageDoneModifier: 1, pointsToLevelUpCorporationsMultiplier: 1, corporationStartLevel: 1,
    playerStartProgressionLevel: 1, enemiesAmount: 'Normal', baseAttackFrequency: 'Normal', fireWaveFrequency: 'Normal', deathPenalty: 'Normal', bDisableAllEnemies: false,
    bDisableBuildingCosts: false, bDisableBuildingStability: false, bGodMode: false, bDisableAllCraftingAndUnlocksCosts: false, bPassiveEnemies: false, bDisableBaseAttacks: false,
    bInfiniteStamina: false, bUnlockAllInventorySlots: false, bDisablePowerRequirement: false, bRandomizeEnemiesSpawn: false, bCustomGameSettingsApplied: false };
  const mg = { level: 'world', applied: [], answer: 'SESSIONSTARTING', live: { ...DEFAULTS } };
  const fakeManagement = {
    level: async () => mg.level,
    liveSettings: async () => mg.live,
    read: async (session, saveName) => { assert.deepStrictEqual([session, saveName], ['MyWorld', 'AutoSave0.sav']); return { settings: { ...DEFAULTS }, customGame: false, incompatible: false }; },
    apply: async (session, saveName, overrides) => { mg.applied.push(JSON.parse(overrides)); mg.level = 'start'; setImmediate(() => { mg.level = 'world'; }); return mg.answer; },
  };
  const gm = await build({ management: fakeManagement });
  const ga = await gm.login(MAIN);
  const gp = await gm.login(P2);
  const ctx = { cookie: ga.cookie };
  let gst = await gm.call('GET', '/api/status', ctx);
  assert.deepStrictEqual([gst.json.game.mode, gst.json.game.level, gst.json.gameSettingsSource], [null, 'world', 'live']);
  assert.strictEqual((await gm.call('GET', '/api/admin/game-settings', ctx)).json.error, 'not_in_settings_mode');
  assert.strictEqual((await gm.call('POST', '/api/admin/game-settings/mode', { cookie: gp.cookie, body: {} })).status, 403, 'administrators only');
  const entered = await gm.call('POST', '/api/admin/game-settings/mode', { ...ctx, body: {} });
  assert.deepStrictEqual([entered.status, entered.json.ok], [202, true]);
  assert.strictEqual((await gm.call('POST', '/api/admin/game-settings/mode', { ...ctx, body: {} })).json.error, 'busy');
  mg.level = 'start'; gm.clock.t += 10000;
  gst = await gm.call('GET', '/api/status', ctx);
  assert.deepStrictEqual([gst.json.game.state, gst.json.game.mode, gst.json.game.level, gst.json.gameSettingsSource], ['settings', 'settings', 'start', null], 'no live settings on the start map, and this test save has none');
  const read = await gm.call('GET', '/api/admin/game-settings', ctx);
  assert.strictEqual(read.status, 200);
  assert.strictEqual(read.json.world, 'MyWorld');
  assert.strictEqual(Object.keys(read.json.settings).length, 21, 'the 21 settings, without bCustomGameSettingsApplied');
  assert.ok(read.json.schema.some((x) => x.key === 'corporationStartLevel' && x.editable === false));
  assert.ok(!/password|token|PASSWORDMATCHING/i.test(read.text));
  assert.deepStrictEqual(read.json.wave.waits, { Rarely: 4800, Normal: 2400, Often: 1200 });
  assert.ok('elapsed' in read.json.wave && 'inWave' in read.json.wave);
  for (const [settingsBody, field] of [[{ bDisableBuildingCosts: 'yes' }, 'bDisableBuildingCosts'], [{ corporationStartLevel: 3 }, 'corporationStartLevel'],
    [{ survivalStatsDepletionRate: 9 }, 'survivalStatsDepletionRate'], [{ fireWaveFrequency: 'Never' }, 'fireWaveFrequency'], [{ bCustomGameSettingsApplied: true }, 'bCustomGameSettingsApplied'], [{ nope: 1 }, 'nope']]) {
    const bad = await gm.call('POST', '/api/admin/game-settings/apply', { ...ctx, body: { settings: settingsBody } });
    assert.deepStrictEqual([bad.status, bad.json.error, bad.json.field], [400, 'invalid_settings', field], JSON.stringify(settingsBody));
  }
  assert.strictEqual((await gm.call('POST', '/api/admin/game-settings/apply', { ...ctx, body: { settings: { bDisableBuildingCosts: false } } })).json.error, 'invalid_settings', 'nothing changed');
  assert.strictEqual(mg.applied.length, 0);
  const applied = await gm.call('POST', '/api/admin/game-settings/apply', { ...ctx, body: { settings: { bDisableBuildingCosts: true, enemiesHpModifier: 1.5 } } });
  assert.deepStrictEqual([applied.status, applied.json.changed], [202, ['bDisableBuildingCosts', 'enemiesHpModifier']]);
  assert.strictEqual(mg.applied.length, 1);
  assert.deepStrictEqual(Object.keys(mg.applied[0]).length, 21);
  assert.ok(!('bCustomGameSettingsApplied' in mg.applied[0]), 'the game refuses that field');
  assert.deepStrictEqual([mg.applied[0].bDisableBuildingCosts, mg.applied[0].enemiesHpModifier, mg.applied[0].corporationStartLevel], [true, 1.5, 1]);
  for (let i = 0; i < 20 && gm.supState.mode; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.strictEqual(gm.supState.mode, null, 'back to a normal start once applied');
  const cmds = gm.supervisor.calls.map((c) => c.cmd);
  assert.ok(cmds.indexOf('settings-applying') < cmds.lastIndexOf('save') && cmds.lastIndexOf('save') < cmds.lastIndexOf('settings-leave'), 'applying, then save, then normal start');
  // The game refuses: the world loads again, unchanged.
  await gm.call('POST', '/api/admin/game-settings/mode', { ...ctx, body: {} });
  mg.answer = 'INVALIDCUSTOMGAMESETTINGS';
  const refusedApply = await gm.call('POST', '/api/admin/game-settings/apply', { ...ctx, body: { settings: { bGodMode: true } } });
  assert.deepStrictEqual([refusedApply.status, refusedApply.json.error, gm.supState.mode], [502, 'game_refused', null]);
  // Cancel.
  await gm.call('POST', '/api/admin/game-settings/mode', { ...ctx, body: {} });
  assert.deepStrictEqual([(await gm.call('POST', '/api/admin/game-settings/cancel', { ...ctx, body: {} })).status, gm.supState.mode], [202, null]);
  assert.strictEqual((await gm.call('POST', '/api/admin/game-settings/cancel', { ...ctx, body: {} })).json.error, 'not_in_settings_mode');
  assert.ok(!logs.some((m) => /PASSWORDMATCHING|InPassword/.test(m)));
  gm.close();

  // ---- 13. connections, play time and the join password
  const hp = await build();
  const ha = await hp.login(MAIN); const hpl = await hp.login(P2);
  await hp.api._tick.track();
  hp.clock.t += 60000; hp.supState.players = 1;
  await hp.api._tick.track();
  const hs = await hp.call('GET', '/api/status', { cookie: hpl.cookie });
  assert.ok(Array.isArray(hs.json.history) && Array.isArray(hs.json.ranking));
  assert.deepStrictEqual(hs.json.game.memory, { usedBytes: 5368709120, limitBytes: 15032385536 });
  assert.ok(hs.json.history.some((e) => e.kind === 'join' && e.name === 'Pilot Two'), JSON.stringify(hs.json.history));
  assert.ok(!hs.text.includes(P2) && !hs.text.includes(P3), 'names only');
  assert.deepStrictEqual((await hp.call('GET', '/api/join-password', { cookie: hpl.cookie })).json, { available: false });
  assert.strictEqual((await hp.call('GET', '/api/join-password')).status, 401, 'never without a sign-in');
  assert.strictEqual((await hp.call('POST', '/api/admin/password', { cookie: ha.cookie, body: { kind: 'player', value: 'join-me-42' } })).status, 200);
  const jp = await hp.call('GET', '/api/join-password', { cookie: hpl.cookie });
  assert.deepStrictEqual([jp.json.available, jp.json.value, jp.headers['cache-control']], [true, 'join-me-42', 'no-store']);
  assert.ok(!logs.some((m) => m.includes('join-me-42')), 'never logged');
  assert.ok(!(await hp.call('GET', '/api/status', { cookie: hpl.cookie })).text.includes('join-me-42'));
  hp.settings.update({ server: { joinPassword: 'none' } });
  assert.deepStrictEqual((await hp.call('GET', '/api/join-password', { cookie: hpl.cookie })).json, { available: false, none: true });
  hp.close();

  // ---- 14. enemies (enemies.cjs): players by their number in the save, never the identifier; errors of the module as HTTP codes
  const enemyCalls = [];
  const PAWN2 = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain:PersistentLevel.BP_PlayerCharacter_C_2147473968';
  const fakeEnemies = {
    RADIUS: { min: 5, max: 500, default: 30 }, off: false,
    status() { return this.off ? { off: true, scope: this.scope || 'all', since: '2026-12-17T01:00:00.000Z', passes: 3, player: this.player || null, radius: this.radius || null } : { off: false, scope: null, since: null, passes: 0, player: null, radius: null }; },
    async protect(o) { const w = await o.resolve(); this.off = true; this.scope = 'around'; this.player = o.name; this.radius = o.radius; enemyCalls.push(['protect', w.pawn, o.radius, o.name]); return true; },
    async killAll() { enemyCalls.push(['all']); },
    async startLoop() { this.off = true; this.scope = 'all'; this.player = null; this.radius = null; enemyCalls.push(['off']); return true; },
    stopLoop() { this.off = false; enemyCalls.push(['on']); return true; },
    async killAround(o) { if (o.radius > 500) throw Object.assign(new Error('bad_radius'), { code: 'bad_radius' }); enemyCalls.push(['around', o.pawn, o.radius]); },
  };
  const enApi = await build({ enemies: fakeEnemies, liveOverride: {
    pointsOfInterest: async () => POIS, time: async () => ({ available: true, paused: false, dilation: 1 }), wave: async () => ({ phase: 'Calm', progress: 0.5 }),
    players: async () => [{ name: 'Pilot Two', id: P2, position: { x: 5, y: 6, z: 7 }, pawn: PAWN2 }, { name: 'Pilot Three', id: P3, position: { x: 8, y: 8, z: 8 } }],
  } });
  const enAdmin = await enApi.login(MAIN); const enPlayer = await enApi.login(P2);
  for (const [m, b] of [['GET'], ['POST', { action: 'kill-all' }]]) assert.strictEqual((await enApi.call(m, '/api/admin/enemies', { cookie: enPlayer.cookie, body: b })).status, 403, 'administrators only');
  const enGet = await enApi.call('GET', '/api/admin/enemies', { cookie: enAdmin.cookie });
  assert.deepStrictEqual([enGet.json.available, enGet.json.off, enGet.json.players], [true, false, [{ number: 1, name: 'Pilot Two' }]], 'online players with a body only');
  assert.ok(!enGet.text.includes(P2) && !enGet.text.includes(PAWN2), 'never the identifier nor the object of the game');
  assert.strictEqual((await enApi.call('POST', '/api/admin/enemies', { cookie: enAdmin.cookie, body: { action: 'kill-all' } })).status, 200);
  assert.strictEqual((await enApi.call('POST', '/api/admin/enemies', { cookie: enAdmin.cookie, body: { action: 'kill-around', player: 1, radius: 40 } })).status, 200);
  assert.deepStrictEqual(enemyCalls.slice(0, 2), [['all'], ['around', PAWN2, 40]]);
  assert.deepStrictEqual((await enApi.call('POST', '/api/admin/enemies', { cookie: enAdmin.cookie, body: { action: 'kill-around', player: 2, radius: 40 } })).json.error, 'player_offline');
  assert.deepStrictEqual((await enApi.call('POST', '/api/admin/enemies', { cookie: enAdmin.cookie, body: { action: 'kill-around', player: 1, radius: 900 } })).json.error, 'bad_radius');
  for (const b of [{ action: 'kill-around', player: 'x', radius: 30 }, { action: 'rm -rf' }, { action: '__proto__' }, {}]) assert.strictEqual((await enApi.call('POST', '/api/admin/enemies', { cookie: enAdmin.cookie, body: b })).status, 400, JSON.stringify(b));
  // Enemies off: every player sees it in the state of the server, until it is turned back on.
  assert.strictEqual((await enApi.call('POST', '/api/admin/enemies', { cookie: enAdmin.cookie, body: { action: 'off' } })).json.off, true);
  assert.deepStrictEqual((await enApi.call('GET', '/api/status', { cookie: enPlayer.cookie })).json.enemiesOff, { since: '2026-12-17T01:00:00.000Z', scope: 'all', player: null, radius: null });
  assert.strictEqual((await enApi.call('POST', '/api/admin/enemies', { cookie: enAdmin.cookie, body: { action: 'on' } })).json.off, false);
  // Protection of one player: every player sees whom and how far.
  assert.strictEqual((await enApi.call('POST', '/api/admin/enemies', { cookie: enAdmin.cookie, body: { action: 'protect', player: 1, radius: 40 } })).status, 200);
  assert.deepStrictEqual(enemyCalls.at(-1), ['protect', PAWN2, 40, 'Pilot Two']);
  assert.deepStrictEqual((await enApi.call('GET', '/api/status', { cookie: enPlayer.cookie })).json.enemiesOff, { since: '2026-12-17T01:00:00.000Z', scope: 'around', player: 'Pilot Two', radius: 40 });
  assert.strictEqual((await enApi.call('POST', '/api/admin/enemies', { cookie: enAdmin.cookie, body: { action: 'protect', player: 2, radius: 40 } })).json.error, 'player_offline');
  assert.strictEqual((await enApi.call('POST', '/api/admin/enemies', { cookie: enAdmin.cookie, body: { action: 'on' } })).json.off, false);
  assert.strictEqual((await enApi.call('GET', '/api/status', { cookie: enPlayer.cookie })).json.enemiesOff, null);
  enApi.close();
  // Without the module (no control of the game): the page says so, the actions answer game_offline.
  const enNone = await build(); const enNoneAdmin = await enNone.login(MAIN);
  assert.strictEqual((await enNone.call('GET', '/api/admin/enemies', { cookie: enNoneAdmin.cookie })).json.available, false);
  const enNoneReply = await enNone.call('POST', '/api/admin/enemies', { cookie: enNoneAdmin.cookie, body: { action: 'kill-all' } });
  assert.deepStrictEqual([enNoneReply.status, enNoneReply.json.error], [503, 'game_offline']);
  enNone.close();

  // ---- 14 b. items of a connected player, in the running game (inventory-live.cjs): administrators only, never the save when it works
  const liveAsked = [], told = [];
  let liveFails = null, gotten = (n) => n, pilots = [{ name: 'Pilot Two', id: P2, position: { x: 5, y: 6, z: 7 }, pawn: PAWN2 }], bagNow = null;
  const ORE = '/Game/Chimera/Items/I_TitaniumOre.I_TitaniumOre_C';
  const bagSave = { ...SAVE, players: SAVE.players.map((p) => ({ ...p, inventory: { columns: 2, rows: 2, items: [{ c: 0, r: 0, id: 'I_TitaniumOre', n: 50 }] }, itemClasses: { I_TitaniumOre: ORE, I_Rifle: '/Game/Chimera/Weapons/Rifle/I_Rifle.I_Rifle_C' } })) };
  const invApi = await build({ saveOverride: bagSave, inventoryLive: { async apply({ pawn, changes }) {
    if (liveFails) throw Object.assign(new Error(liveFails), { code: liveFails });
    liveAsked.push({ pawn, changes });
    return { interrupted: false, items: changes.map((c) => ({ item: c.item, action: c.add ? 'add' : 'remove', asked: c.add ?? c.remove, got: gotten(c.add ?? c.remove), total: 9 })) };
  } }, liveOverride: { pointsOfInterest: async () => POIS, time: async () => null, wave: async () => null, players: async () => pilots, bag: () => bagNow, bagTold: (...a) => told.push(a) } });
  const invAdmin = (await invApi.login(MAIN)).cookie, invPlayer = (await invApi.login(P2)).cookie;
  const now1 = (body, cookie = invAdmin) => invApi.call('POST', '/api/admin/inventory/live', { cookie, body }), addOre = { player: 1, item: 'I_TitaniumOre', action: 'add', amount: 20 };
  assert.strictEqual((await now1(addOre, invPlayer)).status, 403, 'never a player, even for their own inventory');
  assert.strictEqual((await invApi.call('POST', '/api/admin/inventory/live', { body: addOre })).status, 401); assert.strictEqual(liveAsked.length, 0);
  assert.strictEqual((await invApi.call('GET', '/api/status', { cookie: invAdmin })).json.inventoryLive, true);
  gotten = (n) => Math.min(n, 12);
  assert.deepStrictEqual((await now1(addOre)).json, { ok: true, live: true, interrupted: false, items: [{ item: 'I_TitaniumOre', action: 'add', asked: 20, got: 12, total: 9 }] }, 'asked and obtained');
  gotten = (n) => n;
  assert.deepStrictEqual(liveAsked.pop(), { pawn: PAWN2, changes: [{ item: 'I_TitaniumOre', name: 'Titanium Ore', cls: ORE, add: 20 }] });
  assert.deepStrictEqual(told.at(-1), [P2, [{ item: 'I_TitaniumOre', cls: ORE, total: 9 }]]);
  await now1({ player: 1, item: 'I_StandardAmmoItem', action: 'add', amount: 5 }); assert.strictEqual(liveAsked.pop().changes[0].cls, '/Game/Chimera/Weapons/AmmoTypes/I_StandardAmmoItem.I_StandardAmmoItem_C');
  await now1({ player: 1, item: 'I_TitaniumOre', action: 'remove-all' }); assert.strictEqual(liveAsked.pop().changes[0].remove, 'all');
  for (const bad of [{ ...addOre, player: '1' }, { ...addOre, amount: 0 }, { ...addOre, amount: 1.5 }, { ...addOre, amount: 10001 }, { ...addOre, action: 'x' }, { ...addOre, item: 'I_Rifle' }, { ...addOre, item: 'I_MaxShieldGem' }, { ...addOre, item: 'I_AirlockBlueprint' }, { ...addOre, item: '__proto__' }, { ...addOre, item: null }]) assert.strictEqual((await now1(bad)).status, 400, JSON.stringify(bad));
  assert.strictEqual((await now1({ ...addOre, player: 99 })).status, 404);
  assert.deepStrictEqual([(await now1({ ...addOre, player: 2 })).status, (await now1({ ...addOre, player: 2 })).json.error], [404, 'player_offline']);
  for (const [code, status] of [['game_error', 502], ['busy', 409], ['game_offline', 409], ['player_offline', 404]]) { liveFails = code; const r = await now1(addOre); assert.deepStrictEqual([r.status, r.json.error], [status, code]); }
  liveFails = null; assert.strictEqual(liveAsked.length, 0); assert.strictEqual(invApi.supState.inventory, undefined, 'the save was never touched');
  // The window: live for a connected player, with the amounts of the game; ?saved=1 gives the save, for its editor.
  bagNow = { columns: 2, rows: 2, items: [] };
  const seenBag = async (q) => (await invApi.call('GET', '/api/admin/inventory?player=' + q, { cookie: invAdmin })).json;
  let w = await seenBag('1'); assert.deepStrictEqual([w.live, w.inventory.items.length], [true, 0]);
  w = await seenBag('1&saved=1'); assert.deepStrictEqual([w.live, w.inventory.items.length], [true, 1]);
  w = await seenBag('2'); assert.deepStrictEqual([w.live, w.inventory.items.length], [false, 1]);
  // The editor of the save: amounts of a connected player are changed live; moves, weapons, L.E.M. modules and absent players are not.
  const cells = (player, ...list) => invApi.call('POST', '/api/admin/inventory', { cookie: invAdmin, body: { player, cells: list } });
  const less = { c: 0, r: 0, from: 'I_TitaniumOre', had: 50, item: 'I_TitaniumOre', amount: 20 };
  assert.strictEqual((await cells(1, less)).json.live, true); assert.strictEqual(liveAsked.pop().changes[0].remove, 30); assert.strictEqual(invApi.supState.inventory, undefined);
  for (const list of [[{ ...less, item: null }, { c: 1, r: 0, from: null, had: null, item: 'I_TitaniumOre', amount: 50 }], [{ c: 1, r: 0, from: null, item: 'I_MaxShieldGem', amount: 1 }], [{ c: 1, r: 1, from: 'I_Rifle', had: 1, item: null }], [{ ...less, had: undefined }]]) {
    invApi.supState.inventory = undefined;
    assert.deepStrictEqual((await cells(1, ...list)).json, { ok: true, live: false }); assert.strictEqual(liveAsked.length, 0);
    assert.ok(invApi.supState.inventory.cells.every((c) => !('had' in c)), 'the supervisor gets the request it knows');
  }
  assert.deepStrictEqual((await cells(2, less)).json, { ok: true }, 'not connected: the save, as before'); assert.strictEqual(invApi.supState.inventory.player, P3);
  // The game refuses: the change is not made behind the back of the administrator by a restart.
  invApi.supState.inventory = undefined; liveFails = 'game_error'; assert.strictEqual((await cells(1, less)).status, 502); assert.strictEqual(invApi.supState.inventory, undefined); liveFails = null;
  // Settings mode or game stopped: nothing live.
  invApi.supState.game = 'stopped'; invApi.clock.t += 5000; assert.strictEqual((await now1(addOre)).json.error, 'player_offline'); assert.strictEqual((await seenBag('1')).live, false);
  invApi.close();

  // ---- 14 c. gauges of a connected player, in the running game (vitals-live.cjs): administrators only
  const gaugeAsked = [], gaugeTold = []; let gaugeFails = null;
  const vitApi = await build({ vitalsLive: { async apply({ player, ...change }) {
    if (gaugeFails) throw Object.assign(new Error(gaugeFails), { code: gaugeFails });
    gaugeAsked.push({ pawn: player.pawn, state: player.state, ...change });
    return { gauge: change.gauge, action: change.action, asked: change.amount ?? null, applied: 5, before: 6, after: 56, interrupted: false };
  } }, liveOverride: { pointsOfInterest: async () => POIS, time: async () => null, wave: async () => null, profile: () => ({ vitals: { calories: [6] } }), gaugeTold: (...a) => gaugeTold.push(a),
    players: async () => [{ name: 'Pilot Two', id: P2, position: { x: 5, y: 6, z: 7 }, pawn: PAWN2, state: 'state-path' }] } });
  const vitAdmin = (await vitApi.login(MAIN)).cookie, vitPlayer = (await vitApi.login(P2)).cookie;
  const gauge = (body, cookie = vitAdmin) => vitApi.call('POST', '/api/admin/vitals/live', { cookie, body }), eat = { player: 1, gauge: 'calories', action: 'add', amount: 50 };
  assert.strictEqual((await gauge(eat, vitPlayer)).status, 403, 'never a player, even for their own gauges');
  assert.strictEqual((await vitApi.call('POST', '/api/admin/vitals/live', { body: eat })).status, 401); assert.strictEqual(gaugeAsked.length, 0);
  const vitStatus = (await vitApi.call('GET', '/api/status', { cookie: vitAdmin })).json; assert.deepStrictEqual([vitStatus.vitalsLive, vitStatus.inventoryLive], [true, false]);
  assert.deepStrictEqual((await gauge(eat)).json, { ok: true, gauge: 'calories', action: 'add', asked: 50, applied: 5, before: 6, after: 56, interrupted: false });
  assert.deepStrictEqual(gaugeAsked.pop(), { pawn: PAWN2, state: 'state-path', gauge: 'calories', action: 'add', amount: 50 }); assert.deepStrictEqual(gaugeTold, [[P2, 'calories', 56]]);
  assert.strictEqual((await gauge({ player: 1, gauge: 'health', action: 'heal' })).status, 200); gaugeAsked.pop();
  for (const bad of [{ player: '1' }, { player: 0 }, { gauge: 'energy' }, { gauge: '__proto__' }, { action: 'heal' }, { action: 'x' }, { amount: 0 }, { amount: 15 }, { amount: 210 }, { amount: undefined }, { gauge: 'hydration', action: 'remove' }, { gauge: 'health' }]) assert.strictEqual((await gauge({ ...eat, ...bad })).status, 400, JSON.stringify(bad));
  assert.strictEqual((await gauge({ ...eat, player: 99 })).status, 404);
  assert.deepStrictEqual([(await gauge({ ...eat, player: 2 })).status, (await gauge({ ...eat, player: 2 })).json.error], [404, 'player_offline']);
  for (const [code, status] of [['game_error', 502], ['busy', 409], ['game_offline', 409], ['player_offline', 404], ['effect_missing', 409], ['player_down', 409]]) { gaugeFails = code; const r = await gauge(eat); assert.deepStrictEqual([r.status, r.json.error], [status, code]); }
  gaugeFails = null; assert.strictEqual(gaugeAsked.length, 0);
  // The page names the player by the number of the save, given to administrators only.
  const cardOf = async (cookie) => (await vitApi.call('GET', '/api/players', { cookie })).json.players[0];
  assert.strictEqual((await cardOf(vitAdmin)).number, 1); assert.ok(!('number' in await cardOf(vitPlayer)));
  assert.strictEqual((await vitApi.call('GET', '/api/player?name=Pilot%20Two', { cookie: vitAdmin })).json.number, 1);
  vitApi.supState.game = 'stopped'; vitApi.clock.t += 5000; assert.strictEqual((await gauge(eat)).json.error, 'player_offline');
  vitApi.close();

  // ---- 14 d. effects of a connected player and maximum of their gauges (effects-live.cjs): administrators only
  const fxAsked = [], fxTold = [], fxAgain = []; let fxMax = {}; let fxFails = null, fxDone = true, maxSet = {};
  const fail = () => { if (fxFails) throw Object.assign(new Error(fxFails), { code: fxFails }); };
  const fxApi = await build({ effectsLive: {
    async apply({ player, ...change }) { fail(); fxAsked.push({ pawn: player.pawn, id: player.id, ...change }); return { ...change, done: fxDone, handle: change.action === 'add' ? { Handle: 9 } : null, interrupted: false }; },
    async setMax({ player, ...change }) { fail(); fxAsked.push({ pawn: player.pawn, ...change }); return { ...change, before: 125, after: 165, interrupted: false }; },
    maxima: () => maxSet,
  }, liveOverride: { pointsOfInterest: async () => POIS, time: async () => null, wave: async () => null, profile: () => ({ vitals: { health: [100, 125], shield: [500], calories: [6], toxicity: [30], heat: [0] } }),
    effects: (p, world, since) => (world === 'MyWorld' && since === 'S' ? { list: [{ id: 'GE_CalorieStimShards', left: 60 }], raises: ['calories'], gems: [] } : null), effectsTold: (...a) => fxTold.push(a), maxima: () => fxMax, maximaAgain: (...a) => fxAgain.push(a),
    players: async () => [{ name: 'Pilot Two', id: P2, position: { x: 5, y: 6, z: 7 }, pawn: PAWN2, state: 'state-path' }] } });
  const fxAdmin = (await fxApi.login(MAIN)).cookie, fxPlayer = (await fxApi.login(P2)).cookie, fxOther = (await fxApi.login(P3)).cookie;
  const post = (path, body, cookie = fxAdmin) => fxApi.call('POST', path, { cookie, body }), FX = '/api/admin/effects/live', MAX = '/api/admin/vitals/max', feed = { player: 1, effect: 'GE_Sulbon', action: 'add' }, more = { player: 1, gauge: 'health', amount: 40 };
  for (const [path, body] of [[FX, feed], [MAX, more]]) { assert.strictEqual((await post(path, body, fxPlayer)).status, 403, 'never a player, even for themselves'); assert.strictEqual((await post(path, body, 'none=1')).status, 401); }
  assert.strictEqual(fxAsked.length, 0); assert.strictEqual((await fxApi.call('GET', '/api/status', { cookie: fxAdmin })).json.effectsLive, true);
  assert.deepStrictEqual((await post(FX, feed)).json, { ok: true, effect: 'GE_Sulbon', action: 'add', done: true, interrupted: false }, 'the handle stays on the server');
  assert.deepStrictEqual([fxAsked.pop(), fxTold.pop()], [{ pawn: PAWN2, id: P2, effect: 'GE_Sulbon', action: 'add' }, [P2, 'GE_Sulbon', { Handle: 9 }]]);
  fxDone = false; assert.strictEqual((await post(FX, { ...feed, action: 'remove' })).json.done, false); assert.deepStrictEqual(fxTold.pop(), [P2, 'GE_Sulbon', null]); fxAsked.pop();
  assert.deepStrictEqual((await post(MAX, more)).json, { ok: true, gauge: 'health', amount: 40, before: 125, after: 165, interrupted: false }); assert.deepStrictEqual(fxAsked.pop(), { pawn: PAWN2, gauge: 'health', amount: 40 }); assert.deepStrictEqual(fxAgain, [[P2, ['health'], 165]]);
  for (const bad of [{ effect: 'GE_CheatImmunityToAll' }, { effect: 'GE_MaxHealthGem', action: 'remove' }, { effect: '__proto__' }, { action: 'x' }, { player: '1' }, { player: 0 }]) assert.strictEqual((await post(FX, { ...feed, ...bad })).status, 400, JSON.stringify(bad));
  for (const bad of [{ gauge: 'calories' }, { amount: 501 }, { amount: -101 }, { amount: 1.5 }, { amount: undefined }, { player: 0 }]) assert.strictEqual((await post(MAX, { ...more, ...bad })).status, 400, JSON.stringify(bad));
  assert.strictEqual((await post(FX, { ...feed, player: 99 })).status, 404); assert.strictEqual((await post(FX, { ...feed, player: 2 })).json.error, 'player_offline'); assert.strictEqual((await post(MAX, { ...more, player: 2 })).json.error, 'player_offline');
  for (const [code, status] of [['effect_refused', 409], ['max_too_low', 409], ['game_error', 502], ['busy', 409]]) { fxFails = code; for (const [path, body] of [[FX, feed], [MAX, more]]) { const r = await post(path, body); assert.deepStrictEqual([r.status, r.json.error], [status, code]); } }
  fxFails = null; assert.strictEqual(fxAsked.length, 0);
  // The passing states of somebody online go with their gauges, for everybody.
  for (const cookie of [fxAdmin, fxOther]) { const v = (await fxApi.call('GET', '/api/players', { cookie })).json.players[0].vitals; assert.deepStrictEqual([v.toxicity[0], v.heat[0], 'radiation' in v], [30, 0, false]); }
  // Effects: for the player themselves (to read) and the administrators; the maximum is never one known to be false.
  maxSet = { health: { handle: 9, value: 40 } };
  const fxCard = async (cookie) => (await fxApi.call('GET', '/api/players', { cookie })).json.players[0], fxList = [{ id: 'GE_CalorieStimShards', left: 60 }];
  const seenAdmin = await fxCard(fxAdmin), seenSelf = await fxCard(fxPlayer), seenOther = await fxCard(fxOther);
  assert.deepStrictEqual([seenAdmin.effects, seenAdmin.maxSet, seenAdmin.number], [fxList, { health: 40 }, 1]);
  assert.deepStrictEqual([seenSelf.effects, seenSelf.maxSet, 'number' in seenSelf], [fxList, undefined, false]); assert.ok(!('effects' in seenOther) && !('maxSet' in seenOther));
  assert.deepStrictEqual([seenOther.vitals.health, seenOther.vitals.shield, seenOther.vitals.calories], [[100, 125], [500, null], [6, null]]);
  const ownFx = (await fxApi.call('GET', '/api/me', { cookie: fxPlayer })).json.character;
  assert.deepStrictEqual([ownFx.effects, ownFx.vitals.calories, 'maxSet' in ownFx], [fxList, [6, null], false]);
  fxMax = { shield: 70, calories: 180 }; assert.deepStrictEqual((await fxCard(fxOther)).vitals, { health: [100, 125], shield: [500, 70], calories: [6, 180], toxicity: [30, null], heat: [0, null] }, 'what the game says comes first');
  fxApi.supState.game = 'stopped'; fxApi.clock.t += 5000; assert.strictEqual((await post(FX, feed)).json.error, 'player_offline');
  fxApi.close();

  // ---- 15. teleportation (teleport.cjs): administrators only, players by number, errors as HTTP codes
  const tpCalls = [];
  const fakeTeleport = {
    available: () => true,
    target: (x, y) => (x === 1 ? { zone: 'hole', ground: null, z: null } : { zone: 'ground', ground: 5206, z: 5506 }),
    beside: (x, y) => ({ x: x + 1000, y, zone: 'ground', ground: 5100, z: 5400 }),
    async teleport(o) { if (o.x === 1) throw Object.assign(new Error('teleport_hole'), { code: 'teleport_hole' }); tpCalls.push([o.pawn, o.x, o.y, o.near, ...(o.floor === null ? [] : [o.floor])]); return { z: 5506, ground: 5206 }; },
    indoor: (floor) => (floor === 0 ? { x: 0, y: 0, zone: 'ground', ground: 6293, z: 6443 } : null),
  };
  const tpApi = await build({ teleport: fakeTeleport, liveOverride: {
    pointsOfInterest: async () => POIS, time: async () => ({ available: true, paused: false, dilation: 1 }), wave: async () => ({ phase: 'Calm', progress: 0.5 }),
    players: async () => [{ name: 'Pilot Two', id: P2, position: { x: 5, y: 6, z: 7 }, pawn: PAWN2 }],
  } });
  const tpAdmin = await tpApi.login(MAIN); const tpPlayer = await tpApi.login(P2);
  assert.strictEqual((await tpApi.call('GET', '/api/admin/teleport?x=0&y=0', { cookie: tpPlayer.cookie })).status, 403);
  assert.strictEqual((await tpApi.call('POST', '/api/admin/teleport', { cookie: tpPlayer.cookie, body: { player: 1, x: 0, y: 0 } })).status, 403);
  const tpGet = await tpApi.call('GET', '/api/admin/teleport?x=-207300&y=-38000', { cookie: tpAdmin.cookie });
  assert.deepStrictEqual([tpGet.json.available, tpGet.json.zone, tpGet.json.z, tpGet.json.players], [true, 'ground', 5506, [{ number: 1, name: 'Pilot Two' }]]);
  assert.ok(!tpGet.text.includes(P2) && !tpGet.text.includes(PAWN2));
  assert.strictEqual((await tpApi.call('GET', '/api/admin/teleport?x=abc&y=0', { cookie: tpAdmin.cookie })).status, 400);
  const tpPost = await tpApi.call('POST', '/api/admin/teleport', { cookie: tpAdmin.cookie, body: { player: 1, x: -207300, y: -38000 } });
  assert.deepStrictEqual([tpPost.status, tpPost.json.z], [200, 5506]);
  assert.deepStrictEqual(tpCalls, [[PAWN2, -207300, -38000, false]]);
  assert.deepStrictEqual((await tpApi.call('GET', '/api/admin/teleport?x=0&y=0&near=1', { cookie: tpAdmin.cookie })).json.z, 5400, 'beside a thing');
  assert.strictEqual((await tpApi.call('POST', '/api/admin/teleport', { cookie: tpAdmin.cookie, body: { player: 1, x: 0, y: 0, near: true } })).status, 200);
  assert.deepStrictEqual(tpCalls.at(-1), [PAWN2, 0, 0, true]);
  assert.strictEqual((await tpApi.call('POST', '/api/admin/teleport', { cookie: tpAdmin.cookie, body: { player: 1, x: 1, y: 0 } })).json.error, 'teleport_hole');
  assert.strictEqual((await tpApi.call('POST', '/api/admin/teleport', { cookie: tpAdmin.cookie, body: { player: 5, x: 0, y: 0 } })).json.error, 'player_offline');
  for (const b of [{ player: 'x', x: 0, y: 0 }, { player: 1, x: 'a', y: 0 }, { player: 1, x: 0 }, {}]) assert.strictEqual((await tpApi.call('POST', '/api/admin/teleport', { cookie: tpAdmin.cookie, body: b })).status, 400, JSON.stringify(b));
  // Inside the reactor: the floor goes with the point; anything but -1, 0 or 1 is refused.
  assert.strictEqual((await tpApi.call('GET', '/api/admin/teleport?x=0&y=0&floor=0', { cookie: tpAdmin.cookie })).json.ground, 6293);
  assert.strictEqual((await tpApi.call('GET', '/api/admin/teleport?x=0&y=0&floor=1', { cookie: tpAdmin.cookie })).json.zone, 'no_room');
  for (const f of ['2', 'x', '0.5']) assert.strictEqual((await tpApi.call('GET', '/api/admin/teleport?x=0&y=0&floor=' + f, { cookie: tpAdmin.cookie })).status, 400, f);
  assert.strictEqual((await tpApi.call('POST', '/api/admin/teleport', { cookie: tpAdmin.cookie, body: { player: 1, x: 0, y: 0, floor: 0 } })).status, 200);
  assert.strictEqual(tpCalls.at(-1)[4], 0, 'the floor reaches the teleportation');
  assert.strictEqual((await tpApi.call('POST', '/api/admin/teleport', { cookie: tpAdmin.cookie, body: { player: 1, x: 0, y: 0, floor: 3 } })).status, 400);
  // The main administrator alone turns teleportation on or off; turned off, nothing moves and the page hides the buttons.
  assert.deepStrictEqual([tpGet.json.enabled, tpGet.json.outsideAllowed], [true, false]);
  assert.strictEqual((await tpApi.call('GET', '/api/status', { cookie: tpAdmin.cookie })).json.teleport, true);
  tpApi.settings.addAdmin(P3);
  const tpOther = await tpApi.login(P3);
  const tpRefused = await tpApi.call('PUT', '/api/admin/settings', { cookie: tpOther.cookie, body: { web: { teleport: false } } });
  assert.deepStrictEqual([tpRefused.status, tpRefused.json.error], [403, 'main_admin_only']);
  assert.strictEqual((await tpApi.call('PUT', '/api/admin/settings', { cookie: tpOther.cookie, body: { web: { fogDefault: 'black' } } })).status, 200, 'other settings stay open');
  assert.strictEqual((await tpApi.call('PUT', '/api/admin/settings', { cookie: tpAdmin.cookie, body: { web: { teleport: false } } })).status, 200);
  assert.strictEqual((await tpApi.call('GET', '/api/status', { cookie: tpAdmin.cookie })).json.teleport, false);
  assert.deepStrictEqual((await tpApi.call('GET', '/api/admin/teleport?x=0&y=0', { cookie: tpAdmin.cookie })).json.enabled, false);
  const tpOff = await tpApi.call('POST', '/api/admin/teleport', { cookie: tpAdmin.cookie, body: { player: 1, x: 0, y: 0 } });
  assert.deepStrictEqual([tpOff.status, tpOff.json.error], [403, 'teleport_disabled']);
  assert.strictEqual((await tpApi.call('PUT', '/api/admin/settings', { cookie: tpAdmin.cookie, body: { web: { teleport: true, teleportOutside: true } } })).status, 200);
  assert.strictEqual((await tpApi.call('GET', '/api/admin/teleport?x=0&y=0', { cookie: tpAdmin.cookie })).json.outsideAllowed, true);
  // Players teleport themselves only when the main administrator allows it, once every 10 s at most.
  assert.strictEqual((await tpApi.call('GET', '/api/status', { cookie: tpPlayer.cookie })).json.teleportPlayers, 'off');
  assert.strictEqual((await tpApi.call('GET', '/api/teleport?x=0&y=0', { cookie: tpPlayer.cookie })).json.enabled, false);
  assert.deepStrictEqual((await tpApi.call('POST', '/api/teleport', { cookie: tpPlayer.cookie, body: { x: 0, y: 0 } })).json.error, 'teleport_disabled');
  assert.deepStrictEqual((await tpApi.call('PUT', '/api/admin/settings', { cookie: tpOther.cookie, body: { web: { teleportPlayers: 'anywhere' } } })).json.error, 'main_admin_only');
  assert.strictEqual((await tpApi.call('PUT', '/api/admin/settings', { cookie: tpAdmin.cookie, body: { web: { teleportPlayers: 'limit' } } })).status, 200);
  assert.strictEqual((await tpApi.call('PUT', '/api/admin/settings', { cookie: tpAdmin.cookie, body: { web: { teleportPlayers: 'everywhere' } } })).status, 400);
  assert.strictEqual((await tpApi.call('GET', '/api/status', { cookie: tpPlayer.cookie })).json.teleportPlayers, 'limit');
  assert.strictEqual((await tpApi.call('GET', '/api/teleport?x=-207300&y=-38000', { cookie: tpPlayer.cookie })).json.zone, 'ground');
  assert.deepStrictEqual((await tpApi.call('POST', '/api/teleport', { cookie: tpPlayer.cookie, body: { x: 0, y: 0, floor: 0 } })).json.error, 'teleport_limit', 'a player goes inside only when players may go anywhere');
  assert.strictEqual((await tpApi.call('GET', '/api/teleport?x=0&y=0&floor=0', { cookie: tpPlayer.cookie })).json.zone, 'limit');
  const selfTp = await tpApi.call('POST', '/api/teleport', { cookie: tpPlayer.cookie, body: { x: -207300, y: -38000 } });
  assert.deepStrictEqual([selfTp.status, tpCalls.at(-1)], [200, [PAWN2, -207300, -38000, false]], 'only the player himself');
  assert.deepStrictEqual((await tpApi.call('POST', '/api/teleport', { cookie: tpPlayer.cookie, body: { x: -207300, y: -38000 } })).json.error, 'teleport_cooldown');
  tpApi.clock.t += 11000;
  assert.strictEqual((await tpApi.call('POST', '/api/teleport', { cookie: tpPlayer.cookie, body: { x: -207300, y: -38000 } })).status, 200);
  assert.strictEqual((await tpApi.call('POST', '/api/teleport', { body: { x: 0, y: 0 } })).status, 401, 'never without a sign-in');
  tpApi.close();
  const tpNone = await build(); const tpNoneAdmin = await tpNone.login(MAIN);
  assert.strictEqual((await tpNone.call('GET', '/api/admin/teleport?x=0&y=0', { cookie: tpNoneAdmin.cookie })).json.available, false);
  assert.strictEqual((await tpNone.call('POST', '/api/admin/teleport', { cookie: tpNoneAdmin.cookie, body: { player: 1, x: 0, y: 0 } })).json.error, 'teleport_unavailable');
  tpNone.close();

  // ---- 16. base cores read live: the place comes from the map marker with the same handle; the handle itself never leaves the server
  const coreApi = await build({ liveOverride: {
    pointsOfInterest: async () => POIS, time: async () => ({ available: true, paused: false, dilation: 1 }), wave: async () => ({ phase: 'Calm', progress: 0.5 }), players: async () => [],
    attack: async () => ({ available: true, ageSec: 1, phase: 'none', cores: [{ id: 9, handle: '9648:1', level: 0, lost: false, used: 0 }, { id: 10, handle: '7:1', level: 2, lost: true, used: 0 }] }),
    map: () => ({ radiation: 1, buildings: [{ x: -230900, y: -9900, type: 'BaseCore', handle: '9648:1' }], foundables: [] }),
  } });
  const corePlayer = await coreApi.login(P2);
  const coreStatus = await coreApi.call('GET', '/api/status', { cookie: corePlayer.cookie });
  assert.deepStrictEqual(coreStatus.json.attackLive.cores.map((k) => [k.id, k.x, k.y, k.level, k.lost]), [[9, -230900, -9900, 0, false], [10, null, null, 2, true]]);
  assert.ok(!coreStatus.text.includes('9648:1'));
  coreApi.close();

  // ---- 17. a late reading of the attack: the list of cores stays until a newer save, the attack itself is not told
  {
    let attack = { available: true, ageSec: 90, coresAgeSec: 95, phase: 'attack', core: 9, cores: [{ id: 9, handle: 'h', level: 0, lost: true, used: 0 }] };
    const s = await build({ saveOnDisk: true, liveOverride: { pointsOfInterest: async () => POIS, time: async () => ({ available: true, paused: false, dilation: 1 }), wave: async () => null, players: async () => [], attack: async () => attack } });
    const c = (await s.login(P2)).cookie, read = async () => (await s.call('GET', '/api/status', { cookie: c })).json;
    const file = path.join(s.dir, 'StarRupture', 'Saved', 'SaveGames', 'MyWorld', 'AutoSave0.sav');
    fs.mkdirSync(path.dirname(file), { recursive: true }); if (!fs.existsSync(file)) fs.writeFileSync(file, 'x');
    const savedAt = (ms) => fs.utimesSync(file, new Date(ms), new Date(ms));
    savedAt(s.clock.t - 600000);
    let a = (await read()).attackLive; assert.deepStrictEqual([a.phase, a.cores[0].lost, 'integrity' in a], [null, true, false]);
    savedAt(s.clock.t - 10000); assert.strictEqual((await read()).attackLive, null, 'the save is newer than the list: it decides');
    attack = { ...attack, ageSec: 2, coresAgeSec: 5 }; a = (await read()).attackLive; assert.deepStrictEqual([a.phase, a.cores[0].lost], ['attack', true]);
    s.close();
  }

  // ---- 18. abandoned bases and caves read in the running game: the server page and the map give the same numbers
  {
    const A = 'A'.repeat(32), B = 'B'.repeat(32), old = { state: 'VisibleDiscovered', chests: [0, 1], story: [0, 0], cysts: [0, 0] };
    const caves = [{ type: 'Cave', name: 'c', state: 'VisibleDiscovered', x: 0, y: 0 }, { type: 'Cave', name: 'd', state: 'VisibleDiscovered', x: 90000, y: 0 }];
    let found = null;
    const s = await build({ saveOverride: { ...SAVE, world: { ...SAVE.world, abandonedBases: [{ poiId: A.toLowerCase(), foundables: [0, 3], ...old }, { poiId: B, foundables: [0, 2], ...old }], depletedGatherables: [[10, 10, 0]] } },
      liveOverride: { pointsOfInterest: async () => ({ available: true, loading: false, pois: caves }), time: async () => null, wave: async () => null, players: async () => [], found: () => found } });
    const c = (await s.login(MAIN)).cookie, read = async (p) => (await s.call('GET', p, { cookie: c })).json;
    const counts = async () => { const st = await read('/api/status'), map = await read('/api/map'); return [st.bases.filter((b) => b.foundables[0] > 0).length, st.world.caves.visited, map.pois.filter((p) => p.depleted > 0).length]; };
    assert.deepStrictEqual(await counts(), [0, 1, 1], 'the save'); assert.strictEqual((await read('/api/status')).foundStamp, null);
    const at = () => ({ readAt: s.clock.t, changedAt: s.clock.t }), part = { chests: null, story: null, cysts: null };
    found = { bases: { ...at(), list: [{ id: A, foundables: [2, 3], ...part }, { id: B, foundables: [0, 2], ...part }] }, depleted: { ...at(), list: [[10, 10, 0], [90010, 0, 0]] } };
    assert.deepStrictEqual(await counts(), [1, 2, 2], 'the running game');
    const st = await read('/api/status'); assert.ok(st.foundStamp);
    assert.deepStrictEqual(st.bases[0], { poiId: A.toLowerCase(), state: 'VisibleDiscovered', foundables: [2, 3], chests: [0, 1], story: [0, 0], cysts: [0, 0] }, 'a list the game does not write comes from the save');
    found = { bases: null, depleted: null }; assert.deepStrictEqual(await counts(), [0, 1, 1], 'not read: the save again');
    s.close();
  }

  // ---- 19. data points alone, the game online: no restart; with a level, or the game offline: through the save
  {
    const asked = []; let fail = null;
    const s = await build({ liveOverride: { pointsOfInterest: async () => POIS, time: async () => null, wave: async () => null, players: async () => [], progress: () => null }, pointsLive: { async apply(o) { if (fail) throw Object.assign(new Error(fail), { code: fail }); asked.push(o); return { asked: o.dataPoints, before: 42, after: o.dataPoints }; } } });
    const c = (await s.login(MAIN)).cookie, p2 = (await s.login(P2)).cookie, send = (body, cookie = c) => s.call('POST', '/api/admin/progress', { cookie, body });
    assert.strictEqual((await s.call('GET', '/api/status', { cookie: c })).json.pointsLive, true);
    assert.deepStrictEqual((await send({ dataPoints: 500, live: true })).json, { ok: true, live: true, asked: 500, before: 42, after: 500 });
    assert.deepStrictEqual([asked, s.supState.progress], [[{ dataPoints: 500 }], undefined], 'the supervisor is not asked');
    assert.strictEqual((await s.call('GET', '/api/status', { cookie: c })).json.world.dataPoints, 500, 'shown before the next save');
    fail = 'game_error'; assert.strictEqual((await send({ dataPoints: 5 })).status, 502); assert.strictEqual(s.supState.progress, undefined, 'never a restart in its place'); fail = null;
    assert.strictEqual((await send({ dataPoints: 5 }, p2)).status, 403); assert.strictEqual((await send({ dataPoints: -1, live: true })).status, 400);
    const level = { corporations: [{ name: 'MoonCorporation', level: 7 }] };
    assert.strictEqual((await send({ dataPoints: 5, ...level, live: true })).status, 400);
    assert.deepStrictEqual((await send({ dataPoints: 5, ...level })).json, { ok: true }); assert.deepStrictEqual([asked.length, s.supState.progress.dataPoints], [1, 5]);
    s.close();
  }

  // ---- 19b. the actions on the wave: administrators only, the refusals of the module said as they are
  {
    const asked = []; let fail = null, calming = null;
    const s = await build({ waveLive: { async apply(o) { asked.push(o); if (fail) throw Object.assign(new Error(fail), { code: fail }); return { action: o.action, wave: { stage: 'PreWave', paused: true } }; }, calming: () => calming } });
    const c = (await s.login(MAIN)).cookie, p2 = (await s.login(P2)).cookie, send = (body, cookie = c) => s.call('POST', '/api/admin/wave', { cookie, body });
    assert.strictEqual((await s.call('GET', '/api/status', { cookie: c })).json.waveLive, true);
    for (const action of ['pause', 'resume', 'start-heat', 'start-cold', 'next-stage', 'to-calm']) assert.strictEqual((await send({ action }, p2)).status, 403);
    for (const action of [undefined, 'cancel', 'start', 'start-custom', 'toString', ['pause'], 1]) assert.strictEqual((await send({ action })).status, 400);
    for (const [action, speed] of [['next-stage', 'instant'], ['to-calm', ['fast']], ['to-calm', null], ['to-calm', ''], ['pause', 'fast'], ['start-heat', 'smooth']]) assert.strictEqual((await send({ action, speed })).status, 400);
    assert.deepStrictEqual(asked, [], 'nothing reached the module');
    assert.deepStrictEqual((await send({ action: 'pause' })).json, { ok: true, action: 'pause', wave: { stage: 'PreWave', paused: true }, calming: null });
    for (const [action, speed] of [['next-stage', 'fast'], ['to-calm', 'smooth']]) { await send({ action, speed }); assert.deepStrictEqual(asked.at(-1), { action, speed }); }
    await send({ action: 'to-calm' }); assert.deepStrictEqual(asked.at(-1), { action: 'to-calm' }, 'the module chooses');
    calming = { running: true, stage: 'PreWave', error: null };
    assert.deepStrictEqual((await send({ action: 'to-calm' })).json, { ok: true, action: 'to-calm', wave: { stage: 'PreWave', paused: true }, calming });
    assert.deepStrictEqual((await s.call('GET', '/api/status', { cookie: c })).json.waveCalming, calming);
    for (const [code, status] of [['no_wave', 409], ['wave_running', 409], ['paused', 409], ['stage_ending', 409], ['world_paused', 409], ['already_paused', 409], ['not_paused', 409], ['game_offline', 409], ['busy', 409], ['game_error', 502]]) { fail = code; const r = await send({ action: 'resume' }); assert.deepStrictEqual([r.status, r.json.error], [status, code]); }
    s.close();
    const none = await build({}); assert.strictEqual((await none.call('POST', '/api/admin/wave', { cookie: (await none.login(MAIN)).cookie, body: { action: 'pause' } })).status, 409); none.close();
  }

  // ---- 20. a point of the map over a platform of the save: its height goes with the teleportation
  {
    const calls = [];
    const s = await build({ saveOverride: { ...SAVE, buildingNames: ['DA_Modular_BasePlatform', 'DA_Smelter'], buildings: [[0, 1000, 1000], [1, 5000, 5000]], places: [[4270, 0, 0, 0, 1], [4300, 0, 0, 0, 1]] },
      teleport: { available: () => true, beside: () => null, target: () => ({ zone: 'ground', ground: 3400, z: 3700 }), teleport: async (o) => { calls.push(o.built); return { z: 0 }; } },
      liveOverride: { pointsOfInterest: async () => POIS, time: async () => null, wave: async () => null, players: async () => [{ name: 'Main', id: SAVE.players[0].id, pawn: 'pawn' }] } });
    const c = (await s.login(MAIN)).cookie;
    await s.call('PUT', '/api/admin/settings', { cookie: c, body: { web: { teleport: true } } });
    const send = (x, y, near) => s.call('POST', '/api/admin/teleport', { cookie: c, body: { player: 1, x, y, near } });
    for (const a of [[1050, 1050], [5000, 5100], [9000, 9000], [1050, 1050, true]]) assert.strictEqual((await send(...a)).status, 200);
    assert.deepStrictEqual(calls, [{ top: 4300 }, { top: null }, null, null]);
    s.close();
  }

  console.log('api.test.cjs: all tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
