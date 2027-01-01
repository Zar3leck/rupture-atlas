'use strict';
// Sessions: random tokens, only SHA-256 fingerprints are kept (memory and Web/sessions.json, mode 600).
// 30 days sliding. Also cookie helpers, trusted proxy handling and a login attempt limiter.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const COOKIE = 'sr_session';
const FLASH = 'sr_login';
const DAY = 24 * 3600 * 1000;
const TTL = 30 * DAY;
const SLIDE_AFTER = 3600 * 1000; // renew expiry (and rewrite the file) at most hourly
const MAX_SESSIONS = 2000;

const hash = (token) => crypto.createHash('sha256').update(token).digest('hex');

function normIp(ip) {
  return String(ip || '').replace(/^::ffff:/i, '').toLowerCase();
}

function ipv4ToInt(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}

/** True if ip matches one entry of the list (exact address or IPv4 CIDR). */
function ipInList(ip, list) {
  const a = normIp(ip);
  const ai = ipv4ToInt(a);
  for (const entry of list || []) {
    const e = normIp(entry);
    if (e === a) return true;
    const [net, bits] = e.split('/');
    if (bits !== undefined && ai !== null) {
      const ni = ipv4ToInt(net);
      const b = Number(bits);
      if (ni !== null && Number.isInteger(b) && b >= 0 && b <= 32) {
        const mask = b === 0 ? 0 : (0xffffffff << (32 - b)) >>> 0;
        if (((ai & mask) >>> 0) === ((ni & mask) >>> 0)) return true;
      }
    }
  }
  return false;
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

/** Cookie attributes. secure only if the request really came in HTTPS (see isSecure). */
function cookie(name, value, { secure, maxAgeSec }) {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
}

/** Proxy awareness: forwarded headers count only if the TCP peer is a trusted proxy. */
function createProxyInfo(getTrusted) {
  const fromProxy = (req) => ipInList(req.socket && req.socket.remoteAddress, getTrusted());
  return {
    fromProxy,
    // Address of a proxy that is not declared: it says it carries this request for someone else. Only ever shown to that person.
    undeclared: (req) => (!fromProxy(req) && (req.headers['x-forwarded-for'] || req.headers['x-forwarded-proto']) ? normIp(req.socket && req.socket.remoteAddress) || null : null),
    // HTTPS of this server itself, or of a trusted reverse proxy in front of it.
    isSecure: (req) => Boolean(req.socket && req.socket.encrypted) || (fromProxy(req) && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https'),
    host(req) {
      const fwd = fromProxy(req) && req.headers['x-forwarded-host'];
      return String(fwd || req.headers.host || '').split(',')[0].trim();
    },
    clientIp(req) {
      const peer = normIp(req.socket && req.socket.remoteAddress);
      if (!fromProxy(req)) return peer;
      const chain = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => normIp(s.trim())).filter(Boolean);
      for (let i = chain.length - 1; i >= 0; i -= 1) if (!ipInList(chain[i], getTrusted())) return chain[i];
      return chain[0] || peer;
    },
  };
}

/** Sliding window limiter: at most max hits per windowMs for a key. */
function createLimiter({ max = 10, windowMs = 10 * 60 * 1000, now = () => Date.now() } = {}) {
  const hits = new Map();
  return {
    hit(key) {
      const t = now();
      if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((x) => t - x < windowMs)) hits.delete(k);
      const list = (hits.get(key) || []).filter((x) => t - x < windowMs);
      if (list.length >= max) {
        hits.set(key, list);
        return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((list[0] + windowMs - t) / 1000)) };
      }
      list.push(t);
      hits.set(key, list);
      return { allowed: true, retryAfterSec: 0 };
    },
  };
}

function createSessions({ dir, now = () => Date.now(), persist = true } = {}) {
  const file = dir ? path.join(dir, 'Web', 'sessions.json') : null;
  const map = new Map(); // fingerprint -> {steamId, name, created, lastSeen, expires}
  let timer = null;
  let dirty = false;

  if (persist && file && fs.existsSync(file)) {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [h, s] of Object.entries(data.sessions || {})) {
        if (/^[0-9a-f]{64}$/.test(h) && s && /^7656119\d{10}$/.test(s.steamId) && s.expires > now()) {
          map.set(h, { steamId: s.steamId, name: typeof s.name === 'string' ? s.name.slice(0, 64) : null, created: s.created, lastSeen: s.lastSeen, expires: s.expires });
        }
      }
    } catch { /* unreadable file: start without sessions */ }
  }

  function flush() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!persist || !file || !dirty) return;
    dirty = false;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify({ version: 1, sessions: Object.fromEntries(map) }));
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch { /* platform */ }
  }
  function touch() {
    dirty = true;
    if (!timer) { timer = setTimeout(() => { try { flush(); } catch { /* retried at next change */ } }, 1000); timer.unref(); }
  }

  return {
    COOKIE, FLASH, TTL_SEC: TTL / 1000,
    /** New session. Returns the token (shown once, only its fingerprint is stored). */
    create({ steamId, name }) {
      const t = now();
      for (const [h, s] of map) if (s.expires <= t) map.delete(h);
      if (map.size >= MAX_SESSIONS) {
        const oldest = [...map.entries()].sort((a, b) => a[1].lastSeen - b[1].lastSeen)[0];
        if (oldest) map.delete(oldest[0]);
      }
      const token = crypto.randomBytes(32).toString('base64url');
      map.set(hash(token), { steamId, name: name || null, created: t, lastSeen: t, expires: t + TTL });
      touch();
      return token;
    },
    /** Session for a token, sliding the expiry. Null if unknown or expired. */
    get(token, { slide = true } = {}) {
      if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
      const h = hash(token);
      const s = map.get(h);
      if (!s) return null;
      const t = now();
      if (s.expires <= t) { map.delete(h); touch(); return null; }
      if (slide && t - s.lastSeen > SLIDE_AFTER) { s.lastSeen = t; s.expires = t + TTL; touch(); }
      return { steamId: s.steamId, name: s.name, created: s.created };
    },
    setName(token, name) {
      const s = map.get(hash(token));
      if (s && name && s.name !== name) { s.name = name; touch(); }
    },
    destroy(token) { if (typeof token === 'string' && map.delete(hash(token))) touch(); },
    destroyFor(steamId) { for (const [h, s] of map) if (s.steamId === steamId) map.delete(h); touch(); },
    size: () => map.size,
    flush,
  };
}

module.exports = { createSessions, createLimiter, createProxyInfo, cookie, parseCookies, ipInList, COOKIE, FLASH };
