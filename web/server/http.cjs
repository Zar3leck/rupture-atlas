'use strict';
// HTTP layer: security headers, JSON helpers, safe static files, top level routing.
// Dynamic routes (/auth, /api, /events) are delegated to the api object.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { promisify } = require('node:util');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webp': 'image/webp',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2', '.woff': 'font/woff', '.wav': 'audio/wav',
};

const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
  "font-src 'self'", "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'",
].join('; ');

// Round game icon: the only asset visible without a session (favicon and sign-in page).
const PUBLIC_ASSETS = new Set(['/assets/icons/round-32.png', '/assets/icons/round-96.png']);

function securityHeaders(res) {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  // The interface of a private server is not a page for search engines, even when it is reached from the Internet.
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  // No Cross-Origin-Opener-Policy: browsers ignore it over plain HTTP, the usual
  // access on a home network, and report an error in the console every time.
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
}

function sendJson(res, status, body, headers = {}) {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length, 'Cache-Control': 'no-store', ...headers });
  res.end(data);
}
const sendError = (res, status, error, extra = {}, headers = {}) => sendJson(res, status, { error, ...extra }, headers);

class HttpError extends Error {
  constructor(status, code, extra) { super(code); this.status = status; this.code = code; this.extra = extra || {}; }
}

const BODY_LIMIT = 64 * 1024;
// A save file sent from the interface (PUT /api/import/<id>/sav|met): 64 MiB at most, raw bytes.
const UPLOAD_LIMIT = 64 * 1024 * 1024;
const UPLOAD_PATH = /^\/api\/import\/[A-Za-z0-9]{12,32}\/(sav|met)$/;

/** Start collecting the body at once, so that an early answer (401, 403) never leaves unread bytes on the socket. */
function collectBody(req, limit = BODY_LIMIT) {
  const p = new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'payload_too_large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('error', () => reject(new HttpError(400, 'bad_request')));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });
  p.catch(() => {});
  return p;
}

/** Raw bytes of a save file (content type application/octet-stream). */
async function readRaw(req) {
  if (!/^application\/octet-stream(\s*;|$)/i.test(req.headers['content-type'] || '')) throw new HttpError(415, 'unsupported_media_type');
  return req.bodyPromise || collectBody(req, UPLOAD_LIMIT);
}

/** Read a JSON object body (max 64 KiB, content type application/json). Empty body gives {}. */
async function readJson(req, limit = BODY_LIMIT) {
  const hasBody = Number(req.headers['content-length'] || 0) > 0 || Boolean(req.headers['transfer-encoding']);
  if (hasBody && !/^application\/json(\s*;|$)/i.test(req.headers['content-type'] || '')) throw new HttpError(415, 'unsupported_media_type');
  const buf = await (req.bodyPromise || collectBody(req, limit));
  if (!buf.length) return {};
  try {
    const v = JSON.parse(buf.toString('utf8'));
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('shape');
    return v;
  } catch { throw new HttpError(400, 'invalid_json'); }
}

/**
 * Resolve a URL path to a file under root. Returns the absolute path or null.
 * Refuses: malformed escapes, NUL, backslashes, "." / ".." / hidden segments, symlinks leaving root.
 */
async function resolveSafe(root, urlPath) {
  let decoded;
  try { decoded = decodeURIComponent(urlPath); } catch { return null; }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  const segments = decoded.split('/').filter((s) => s !== '');
  if (segments.some((s) => s.startsWith('.'))) return null; // "." ".." and hidden files
  const full = path.join(root, ...segments);
  try {
    const [realRoot, realFull] = await Promise.all([fs.promises.realpath(root), fs.promises.realpath(full)]);
    if (realFull !== realRoot && !realFull.startsWith(realRoot + path.sep)) return null;
    return realFull;
  } catch { return null; }
}

// Texts are sent compressed (the game data goes from 2.2 MB to 0.3 MB: a phone feels it). Each file is compressed once and kept until it
// changes. Static files only: an answer that carries something private is never compressed.
const gzip = promisify(zlib.gzip), packed = new Map(), PACKED = /^(?:text\/|application\/json|image\/svg)/, PACK_MIN = 1024, PACK_MAX = 8 * 1024 * 1024;
async function compressed(req, target, type, st, etag) {
  if (!PACKED.test(type) || st.size < PACK_MIN || st.size > PACK_MAX || !/\bgzip\b(?!\s*;\s*q=0(?:\.0*)?(?:,|\s|$))/i.test(req.headers['accept-encoding'] || '')) return null;
  const known = packed.get(target);
  if (known && known.etag === etag) return known.data;
  const data = fs.promises.readFile(target).then((b) => gzip(b, { level: 7 })).catch(() => { packed.delete(target); return null; });
  packed.set(target, { etag, data });
  return data;
}

