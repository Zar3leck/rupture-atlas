'use strict';
// HTTPS of the web interface: plain HTTP for the local network only, HTTPS on the same port.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { isLocalAddress, loadOrCreate, requireHttps } = require('../../web/server/tls.cjs');
const { start } = require('../../web/server/main.cjs');
const { createMockSupervisor } = require('../../web/server/supervisor-client.cjs');

// Local network, this computer, private VPN, IPv6 local ranges: plain HTTP allowed.
for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.9', '172.31.255.1', '192.168.1.44', '169.254.3.3', '100.64.0.1', '100.127.9.9', '::1', '::ffff:192.168.1.10', 'fd12:3456::1', 'fe80::1']) assert.ok(isLocalAddress(ip), ip);
for (const ip of ['8.8.8.8', '203.0.113.7', '172.32.0.1', '100.128.0.1', '2001:db8::1', '', null]) assert.ok(!isLocalAddress(ip), String(ip));

// From the Internet in plain HTTP: sent to HTTPS (same method kept), or refused for a change, never served.
const res = () => ({ code: 0, headers: null, body: '', writeHead(c, h) { this.code = c; this.headers = h; }, end(b) { this.body = b || ''; } });
const proxy = (ip, secure = false) => ({ isSecure: () => secure, clientIp: () => ip, host: () => 'play.example.org:8780' });
const req = (method = 'GET', encrypted = false) => ({ method, url: '/#map?x=1', socket: { encrypted } });
let r = res();
assert.equal(requireHttps(req(), r, proxy('203.0.113.7'), true), true);
assert.equal(r.code, 307); assert.equal(r.headers.Location, 'https://play.example.org:8780/#map?x=1');
r = res(); assert.equal(requireHttps(req('POST'), r, proxy('203.0.113.7'), true), true); assert.equal(r.code, 403);
r = res(); assert.equal(requireHttps(req(), r, proxy('203.0.113.7'), false), true); assert.equal(r.code, 403, 'no HTTPS: the Internet is refused');
assert.equal(requireHttps(req(), res(), proxy('192.168.1.44'), true), false, 'local network in HTTP');
assert.equal(requireHttps(req('GET', true), res(), proxy('203.0.113.7'), true), false, 'already HTTPS');
assert.equal(requireHttps(req(), res(), proxy('203.0.113.7', true), true), false, 'HTTPS reverse proxy in front');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-tls-'));
  try {
    // No openssl: no HTTPS, a warning, the interface still serves the local network.
    const warned = [];
    assert.equal(loadOrCreate(path.join(dir, 'none'), (m) => warned.push(m), () => { throw new Error('no openssl'); }), null);
    assert.match(warned[0], /HTTPS is not available/);
    const creds = loadOrCreate(path.join(dir, 'Web', 'tls'));
    if (!creds) { console.log('SKIP: openssl is not available here, the HTTPS server is not started'); return; }
    assert.ok(fs.existsSync(path.join(dir, 'Web', 'tls', 'cert.pem')));
    fs.mkdirSync(path.join(dir, 'webroot', 'public'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'webroot', 'public', 'index.html'), 'shell');
    const logs = [];
    const app = await start({
      env: { ADMIN_STEAM_ID: '76561198000000001', SR_SERVER_FILES: dir }, serverFiles: dir, host: '127.0.0.1', port: 0, log: (m) => logs.push(m),
      webRoot: path.join(dir, 'webroot'), save: { load: async () => null, fogTiles: () => null },
      live: { pointsOfInterest: async () => null, players: async () => null, wave: async () => null },
      supervisor: createMockSupervisor({ status: { ok: true, game: 'stopped', players: 0 } }),
    });
    try {
      assert.ok(logs.some((m) => /and https:\/\/127\.0\.0\.1:\d+/.test(m)), logs.join('\n'));
      const get = (mod, opts) => new Promise((ok, no) => mod.get({ host: '127.0.0.1', port: app.port, path: '/', ...opts }, (rs) => { let b = ''; rs.on('data', (c) => { b += c; }); rs.on('end', () => ok({ status: rs.statusCode, body: b })); }).on('error', no));
      assert.equal((await get(http)).body, 'shell', 'HTTP on the port, from this computer');
      assert.equal((await get(https, { rejectUnauthorized: false })).body, 'shell', 'HTTPS on the same port');
      // Fingerprint of the page files: given to every page, it changes with any file of web/public (automatic reload).
      const { pageBuild } = require('../../web/server/main.cjs');
      const session = JSON.parse((await get(http, { path: '/api/session' })).body);
      assert.match(session.pageBuild, /^[0-9a-f]{16}$/);
      assert.equal(session.pageBuild, pageBuild(path.join(dir, 'webroot', 'public')));
      fs.writeFileSync(path.join(dir, 'webroot', 'public', 'index.html'), 'shell v2');
      assert.notEqual(pageBuild(path.join(dir, 'webroot', 'public')), session.pageBuild);
    } finally { await app.stop(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  console.log('PASS: local addresses, HTTPS required from the Internet, HTTP and HTTPS on one port, self-signed certificate');
})().catch((e) => { console.error(e); process.exit(1); });
