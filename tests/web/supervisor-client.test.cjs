'use strict';
const assert = require('node:assert');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { createSupervisorClient, createMockSupervisor } = require('../../web/server/supervisor-client.cjs');

const sockPath = process.platform === 'win32'
  ? `\\\\.\\pipe\\sr-sup-test-${process.pid}`
  : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sr-sup-')), 's.sock');

(async () => {
  const seen = [];
  const server = net.createServer((c) => {
    let b = '';
    c.setEncoding('utf8');
    c.on('data', (d) => {
      b += d;
      if (!b.includes('\n')) return;
      const req = JSON.parse(b.split('\n')[0]);
      seen.push(req);
      if (req.cmd === 'status') c.write(`${JSON.stringify({ ok: true, game: 'online', players: 2 })}\n`);
      else if (req.cmd === 'worlds') { c.write('{"ok":true,'); setTimeout(() => c.write('"worlds":[]}\n'), 20); }
      else if (req.cmd === 'save') c.write(`${JSON.stringify({ ok: false, error: 'game is stopped' })}\n`);
      else if (req.cmd === 'log') c.write('not json\n');
      else if (req.cmd === 'chat') c.end();
      // 'stop' never answers: timeout
    });
  });
  await new Promise((r) => server.listen(sockPath, r));

  const client = createSupervisorClient({ socketPath: sockPath, timeoutMs: 300 });
  assert.deepStrictEqual(await client.request('status'), { ok: true, game: 'online', players: 2 });
  assert.deepStrictEqual(await client.request('use-world', { name: 'R-1' }).catch((e) => e.code), 'SUPERVISOR_TIMEOUT');
  assert.deepStrictEqual(seen.at(-1), { name: 'R-1', cmd: 'use-world' });
  // reply split in two chunks
  assert.deepStrictEqual(await client.request('worlds'), { ok: true, worlds: [] });
  // refusal comes back as a normal reply
  assert.deepStrictEqual(await client.request('save'), { ok: false, error: 'game is stopped' });
  // garbage, closed connection, timeout
  await assert.rejects(client.request('log'), (e) => e.code === 'SUPERVISOR_BAD_REPLY');
  await assert.rejects(client.request('chat'), (e) => e.code === 'SUPERVISOR_BAD_REPLY');
  await assert.rejects(client.request('stop'), (e) => e.code === 'SUPERVISOR_TIMEOUT');
  // per-call delay
  await assert.rejects(client.request('stop', {}, { timeoutMs: 50 }), (e) => e.code === 'SUPERVISOR_TIMEOUT');
  // the command name is checked, arguments never appear in errors
  await assert.rejects(client.request('bad cmd'), (e) => e.code === 'SUPERVISOR_BAD_REQUEST');
  const err = await createSupervisorClient({ socketPath: sockPath + '-missing' }).request('password', { kind: 'player', value: 'S3cret-value' }).catch((e) => e);
  assert.strictEqual(err.code, 'SUPERVISOR_UNAVAILABLE');
  assert.ok(!String(err.message).includes('S3cret-value'));
  server.close();

  // Mock
  const mock = createMockSupervisor({ status: { ok: true, game: 'stopped' }, save: (a) => ({ ok: true, file: a.x }) });
  assert.deepStrictEqual(await mock.request('status'), { ok: true, game: 'stopped' });
  assert.deepStrictEqual(await mock.request('save', { x: 'f' }), { ok: true, file: 'f' });
  assert.strictEqual((await mock.request('nope')).ok, false);
  assert.strictEqual(mock.calls.length, 3);

  console.log('supervisor-client.test.cjs: all tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
