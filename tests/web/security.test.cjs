'use strict';
// Security pass of 22 December 2026: each case plays the attack, then the same action by the right person.
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { createApi } = require('../../web/server/api.cjs');
const { createHandler } = require('../../web/server/http.cjs');
const { createSessions, createLimiter, createProxyInfo, COOKIE } = require('../../web/server/sessions.cjs');
const { createStore } = require('../../web/server/settings.cjs');
const { createSteam } = require('../../web/server/steam.cjs');
const { dualServer } = require('../../web/server/tls.cjs');
const { isAllowedHost, parseHosts, isLocalHost } = require('../../web/server/hosts.cjs');
const { discoveredPart } = require('../../web/server/map-view.cjs');

const MAIN = '76561190000000001', ADM = '76561190000000002', PLAYER = '76561190000000003';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-sec-'));
fs.writeFileSync(path.join(dir, 'Password.json'), '{}');
const pub = path.join(dir, 'public'); fs.mkdirSync(pub); fs.writeFileSync(path.join(pub, 'index.html'), 'shell');

// ---- addresses
for (const h of ['192.168.1.50:8780', '10.0.0.4', 'localhost:8780', 'tower', 'tower.local:8780', '[::1]:8780', '127.0.0.1']) assert.equal(isLocalHost(h), true, h);
for (const h of ['evil.example', '203.0.113.7:8780', 'local.evil.example', '192.168.1.50.evil.example', '', 'evil.example:80']) assert.equal(isLocalHost(h), false, h || 'empty');
assert.deepEqual(parseHosts('https://Atlas.Example.com/x, b.example:8443'), ['atlas.example.com', 'b.example']);
assert.equal(isAllowedHost('atlas.example.com:443', ['atlas.example.com']), true);
assert.equal(isAllowedHost('203.0.113.7:8780', [], '203.0.113.7'), true, 'the public address of this server');
assert.equal(isAllowedHost('203.0.113.8', [], '203.0.113.7'), false);

// ---- the discovered part of a save: two cells apart, one network, one base core out of sight
const cellX = -480000 + 781.25 * 10 + 5, cellY = -380000 + 781.25 * 10 + 5, fog = new Uint8Array(768 * 768);
fog[10 * 768 + 10] = 255;
const SAVE = {
  saveTimestamp: '20261222170000', players: [{ id: PLAYER, position: null }], world: { geoscanners: [{ state: 'Charged' }] },
  buildingNames: ['DA_Wall', 'DA_BaseCore', 'DA_Foundable_Lootbox', 'DA_Solar'],
  buildings: [[2, 0, 0, 0], [2, cellX, cellY, 1], [1, 5000, 5000], [3, 100, 100], [3, cellX, cellY], [0, 200, 200]],
  loot: [{ items: [['I_Secret', 1]] }, { items: [['I_Mine', 2]] }], grids: { 3: 7, 4: 7, 5: 8 }, machines: { 0: { recipe: 'CR_Secret' }, 4: { recipe: 'CR_Mine' } },
  labels: { 0: 'Secret', 4: 'Mine' }, indoor: { 0: 5000 }, rails: [{ kind: 'T1', pts: [[0, 0], [10, 10]] }, { kind: 'T1', pts: [[0, 0], [cellX, cellY]] }],
};
const part = discoveredPart(SAVE, fog);
assert.deepEqual(part.buildings, [[2, cellX, cellY, 0], [1, 5000, 5000], [3, null, null], [3, cellX, cellY]]);
assert.deepEqual([part.loot, part.grids, part.machines, part.labels, part.rails.length], [[SAVE.loot[1]], { 2: 7, 3: 7 }, { 3: { recipe: 'CR_Mine' } }, { 3: 'Mine' }, 1]);
assert.deepEqual(discoveredPart(SAVE, null).buildings, [[1, 5000, 5000]], 'nothing discovered: the base cores only');

