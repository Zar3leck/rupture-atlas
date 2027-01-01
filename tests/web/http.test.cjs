'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createHandler, readJson, sendJson, resolveSafe } = require('../../web/server/http.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-http-'));
const pub = path.join(root, 'public');
const assets = path.join(root, 'assets');
for (const d of ['public/css', 'public/js', 'assets/map/r1/0', 'assets/icons']) fs.mkdirSync(path.join(root, d), { recursive: true });
fs.writeFileSync(path.join(pub, 'index.html'), '<!doctype html><title>shell</title>');
fs.writeFileSync(path.join(pub, 'css', 'style.css'), 'body{}');
fs.writeFileSync(path.join(pub, 'js', 'app.js'), 'void 0');
fs.writeFileSync(path.join(pub, '.secret'), 'hidden');
fs.writeFileSync(path.join(root, 'outside.txt'), 'outside');
fs.writeFileSync(path.join(assets, 'map', 'r1', '0', '1_2.webp'), 'webp');
fs.writeFileSync(path.join(assets, 'icons', 'round-32.png'), 'png');
fs.writeFileSync(path.join(assets, 'icons', 'round-96.png'), 'png');
fs.writeFileSync(path.join(assets, 'icons', 'glyph.png'), 'png');
fs.writeFileSync(path.join(assets, 'game-texts.json'), '{}');
let symlinked = false;
try { fs.symlinkSync(root, path.join(pub, 'escape')); symlinked = true; } catch { /* no privilege on this platform */ }

const api = {
  isAuthenticated: async (req) => req.headers.cookie === 'ok',
  async handle(req, res, url) {
    if (url.pathname === '/api/echo') { sendJson(res, 200, await readJson(req)); return true; }
    if (url.pathname === '/api/boom') throw new Error('secret detail 76561198000000001');
    return false;
  },
};
const logs = [];
const server = http.createServer(createHandler({ publicDir: pub, assetsDir: assets, api, log: (m) => logs.push(m) }));

