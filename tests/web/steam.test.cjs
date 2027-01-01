'use strict';
const assert = require('node:assert');
const { createSteam } = require('../../web/server/steam.cjs');

const ID = '76561198000000001';
const T0 = Date.parse('2026-12-14T10:00:00Z');
let clock = T0;
const calls = [];
let verdict = 'is_valid:true';
const fakeFetch = async (url, opts) => {
  calls.push({ url, opts });
  if (url.startsWith('https://steamcommunity.com/openid/login')) return { ok: true, text: async () => `ns:http://specs.openid.net/auth/2.0\n${verdict}\n` };
  if (url.includes('/profiles/76561198000000001')) return { ok: true, text: async () => `<profile><steamID64>${ID}</steamID64><steamID><![CDATA[Test <Pilot>]]></steamID></profile>` };
  if (url.includes('/id/pilot')) return { ok: true, text: async () => `<profile><steamID64>76561198000000007</steamID64><steamID>Vanity &amp; Co</steamID></profile>` };
  return { ok: false, text: async () => '' };
};
const steam = createSteam({ fetch: fakeFetch, now: () => clock });
const o = steam.origin('https', 'sr.example.org:8443');

// origin validation
assert.strictEqual(steam.origin('https', 'bad host/x'), null);
assert.strictEqual(steam.origin('ftp', 'a.b'), null);
assert.strictEqual(steam.origin('http', undefined), null);

// login URL
const url = new URL(steam.loginUrl(o));
assert.strictEqual(url.origin + url.pathname, 'https://steamcommunity.com/openid/login');
assert.strictEqual(url.searchParams.get('openid.return_to'), 'https://sr.example.org:8443/auth/steam/return');
assert.strictEqual(url.searchParams.get('openid.realm'), 'https://sr.example.org:8443/');
assert.strictEqual(url.searchParams.get('openid.mode'), 'checkid_setup');
assert.strictEqual(url.searchParams.get('openid.ns'), 'http://specs.openid.net/auth/2.0');

let seq = 0;
function response(over = {}) {
  seq += 1;
  const nonce = `${new Date(clock).toISOString().slice(0, 19)}Zabc${seq}`;
  return {
    'openid.ns': 'http://specs.openid.net/auth/2.0', 'openid.mode': 'id_res',
    'openid.op_endpoint': 'https://steamcommunity.com/openid/login',
    'openid.claimed_id': `https://steamcommunity.com/openid/id/${ID}`,
    'openid.identity': `https://steamcommunity.com/openid/id/${ID}`,
    'openid.return_to': 'https://sr.example.org:8443/auth/steam/return',
    'openid.response_nonce': nonce, 'openid.assoc_handle': '1234567890',
    'openid.signed': 'signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle',
    'openid.sig': 'c2ln', ...over,
  };
}

(async () => {
  // success: verified by a POST check_authentication
  const good = response();
  let r = await steam.verify(good, o);
  assert.deepStrictEqual(r, { ok: true, steamId: ID });
  const post = calls.at(-1);
  assert.strictEqual(post.opts.method, 'POST');
  assert.strictEqual(post.url, 'https://steamcommunity.com/openid/login');
  const sent = new URLSearchParams(post.opts.body);
  assert.strictEqual(sent.get('openid.mode'), 'check_authentication');
  assert.strictEqual(sent.get('openid.sig'), 'c2ln');

  // replay of the same nonce
  r = await steam.verify(good, o);
  assert.deepStrictEqual(r, { ok: false, error: 'replayed' });

  // Steam says invalid
  verdict = 'is_valid:false';
  r = await steam.verify(response(), o);
  assert.deepStrictEqual(r, { ok: false, error: 'invalid' });
  verdict = 'is_valid:true';

  // static checks happen before any network call
  const before = calls.length;
  const cases = {
    bad_return_to: response({ 'openid.return_to': 'https://evil.example/auth/steam/return' }),
    bad_identity: response({ 'openid.claimed_id': 'https://steamcommunity.com/openid/id/123' }),
    bad_identity2: response({ 'openid.claimed_id': 'https://evil.example/openid/id/' + ID }),
    bad_identity3: response({ 'openid.identity': 'https://steamcommunity.com/openid/id/76561198000000002' }),
    bad_response: response({ 'openid.op_endpoint': 'https://evil.example/openid/login' }),
    bad_response2: response({ 'openid.mode': 'cancel' }),
    not_signed: response({ 'openid.signed': 'op_endpoint,claimed_id,identity' }),
    bad_nonce: response({ 'openid.response_nonce': 'garbage' }),
  };
  for (const [name, q] of Object.entries(cases)) {
    r = await steam.verify(q, o);
    assert.strictEqual(r.ok, false, name);
    assert.strictEqual(r.error, name.replace(/\d$/, ''), name);
  }
  // wrong host for the request (return_to of another origin)
  r = await steam.verify(response(), steam.origin('https', 'other.example.org'));
  assert.strictEqual(r.error, 'bad_return_to');
  // duplicated parameter (array) refused
  r = await steam.verify({ ...response(), 'openid.sig': ['a', 'b'] }, o);
  assert.strictEqual(r.error, 'bad_response');
  // stale nonce
  clock = T0 + 60 * 60 * 1000;
  const old = response({ 'openid.response_nonce': '2026-12-14T10:00:00Zold' });
  r = await steam.verify(old, o);
  assert.strictEqual(r.error, 'bad_nonce');
  clock = T0;
  assert.strictEqual(calls.length, before, 'no network call for refused responses');

  // network failure
  const down = createSteam({ fetch: async () => { throw new Error('offline'); }, now: () => clock });
  r = await down.verify(response(), o);
  assert.deepStrictEqual(r, { ok: false, error: 'steam_unavailable' });

  // profile helpers
  assert.strictEqual(await steam.profileName(ID), 'Test Pilot'.replace('Pilot', 'Pilot') && 'Test Pilot');
  assert.strictEqual(await steam.profileName('abc'), null);
  assert.deepStrictEqual(await steam.resolveProfile(ID), { steamId: ID, name: 'Test Pilot' });
  assert.deepStrictEqual(await steam.resolveProfile(`https://steamcommunity.com/profiles/${ID}/`), { steamId: ID, name: 'Test Pilot' });
  assert.deepStrictEqual(await steam.resolveProfile('https://steamcommunity.com/id/pilot'), { steamId: '76561198000000007', name: 'Vanity & Co' });
  assert.strictEqual(await steam.resolveProfile('https://evil.example/profiles/' + ID), null);
  assert.strictEqual(await steam.resolveProfile('http://steamcommunity.com/profiles/' + ID), null);
  assert.strictEqual(await steam.resolveProfile('hello'), null);
  // only steamcommunity.com is ever contacted
  assert.ok(calls.every((c) => c.url.startsWith('https://steamcommunity.com/')));

  console.log('steam.test.cjs: all tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