async function serveStatic(req, res, root, urlPath, { cache }) {
  const file = await resolveSafe(root, urlPath);
  let st = null;
  if (file) { try { st = await fs.promises.stat(file); } catch { st = null; } }
  let target = file;
  if (st && st.isDirectory()) {
    target = await resolveSafe(root, `${urlPath.replace(/\/$/, '')}/index.html`);
    st = null;
    if (target) { try { st = await fs.promises.stat(target); } catch { st = null; } }
  }
  if (!target || !st || !st.isFile()) { sendError(res, 404, 'not_found'); return; }
  const type = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  const headers = { 'Content-Type': type, ETag: etag, 'Last-Modified': st.mtime.toUTCString(), 'Cache-Control': cache };
  const inm = req.headers['if-none-match'];
  const ims = req.headers['if-modified-since'];
  if ((inm && inm.split(',').map((s) => s.trim()).includes(etag)) || (!inm && ims && Date.parse(ims) >= Math.floor(st.mtimeMs / 1000) * 1000)) {
    res.writeHead(304, headers); res.end(); return;
  }
  if (PACKED.test(type)) headers.Vary = 'Accept-Encoding';
  const small = await compressed(req, target, type, st, etag);
  if (small) {
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': small.length });
    res.end(req.method === 'HEAD' ? undefined : small); return;
  }
  res.writeHead(200, { ...headers, 'Content-Length': st.size });
  if (req.method === 'HEAD' || !st.size) { res.end(); return; }
  // Exactly the length announced: what a file gains meanwhile would spoil the next answer on this connection, what it loses cuts this one.
  const bytes = fs.createReadStream(target, { end: st.size - 1 });
  bytes.on('error', () => res.destroy()).on('end', () => { if (bytes.bytesRead < st.size) res.destroy(); }).pipe(res);
}

/**
 * Build the request listener.
 * api: { handle(req,res,url) -> Promise<boolean>, isAuthenticated(req) -> Promise<boolean>, isAdmin(req) -> Promise<boolean> }
 */
function createHandler({ publicDir, assetsDir, api, pageBuild, log = () => {} }) {
  return async function handler(req, res) {
    securityHeaders(res);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      let upload = false;
      try { upload = req.method === 'PUT' && UPLOAD_PATH.test(new URL(req.url, 'http://placeholder').pathname); } catch { upload = false; }
      // The size of a save is accepted from an administrator only: anyone else could fill the memory before being refused.
      if (upload) { try { upload = Boolean(await api.isAdmin(req)); } catch { upload = false; } }
      req.bodyPromise = collectBody(req, upload ? UPLOAD_LIMIT : BODY_LIMIT);
    }
    try {
      if (!['GET', 'HEAD', 'POST', 'PUT', 'DELETE'].includes(req.method)) {
        sendError(res, 405, 'method_not_allowed', {}, { Allow: 'GET, HEAD, POST, PUT, DELETE' }); return;
      }
      let url;
      try { url = new URL(req.url, 'http://placeholder'); } catch { sendError(res, 400, 'bad_request'); return; }
      const p = url.pathname;
      if (p === '/events' || p.startsWith('/api/') || p === '/api' || p.startsWith('/auth/')) {
        if (!(await api.handle(req, res, url))) sendError(res, 404, 'not_found');
        return;
      }
      const readOnly = req.method === 'GET' || req.method === 'HEAD';
      if (p === '/assets' || p.startsWith('/assets/')) {
        if (!readOnly) { sendError(res, 405, 'method_not_allowed', {}, { Allow: 'GET, HEAD' }); return; }
        if (!PUBLIC_ASSETS.has(p) && !(await api.isAuthenticated(req))) { sendError(res, 401, 'unauthenticated'); return; }
        const isMap = p.startsWith('/assets/map/');
        // The game data (assets/data/*.json) and the texts of the game change with each image: the browser asks again each time (ETag,
        // 304 when unchanged), so a new text never shows as its key for a day after an update.
        const isData = p.startsWith('/assets/data/') || p === '/assets/game-texts.json';
        await serveStatic(req, res, assetsDir, p.slice('/assets'.length), {
          // Icons and images too: an update shows at once; an unchanged file costs a 304.
          cache: isMap ? 'private, max-age=31536000, immutable' : PUBLIC_ASSETS.has(p) ? 'public, no-cache' : 'private, no-cache',
        });
        return;
      }
      if (!readOnly) { sendError(res, 405, 'method_not_allowed', {}, { Allow: 'GET, HEAD' }); return; }
      if (pageBuild && (p === '/' || p === '/index.html')) {
        const build = pageBuild();
        if (typeof build === 'string' && /^[a-zA-Z0-9._-]+$/.test(build)) {
          const index = await resolveSafe(publicDir, '/index.html');
          if (!index) { sendError(res, 404, 'not_found'); return; }
          const html = (await fs.promises.readFile(index, 'utf8'))
            .replace('<meta name="atlas-page-build" content="">', `<meta name="atlas-page-build" content="${build}">`)
            .replace(/((?:href|src)="(?:css\/[^"?#]+\.css|js\/[^"?#]+\.js))"/g, `$1?v=${build}"`);
          res.writeHead(200, {
            'Content-Type': MIME['.html'], 'Content-Length': Buffer.byteLength(html), 'Cache-Control': 'no-store',
          });
          res.end(req.method === 'HEAD' ? undefined : html);
          return;
        }
      }
      await serveStatic(req, res, publicDir, p === '/' ? '/index.html' : p, { cache: 'no-cache' });
    } catch (e) {
      if (e instanceof HttpError) { if (!res.headersSent) sendError(res, e.status, e.code, e.extra); return; }
      log(`Request failed (${(e && (e.code || e.name)) || 'unknown error'}), details withheld`); // the message could hold a secret
      if (!res.headersSent) sendError(res, 500, 'internal_error'); else res.destroy();
    }
  };
}

module.exports = { createHandler, securityHeaders, sendJson, sendError, readJson, readRaw, resolveSafe, HttpError, MIME, CSP };
