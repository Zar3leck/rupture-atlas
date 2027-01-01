'use strict';
// HTTPS for the web interface: one port serves HTTP and HTTPS. Plain HTTP is for the
// local network only; a visitor from the Internet is sent to https:// on the same port. Without a certificate of
// their own, the server uses a self-signed one made at the first start: the browser warns, the connection is encrypted.
//
//   Web/tls/key.pem, Web/tls/cert.pem   kept in the data folder (mode 600), replaced by your own files if you want

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function v4(ip) {
  const p = String(ip).split('.').map(Number);
  return p.length === 4 && p.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? p : null;
}
/** Local network, this computer, private VPN: plain HTTP stays allowed. */
function isLocalAddress(ip) {
  const a = String(ip || '').replace(/^::ffff:/i, '').toLowerCase();
  const p = v4(a);
  if (p) {
    return p[0] === 10 || p[0] === 127 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168)
      || (p[0] === 169 && p[1] === 254) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127);
  }
  return a === '::1' || /^f[cd][0-9a-f]{2}:/.test(a) || /^fe[89ab][0-9a-f]:/.test(a);
}

/** Key and certificate: the files of Web/tls, created once with openssl when absent. Null if not possible. */
function loadOrCreate(dir, log = () => {}, run = execFileSync) {
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  try { return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) }; } catch { /* first start */ }
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    run('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-sha256', '-days', '3650',
      '-keyout', key, '-out', cert, '-subj', '/CN=Rupture Atlas', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' });
    fs.chmodSync(key, 0o600);
    log('A self-signed certificate was created for HTTPS (Web/tls). Browsers show a warning for it; your own certificate can replace these files.');
    return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  } catch {
    log('Warning: HTTPS is not available (the certificate could not be created). Only the local network can use the interface.');
    return null;
  }
}

/**
 * A TCP server that hands each connection to the HTTPS server when it starts with a TLS handshake (byte 22), to the
 * HTTP server otherwise.
 */
function dualServer(httpServer, httpsServer, firstByteMs = 15000) {
  return net.createServer({ pauseOnConnect: true }, (socket) => {
    // A connection that never says anything is closed; the HTTP servers have their own delays afterwards.
    const silent = setTimeout(() => socket.destroy(), firstByteMs);
    silent.unref();
    socket.once('close', () => clearTimeout(silent));
    socket.once('data', (first) => {
      clearTimeout(silent);
      socket.pause();
      socket.unshift(first);
      (httpsServer && first[0] === 22 ? httpsServer : httpServer).emit('connection', socket);
      process.nextTick(() => socket.resume());
    });
    socket.on('error', () => socket.destroy());
    socket.resume();
  });
}

/**
 * Plain HTTP from outside the local network: sent to the same address in HTTPS (307 keeps the method). Requests that
 * came through a trusted reverse proxy are judged on what the proxy says (X-Forwarded-Proto, X-Forwarded-For).
 * Returns true when the request was answered here.
 */
function requireHttps(req, res, proxy, httpsAvailable) {
  if (req.socket.encrypted || proxy.isSecure(req)) return false;
  if (isLocalAddress(proxy.clientIp(req))) return false;
  const host = String(proxy.host(req) || '').replace(/[^A-Za-z0-9.:[\]-]/g, '');
  if (httpsAvailable && host && req.method !== 'POST' && req.method !== 'PUT' && req.method !== 'DELETE') {
    res.writeHead(307, { Location: `https://${host}${req.url}`, 'Cache-Control': 'no-store' });
    res.end();
    return true;
  }
  res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(httpsAvailable && host ? `Use https://${host}${String(req.url).split('?')[0]}\n` : 'This interface is reachable from the local network only, or through HTTPS.\n');
  return true;
}

module.exports = { isLocalAddress, loadOrCreate, dualServer, requireHttps };