(async () => {
  const settings = createStore(dir, {});
  settings.addAdmin(ADM);
  const sessions = createSessions({ dir });
  let nonce = 0;
  const steam = createSteam({ fetch: async (url) => ({ ok: true, text: async () => (String(url).includes('openid/login') ? 'ns:x\nis_valid:true\n' : '<profile></profile>') }) });
  const api = createApi({
    settings, sessions, steam, supervisor: { request: async () => ({ ok: true, game: 'offline', address: '203.0.113.7:7777' }) },
    save: { load: async () => SAVE, fogTiles: () => fog }, live: { pointsOfInterest: async () => [], players: async () => [] },
    knownPlayerIds: () => [PLAYER], adminSteamId: MAIN, proxy: createProxyInfo(() => []), limiter: createLimiter({ max: 1000 }), log: () => {}, serverFiles: dir, trackMs: 0,
  });
  const server = http.createServer(createHandler({ publicDir: pub, assetsDir: pub, api }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const call = (method, p, { cookie = '', host = `127.0.0.1:${port}`, body, type = 'application/json' } = {}) => new Promise((resolve, reject) => {
    const headers = { host, cookie, 'X-Requested-With': 'sr-web', Origin: `http://${host}` };
    if (body) { headers['Content-Type'] = type; headers['Content-Length'] = body.length; }
    // One connection per request: a refused upload makes the server close its connection, and a request sent on that same kept-alive
    // connection at that moment was lost (ECONNRESET, about one run of the tests in twenty).
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers, agent: false }, (res) => {
      const c = []; res.on('data', (d) => c.push(d)); res.on('error', reject);
      res.on('end', () => { const text = Buffer.concat(c).toString(); let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, headers: res.headers, json }); });
    });
    r.on('error', reject); r.end(body);
  });
  const as = (id) => `${COOKIE}=${sessions.create({ steamId: id, name: 'x' })}`;
  // What Steam answers for the main administrator signing in at this host.
  const proof = (host) => `/auth/steam/return?${new URLSearchParams({
    'openid.ns': 'http://specs.openid.net/auth/2.0', 'openid.mode': 'id_res', 'openid.op_endpoint': 'https://steamcommunity.com/openid/login',
    'openid.claimed_id': `https://steamcommunity.com/openid/id/${MAIN}`, 'openid.identity': `https://steamcommunity.com/openid/id/${MAIN}`,
    'openid.return_to': `http://${host}/auth/steam/return`, 'openid.response_nonce': `${new Date().toISOString().slice(0, 19)}Zn${++nonce}`, 'openid.assoc_handle': '1',
    'openid.signed': 'signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle', 'openid.sig': 'c2ln' })}`;
  const opened = (r) => (r.headers['set-cookie'] || []).some((c) => /^sr_session=[^;]{20,}/.test(c));
  try {
    // 1. A proof made for another site, replayed here with the name of that site.
    let r = await call('GET', proof('evil.example'), { host: 'evil.example' });
    assert.equal(opened(r), false, 'no session from the proof of another site');
    const flash = r.headers['set-cookie'][0].split(';')[0];
    assert.equal((await call('GET', '/api/session', { host: 'evil.example', cookie: flash })).json.error, 'address_not_declared');
    assert.equal(/steamcommunity/.test((await call('GET', '/auth/steam', { host: 'evil.example' })).headers.location), false);
    assert.equal(opened(await call('GET', proof('192.168.1.50:8780'), { host: '192.168.1.50:8780' })), true, 'local network');
    assert.equal(opened(await call('GET', proof('203.0.113.7:8780'), { host: '203.0.113.7:8780' })), true, 'public IP address of the server');
    // Another account signed in there does not declare an address, the main administrator does (session older than this rule).
    await call('GET', '/api/session', { host: 'atlas.example.com', cookie: as(ADM) });
    assert.equal(settings.get().web.publicHosts, '');
    await call('GET', '/api/session', { host: 'atlas.example.com', cookie: as(MAIN) });
    assert.equal(settings.get().web.publicHosts, 'atlas.example.com');
    assert.equal(opened(await call('GET', proof('atlas.example.com'), { host: 'atlas.example.com' })), true, 'declared address');
    const put = (id) => call('PUT', '/api/admin/settings', { cookie: as(id), body: Buffer.from('{"web":{"publicHosts":"evil.example"}}') });
    assert.deepEqual([(await put(ADM)).status, (await put(MAIN)).status], [403, 200], 'set by the main administrator only');

    // 2. The size of a save, from someone who may not send one.
    const big = Buffer.alloc(1024 * 1024), up = '/api/import/abcdefABCDEF1234/sav', octets = 'application/octet-stream';
    for (const cookie of ['', as(PLAYER)]) {
      const refused = await call('PUT', up, { cookie, body: big, type: octets }).then((x) => x.status, () => 'closed');
      assert.ok(['closed', 401, 403, 413].includes(refused), `refused: ${refused}`);
    }
    const sent = await call('PUT', up, { cookie: as(MAIN), body: big, type: octets });
    assert.ok(![401, 413].includes(sent.status), `read for the main administrator: ${sent.status}`);

    // 3. The map of a player limited to their own discovery.
    settings.update({ web: { wholeMapForPlayers: false } });
    const mine = (await call('GET', '/api/map', { cookie: as(PLAYER) })).json;
    assert.deepEqual([mine.buildings, mine.loot, mine.indoor, mine.geoscanners], [part.buildings, part.loot, {}, []]);
    assert.equal(JSON.stringify(mine).includes('Secret'), false);
    assert.equal((await call('GET', '/api/map', { cookie: as(ADM) })).json.buildings.length, SAVE.buildings.length);

    // 4. Streams: twelve for one person, the others still get theirs.
    const open = [], stream = (id) => new Promise((resolve, reject) => {
      const q = http.get({ host: '127.0.0.1', port, path: '/events', headers: { cookie: as(id) } }, (res) => { res.resume(); res.on('error', () => {}); resolve(res.statusCode); });
      q.on('error', reject); open.push(q);
    });
    const got = [];
    for (let i = 0; i < 13; i++) got.push(await stream(PLAYER));
    assert.deepEqual([got.filter((c) => c === 200).length, got[12], await stream(ADM)], [12, 503, 200]);
    for (const q of open) { q.on('error', () => {}); q.destroy(); }

    // 5. A connection that never speaks is closed.
    const quiet = dualServer(http.createServer((_, res) => res.end('ok')), null, 200);
    await new Promise((x) => quiet.listen(0, '127.0.0.1', x));
    await new Promise((resolve, reject) => {
      const s = net.connect(quiet.address().port, '127.0.0.1'), late = setTimeout(() => reject(new Error('still open')), 3000);
      s.on('error', () => {}); s.on('close', () => { clearTimeout(late); resolve(); });
    });
    quiet.close();
    console.log('PASS: sign-in only at the declared addresses, large bodies from administrators only, undiscovered map kept on the server, streams per person, silent connections');
  } finally {
    api.close(); server.close(); server.closeAllConnections(); sessions.flush(); fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });
