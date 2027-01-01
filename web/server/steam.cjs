'use strict';
// Steam sign-in by OpenID 2.0. Only steamcommunity.com is ever contacted.
// fetch is injected (tests use a stub). SteamIDs never reach a log.

const ENDPOINT = 'https://steamcommunity.com/openid/login';
const NS = 'http://specs.openid.net/auth/2.0';
const IDENTIFIER_SELECT = 'http://specs.openid.net/auth/2.0/identifier_select';
const CLAIMED = /^https:\/\/steamcommunity\.com\/openid\/id\/(7656119\d{10})$/;
const NONCE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})Z[\x21-\x7e]{0,100}$/;
const HOST = /^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;
const REQUIRED_SIGNED = ['op_endpoint', 'claimed_id', 'identity', 'return_to', 'response_nonce'];
const NONCE_WINDOW_MS = 10 * 60 * 1000;

function createSteam({ fetch = globalThis.fetch, now = () => Date.now() } = {}) {
  const usedNonces = new Map(); // nonce -> expiry time

  function pruneNonces() {
    const t = now();
    for (const [n, exp] of usedNonces) if (exp < t) usedNonces.delete(n);
  }

  /** Validate the origin the browser used. Returns {scheme, host} or null. */
  function origin(scheme, host) {
    if (!['http', 'https'].includes(scheme) || typeof host !== 'string' || !HOST.test(host)) return null;
    return { scheme, host: host.toLowerCase() };
  }
  const returnTo = (o) => `${o.scheme}://${o.host}/auth/steam/return`;

  /** URL to send the browser to. o = {scheme, host} from origin(). */
  function loginUrl(o) {
    const p = new URLSearchParams({
      'openid.ns': NS, 'openid.mode': 'checkid_setup',
      'openid.return_to': returnTo(o), 'openid.realm': `${o.scheme}://${o.host}/`,
      'openid.identity': IDENTIFIER_SELECT, 'openid.claimed_id': IDENTIFIER_SELECT,
    });
    return `${ENDPOINT}?${p}`;
  }

  /**
   * Verify the return of Steam. query: Map-like of openid.* parameters (strings only).
   * Returns {ok:true, steamId} or {ok:false, error}.
   */
  async function verify(query, o) {
    const q = {};
    for (const [k, v] of Object.entries(query)) {
      if (!k.startsWith('openid.')) continue;
      if (typeof v !== 'string' || v.length > 2048) return { ok: false, error: 'bad_response' };
      q[k] = v;
    }
    if (q['openid.ns'] !== NS || q['openid.mode'] !== 'id_res') return { ok: false, error: 'bad_response' };
    if (q['openid.op_endpoint'] !== ENDPOINT) return { ok: false, error: 'bad_response' };
    const m = CLAIMED.exec(q['openid.claimed_id'] || '');
    if (!m || q['openid.identity'] !== q['openid.claimed_id']) return { ok: false, error: 'bad_identity' };
    if (q['openid.return_to'] !== returnTo(o)) return { ok: false, error: 'bad_return_to' };
    const signed = (q['openid.signed'] || '').split(',');
    if (!REQUIRED_SIGNED.every((f) => signed.includes(f)) || !q['openid.sig'] || !q['openid.assoc_handle']) {
      return { ok: false, error: 'not_signed' };
    }
    const n = NONCE.exec(q['openid.response_nonce'] || '');
    if (!n) return { ok: false, error: 'bad_nonce' };
    const age = now() - Date.parse(`${n[1]}Z`);
    if (!(age > -NONCE_WINDOW_MS && age < NONCE_WINDOW_MS)) return { ok: false, error: 'bad_nonce' };
    pruneNonces();
    const nonce = q['openid.response_nonce'];
    if (usedNonces.has(nonce)) return { ok: false, error: 'replayed' };
    usedNonces.set(nonce, now() + 2 * NONCE_WINDOW_MS); // reserved before the call: no concurrent replay

    const body = new URLSearchParams({ ...q, 'openid.mode': 'check_authentication' });
    let text;
    try {
      const res = await fetch(ENDPOINT, {
        method: 'POST', redirect: 'error',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(), signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return { ok: false, error: 'steam_unavailable' };
      text = await res.text();
    } catch {
      return { ok: false, error: 'steam_unavailable' };
    }
    const valid = String(text).split(/\r?\n/).some((l) => l.trim() === 'is_valid:true');
    return valid ? { ok: true, steamId: m[1] } : { ok: false, error: 'invalid' };
  }

  const clean = (s) => String(s).replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 64);
  const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

  async function profileXml(path) {
    try {
      const res = await fetch(`https://steamcommunity.com/${path}?xml=1`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (!res.ok) return null;
      const xml = String(await res.text()).slice(0, 200000);
      const id = /<steamID64>(7656119\d{10})<\/steamID64>/.exec(xml);
      if (!id) return null;
      const nm = /<steamID>(?:<!\[CDATA\[([\s\S]*?)\]\]>|([^<]*))<\/steamID>/.exec(xml);
      const name = nm ? clean(unxml(nm[1] !== undefined ? nm[1] : nm[2])) : '';
      return { steamId: id[1], name: name || null };
    } catch {
      return null;
    }
  }

  /** Display name of a Steam profile, or null. Public profile page only, no key. */
  async function profileName(steamId) {
    if (!/^7656119\d{10}$/.test(steamId)) return null;
    const p = await profileXml(`profiles/${steamId}`);
    return p && p.steamId === steamId ? p.name : null;
  }

  /**
   * Turn what an administrator typed into {steamId, name}: a SteamID64, a /profiles/<id> link
   * or a /id/<vanity> link (resolved on steamcommunity.com). Returns null if not understood.
   */
  async function resolveProfile(input) {
    const s = String(input || '').trim();
    if (/^7656119\d{10}$/.test(s)) return { steamId: s, name: await profileName(s) };
    let u;
    try { u = new URL(s); } catch { return null; }
    if (u.protocol !== 'https:' || !['steamcommunity.com', 'www.steamcommunity.com'].includes(u.hostname)) return null;
    const byId = /^\/profiles\/(7656119\d{10})\/?$/.exec(u.pathname);
    if (byId) return { steamId: byId[1], name: await profileName(byId[1]) };
    const vanity = /^\/id\/([A-Za-z0-9_-]{2,64})\/?$/.exec(u.pathname);
    return vanity ? profileXml(`id/${vanity[1]}`) : null;
  }

  return { origin, loginUrl, verify, profileName, resolveProfile, ENDPOINT };
}

module.exports = { createSteam, ENDPOINT };
