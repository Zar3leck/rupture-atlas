'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const S = require('../../web/server/sessions.cjs');

const ID = '76561198000000001';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-sess-'));
let clock = Date.parse('2026-12-14T10:00:00Z');
const now = () => clock;
const DAY = 24 * 3600 * 1000;

const s = S.createSessions({ dir, now });
const token = s.create({ steamId: ID, name: 'Test' });
assert.ok(token.length >= 40);
assert.notStrictEqual(token, s.create({ steamId: ID, name: 'Test' }), 'tokens are random');
assert.strictEqual(s.get(token).steamId, ID);
assert.strictEqual(s.get('x'.repeat(43)), null);
assert.strictEqual(s.get(undefined), null);

// Persistence: fingerprints only, never the token, mode 600.
s.flush();
const file = path.join(dir, 'Web', 'sessions.json');
const raw = fs.readFileSync(file, 'utf8');
assert.ok(!raw.includes(token));
assert.ok(raw.includes(crypto.createHash('sha256').update(token).digest('hex')));
if (process.platform !== 'win32') assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
const reloaded = S.createSessions({ dir, now });
assert.strictEqual(reloaded.get(token).steamId, ID, 'session survives a restart');

// 30 days sliding.
clock += 20 * DAY;
assert.ok(s.get(token));
clock += 20 * DAY; // 40 days after creation, 20 after the last use: still alive thanks to sliding
assert.ok(s.get(token));
clock += 31 * DAY;
assert.strictEqual(s.get(token), null, 'expired after 30 days of silence');

// destroy
const t2 = s.create({ steamId: ID });
s.destroy(t2);
assert.strictEqual(s.get(t2), null);
const t3 = s.create({ steamId: ID });
s.destroyFor(ID);
assert.strictEqual(s.get(t3), null);
s.flush();

// Cookie attributes.
const c = S.cookie('sr_session', 'abc', { secure: true, maxAgeSec: 100 });
assert.ok(/HttpOnly/.test(c) && /SameSite=Lax/.test(c) && /; Secure/.test(c) && /Path=\//.test(c));
assert.ok(!/Secure/.test(S.cookie('a', 'b', { secure: false, maxAgeSec: 1 })));
assert.deepStrictEqual(S.parseCookies('a=1; sr_session=tok; b=c=d'), { a: '1', sr_session: 'tok', b: 'c=d' });

// Trusted proxies.
assert.ok(S.ipInList('::ffff:172.17.0.1', ['172.17.0.1']));
assert.ok(S.ipInList('10.1.2.3', ['10.0.0.0/8']));
assert.ok(!S.ipInList('11.1.2.3', ['10.0.0.0/8']));
assert.ok(!S.ipInList('10.1.2.3', []));
let trusted = ['172.17.0.1'];
const proxy = S.createProxyInfo(() => trusted);
const req = (ip, headers) => ({ socket: { remoteAddress: ip }, headers });
assert.strictEqual(proxy.isSecure(req('172.17.0.1', { 'x-forwarded-proto': 'https' })), true);
assert.strictEqual(proxy.isSecure(req('203.0.113.9', { 'x-forwarded-proto': 'https' })), false, 'untrusted peer cannot claim https');
assert.strictEqual(proxy.isSecure(req('172.17.0.1', {})), false);
assert.strictEqual(proxy.host(req('203.0.113.9', { host: 'a.b', 'x-forwarded-host': 'evil' })), 'a.b');
assert.strictEqual(proxy.host(req('172.17.0.1', { host: 'a.b', 'x-forwarded-host': 'sr.example' })), 'sr.example');
assert.strictEqual(proxy.clientIp(req('172.17.0.1', { 'x-forwarded-for': '198.51.100.7' })), '198.51.100.7');
assert.strictEqual(proxy.clientIp(req('203.0.113.9', { 'x-forwarded-for': '198.51.100.7' })), '203.0.113.9');
trusted = [];
assert.strictEqual(proxy.isSecure(req('172.17.0.1', { 'x-forwarded-proto': 'https' })), false);

// Limiter.
const lim = S.createLimiter({ max: 3, windowMs: 1000, now });
assert.ok(lim.hit('ip').allowed && lim.hit('ip').allowed && lim.hit('ip').allowed);
const blocked = lim.hit('ip');
assert.strictEqual(blocked.allowed, false);
assert.ok(blocked.retryAfterSec >= 1);
assert.ok(lim.hit('other').allowed);
clock += 1001;
assert.ok(lim.hit('ip').allowed);

fs.rmSync(dir, { recursive: true, force: true });
console.log('sessions.test.cjs: all tests passed');
