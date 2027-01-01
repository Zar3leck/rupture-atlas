'use strict';
// Client of the container supervisor: Unix socket, one JSON request per line, one JSON reply per line.
// request() resolves with the reply object (including {ok:false,error}) and only rejects on transport
// problems, with err.code in SUPERVISOR_UNAVAILABLE | SUPERVISOR_TIMEOUT | SUPERVISOR_BAD_REPLY.
// Arguments are never written to any log or error message (they can carry a password).

const net = require('node:net');

const MAX_REPLY = 4 * 1024 * 1024;

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

function createSupervisorClient({ socketPath = '/tmp/sr-supervisor.sock', timeoutMs = 10000 } = {}) {
  function request(cmd, args = {}, opts = {}) {
    const limit = opts.timeoutMs || timeoutMs;
    return new Promise((resolve, reject) => {
      if (typeof cmd !== 'string' || !/^[a-z-]{1,32}$/.test(cmd)) { reject(fail('SUPERVISOR_BAD_REQUEST', 'Invalid command name')); return; }
      const payload = `${JSON.stringify({ ...args, cmd })}\n`;
      let buf = '';
      let done = false;
      const sock = net.createConnection(socketPath);
      const finish = (err, value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        sock.destroy();
        if (err) reject(err); else resolve(value);
      };
      const timer = setTimeout(() => finish(fail('SUPERVISOR_TIMEOUT', 'The supervisor did not answer in time')), limit);
      sock.setEncoding('utf8');
      sock.on('connect', () => sock.write(payload));
      sock.on('data', (chunk) => {
        buf += chunk;
        if (buf.length > MAX_REPLY) { finish(fail('SUPERVISOR_BAD_REPLY', 'The supervisor reply is too large')); return; }
        const nl = buf.indexOf('\n');
        if (nl < 0) return;
        try {
          const reply = JSON.parse(buf.slice(0, nl));
          if (reply === null || typeof reply !== 'object' || Array.isArray(reply)) throw new Error('shape');
          finish(null, reply);
        } catch {
          finish(fail('SUPERVISOR_BAD_REPLY', 'The supervisor reply is not valid JSON'));
        }
      });
      sock.on('error', () => finish(fail('SUPERVISOR_UNAVAILABLE', 'The supervisor is not reachable')));
      sock.on('end', () => finish(fail('SUPERVISOR_BAD_REPLY', 'The supervisor closed the connection without a reply')));
    });
  }
  return { request };
}

/**
 * Test double. handlers: { cmd: (args) => reply | Promise<reply> | throws }.
 * Unknown commands answer {ok:false,error:'unknown command'}. calls records {cmd,args}.
 */
function createMockSupervisor(handlers = {}) {
  const calls = [];
  return {
    calls,
    async request(cmd, args = {}) {
      calls.push({ cmd, args });
      const h = handlers[cmd];
      if (!h) return { ok: false, error: 'unknown command' };
      return typeof h === 'function' ? h(args) : h;
    },
  };
}

module.exports = { createSupervisorClient, createMockSupervisor };