function req(method, p, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: server.address().port, method, path: p, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('error', reject);
    r.end(body);
  });
}

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));

  // shell and headers
  let r = await req('GET', '/');
  assert.strictEqual(r.status, 200);
  assert.ok(r.body.includes('shell'));
  assert.strictEqual(r.headers['content-type'], 'text/html; charset=utf-8');
  assert.strictEqual(r.headers['x-content-type-options'], 'nosniff');
  assert.strictEqual(r.headers['x-robots-tag'], 'noindex, nofollow');
  assert.strictEqual(r.headers['referrer-policy'], 'same-origin');
  const csp = r.headers['content-security-policy'];
  assert.ok(csp.includes("script-src 'self'") && !/https?:\/\//.test(csp) && csp.includes("object-src 'none'"));
  assert.strictEqual(r.headers['cache-control'], 'no-cache');
  assert.strictEqual((await req('GET', '/css/style.css')).headers['content-type'], 'text/css; charset=utf-8');
  assert.strictEqual((await req('GET', '/js/app.js')).headers['content-type'], 'text/javascript; charset=utf-8');

  // Compressed when the browser takes it, once per version of the file; never a small file, an image or an answer of the interface.
  const big = path.join(pub, 'js', 'big.js'), code = 'let a = 1 // text\n'.repeat(400), gz = { headers: { 'Accept-Encoding': 'gzip, deflate' } };
  fs.writeFileSync(big, code); fs.writeFileSync(path.join(assets, 'icons', 'round-96.png'), 'x'.repeat(5000));
  const raw = (p, h) => new Promise((ok, no) => http.get({ host: '127.0.0.1', port: server.address().port, path: p, headers: h }, (s) => { const c = []; s.on('data', (d) => c.push(d)); s.on('end', () => ok({ h: s.headers, b: Buffer.concat(c) })); }).on('error', no));
  let z = await raw('/js/big.js', gz.headers);
  assert.strictEqual(z.h['content-encoding'], 'gzip'); assert.ok(z.b.length < 300 && /accept-encoding/i.test(z.h.vary));
  assert.strictEqual(require('node:zlib').gunzipSync(z.b).toString(), code);
  z = await raw('/js/big.js', {}); assert.strictEqual(z.h['content-encoding'], undefined); assert.strictEqual(z.b.toString(), code);
  assert.strictEqual((await raw('/js/big.js', { 'Accept-Encoding': 'gzip;q=0' })).h['content-encoding'], undefined);
  fs.writeFileSync(big, code + 'changed()'); z = await raw('/js/big.js', gz.headers);
  assert.ok(require('node:zlib').gunzipSync(z.b).toString().endsWith('changed()'), 'a changed file is compressed again');
  for (const p of ['/css/style.css', '/assets/icons/round-96.png']) assert.strictEqual((await raw(p, gz.headers)).h['content-encoding'], undefined, p);

  // A file that grows while it is being sent: exactly the length announced leaves, or the next answer on the same connection is broken.
  // Counted on the connection itself: an HTTP client may hide what comes after the length.
  const growing = path.join(pub, 'growing.bin'), size = 4 * 1024 * 1024;
  const received = (seen = () => {}) => new Promise((ok, no) => {
    const socket = require('node:net').connect(server.address().port, '127.0.0.1', () => socket.write('GET /growing.bin HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n'));
    let head = '', body = -1, quiet = null;
    socket.on('error', no).on('data', (d) => {
      if (body < 0) { head += d.toString('latin1'); const at = head.indexOf('\r\n\r\n'); if (at < 0) return; body = head.length - at - 4; seen(); } else body += d.length;
      clearTimeout(quiet); quiet = setTimeout(() => { socket.destroy(); ok(body); }, 250);
    });
  });
  fs.writeFileSync(growing, Buffer.alloc(size, 'a'));
  assert.strictEqual(await received(() => fs.appendFileSync(growing, 'more')), size);
  fs.writeFileSync(growing, ''); assert.strictEqual(await received(), 0);

  // ETag / Last-Modified
  const etag = (await req('GET', '/css/style.css')).headers.etag;
  assert.ok(etag);
  r = await req('GET', '/css/style.css', { headers: { 'If-None-Match': etag } });
  assert.strictEqual(r.status, 304);
  const lm = (await req('GET', '/css/style.css')).headers['last-modified'];
  assert.strictEqual((await req('GET', '/css/style.css', { headers: { 'If-Modified-Since': lm } })).status, 304);
  r = await req('HEAD', '/css/style.css');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body, '');

  // path traversal and hidden files
  const bad = ['/../outside.txt', '/%2e%2e/outside.txt', '/..%2foutside.txt', '/css/../../outside.txt', '/css/%2e%2e/%2e%2e/outside.txt',
    '/.secret', '/%2esecret', '/css/.%2e/x', '/..%5coutside.txt', '/%00', '/%zz', '/css/..\\..\\outside.txt', '//..//outside.txt', '/assets/../public/index.html', '/assets/%2e%2e/outside.txt'];
  for (const p of bad) {
    r = await req('GET', p);
    assert.ok([400, 401, 404].includes(r.status), `${p} -> ${r.status}`);
    assert.ok(!r.body.includes('outside') && !r.body.includes('hidden'), p);
  }
  if (symlinked) { r = await req('GET', '/escape/outside.txt'); assert.strictEqual(r.status, 404, 'symlink leaving the root'); }
  assert.strictEqual(await resolveSafe(pub, '/css/style.css'), fs.realpathSync(path.join(pub, 'css', 'style.css')));
  assert.strictEqual(await resolveSafe(pub, '/../x'), null);

  // assets need a session, except the round icon
  for (const p of ['/assets/map/r1/0/1_2.webp', '/assets/game-texts.json', '/assets/icons/glyph.png', '/assets/nothing']) {
    assert.strictEqual((await req('GET', p)).status, 401, p);
  }
  assert.strictEqual((await req('GET', '/assets/icons/round-32.png')).status, 200);
  assert.strictEqual((await req('GET', '/assets/icons/round-96.png')).status, 200);
  r = await req('GET', '/assets/map/r1/0/1_2.webp', { headers: { cookie: 'ok' } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers['content-type'], 'image/webp');
  assert.ok(/immutable/.test(r.headers['cache-control']) && /max-age=31536000/.test(r.headers['cache-control']));
  assert.ok(/private/.test(r.headers['cache-control']), 'game assets are never cached by a shared cache');
  assert.strictEqual((await req('GET', '/assets/game-texts.json', { headers: { cookie: 'ok' } })).headers['cache-control'], 'private, no-cache', 'texts of the game: asked again at each update');
  assert.strictEqual((await req('GET', '/assets/missing.png', { headers: { cookie: 'ok' } })).status, 404);

  // methods
  assert.strictEqual((await req('POST', '/')).status, 405);
  assert.strictEqual((await req('PATCH', '/')).status, 405);
  assert.strictEqual((await req('DELETE', '/assets/icons/glyph.png', { headers: { cookie: 'ok' } })).status, 405);
  assert.strictEqual((await req('GET', '/nothing')).status, 404);
  assert.strictEqual((await req('GET', '/api/unknown')).status, 404, 'delegated to the api, which did not handle it');

  // JSON body reading
  const json = { 'Content-Type': 'application/json' };
  r = await req('POST', '/api/echo', { headers: json, body: '{"a":1}' });
  assert.deepStrictEqual(JSON.parse(r.body), { a: 1 });
  assert.strictEqual((await req('POST', '/api/echo', { headers: json, body: '{bad' })).status, 400);
  assert.strictEqual((await req('POST', '/api/echo', { headers: json, body: '[1]' })).status, 400);
  assert.strictEqual((await req('POST', '/api/echo', { headers: { 'Content-Type': 'text/plain' }, body: 'x' })).status, 415);
  r = await req('POST', '/api/echo', { headers: json, body: JSON.stringify({ x: 'a'.repeat(70000) }) }).catch(() => ({ status: 413 }));
  assert.strictEqual(r.status, 413);
  assert.deepStrictEqual(JSON.parse((await req('POST', '/api/echo')).body), {}, 'empty body is an empty object');

  // internal error: generic answer, nothing leaked
  r = await req('GET', '/api/boom');
  assert.strictEqual(r.status, 500);
  assert.deepStrictEqual(JSON.parse(r.body), { error: 'internal_error' });
  assert.ok(!r.body.includes('7656'));
  assert.ok(logs.length === 1 && !logs[0].includes('7656'), 'the log withholds the error message');

  server.close();
  fs.rmSync(root, { recursive: true, force: true });
  console.log('http.test.cjs: all tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
