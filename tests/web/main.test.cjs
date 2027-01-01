'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { start, findSaveFile, buildLive, buildSave } = require('../../web/server/main.cjs');
const { createMockSupervisor } = require('../../web/server/supervisor-client.cjs');

const ADMIN = '76561198000000001';
const get = (port, p) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: p, agent: false }, (res) => {
    const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(c).toString() }));
  }).on('error', reject);
});

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-main-'));

  // Save file lookup: the newest AutoSave0.sav of any session folder.
  assert.strictEqual(findSaveFile(dir), null);
  const sg = path.join(dir, 'StarRupture', 'Saved', 'SaveGames');
  fs.mkdirSync(path.join(sg, 'old'), { recursive: true });
  fs.mkdirSync(path.join(sg, 'new'), { recursive: true });
  fs.mkdirSync(path.join(sg, 'empty'), { recursive: true });
  fs.writeFileSync(path.join(sg, 'old', 'AutoSave0.sav'), 'a');
  fs.writeFileSync(path.join(sg, 'new', 'AutoSave0.sav'), 'b');
  fs.utimesSync(path.join(sg, 'old', 'AutoSave0.sav'), new Date(2020, 1, 1), new Date(2020, 1, 1));
  assert.strictEqual(findSaveFile(dir), path.join(sg, 'new', 'AutoSave0.sav'));

  // Adapters for the lot A modules: {available:false} becomes null, data is unwrapped.
  const liveMod = { createLive: () => ({
    pointsOfInterest: async () => ({ available: true, pois: [{ name: 'p' }] }),
    players: async () => ({ available: false, error: 'down' }),
    wave: async () => ({ available: true, wave: { phase: 'Calm' } }),
    cores: async () => ({ available: true, cores: [{ x: 1, y: 2, infection: 1.3 }], ageSec: 4 }),
    profile: (player, world, since) => player.pawn === 'pawn' && world === 'test' && since === 'start' ? { vitals: { energy: [150] } } : null,
    map: (world, since) => world === 'test' && since === 'start' ? { radiation: 0 } : null,
  }) };
  const lv = buildLive(liveMod);
  assert.deepStrictEqual(await lv.pointsOfInterest(), { available: true, loading: false, pois: [{ name: 'p' }] });
  assert.strictEqual(await lv.players(), null);
  assert.deepStrictEqual(await lv.wave(), { phase: 'Calm' });
  // Every reading the API asks for reaches it: the cores, then the Geo Scanners were read in the
  // game but forgotten here, so the page of the real server never showed them.
  {
    const apiText = require('node:fs').readFileSync(require.resolve('../../web/server/api.cjs'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    const asked = [...new Set([...apiText.matchAll(/\blive\.([a-zA-Z]+)(?=\??\.?\()/g)].map((m) => m[1]))];
    assert.ok(asked.length > 8 && asked.includes('geoscanners'));
    const given = Object.fromEntries(asked.map((k) => [k, () => ({ available: true, mark: k })]));
    const built = buildLive(given);
    for (const k of asked) assert.strictEqual(typeof built[k], 'function', `live.${k} is asked by the API and missing in buildLive`);
    assert.strictEqual(built.geoscanners('W', 'S').mark, 'geoscanners');
    // The same for what the actions in the running game are given (start(), below in main.cjs): without it they are silently absent.
    const mainText = require('node:fs').readFileSync(require.resolve('../../web/server/main.cjs'), 'utf8');
    const used = [...new Set([...mainText.matchAll(/typeof live\.([a-zA-Z]+) === 'function'/g)].map((m) => m[1]))];
    assert.ok(used.includes('waveAgain') && used.includes('serial'));
    const real = buildLive(require('../../web/server/live.cjs'));
    for (const k of used) assert.strictEqual(typeof real[k], 'function', `live.${k} is needed by an action and missing in buildLive`);
  }
  assert.strictEqual(await buildLive(null).wave(), null);
  // The live infection of the base cores reaches the API on the real server too (it was missing).
  assert.deepStrictEqual(await lv.cores(), { available: true, cores: [{ x: 1, y: 2, infection: 1.3 }], ageSec: 4 });
  assert.deepStrictEqual(lv.profile({ pawn: 'pawn' }, 'test', 'start'), { vitals: { energy: [150] } });
  assert.strictEqual(lv.profile({ pawn: 'pawn' }, 'test', 'old-start'), null);
  assert.deepStrictEqual(lv.map('test', 'start'), { radiation: 0 });
  const reads = [];
  const sv = buildSave(dir, {}, { readSave: async (f) => { reads.push(f); return { players: [] }; }, fogGrid: () => 'grid', savePath: () => path.join(dir, 'missing.sav') });
  assert.strictEqual(await sv.load(), null, 'a world named by DSSettings and never saved has no save, never the save of another world');
  assert.strictEqual(reads.length, 0);
  const unnamed = buildSave(dir, {}, { readSave: async (f) => { reads.push(f); return { players: [] }; }, savePath: () => { throw Error('DSSettings.txt is missing') } });
  assert.deepStrictEqual(await unnamed.load(), { players: [] });
  assert.strictEqual(reads[0], path.join(sg, 'new', 'AutoSave0.sav'), 'falls back to the newest save only without DSSettings');
  assert.strictEqual(sv.fogTiles({}), 'grid');
  assert.strictEqual(await buildSave(dir, {}, null).load(), null);

  // In-process start with doubles.
  const logs = [];
  let loads = 0;
  const app = await start({
    env: { ADMIN_STEAM_ID: ADMIN, JOIN_PASSWORD: 'None', SR_SERVER_FILES: dir },
    serverFiles: dir, host: '127.0.0.1', port: 0, log: (m) => logs.push(m),
    webRoot: path.join(dir, 'webroot'),
    save: { load: async () => { loads += 1; return { players: [{ id: '76561198000000002' }] }; }, fogTiles: () => new Uint8Array(1) },
    live: { pointsOfInterest: async () => null, players: async () => null, wave: async () => null },
    supervisor: createMockSupervisor({ status: { ok: true, game: 'stopped', players: 0 } }),
  });
  assert.ok(app.port > 0);
  assert.ok(logs.some((m) => /Web interface ready on http:\/\/127\.0\.0\.1:\d+/.test(m)));
  assert.ok(logs.some((m) => /Settings file created/.test(m)));
  assert.ok(fs.existsSync(path.join(dir, 'Web', 'settings.json')));
  assert.strictEqual(app.settings.get().server.joinPassword, 'none');
  { const s = JSON.parse((await get(app.port, '/api/session')).text); assert.strictEqual(s.user, null); assert.match(s.pageBuild, /^[0-9a-f]{16}$/, 'fingerprint of the page files'); }
  assert.strictEqual((await get(app.port, '/api/status')).status, 401);
  assert.strictEqual((await get(app.port, '/assets/x')).status, 401);
  assert.ok(!logs.join('\n').includes(ADMIN));
  await app.stop();
  await assert.rejects(get(app.port, '/api/session'));

  // Second start: a variable changed in Docker since then is followed, and the log says so.
  const logs2 = [];
  const app2 = await start({
    env: { ADMIN_STEAM_ID: 'oops', JOIN_PASSWORD: 'Required' }, serverFiles: dir, host: '127.0.0.1', port: 0, log: (m) => logs2.push(m),
    webRoot: path.join(dir, 'webroot'),
    save: { load: async () => null, fogTiles: () => null }, live: { pointsOfInterest: async () => null, players: async () => null, wave: async () => null },
    supervisor: createMockSupervisor({}),
  });
  assert.strictEqual(app2.settings.get().server.joinPassword, 'required');
  assert.ok(logs2.some((m) => /JOIN_PASSWORD was changed in Docker/.test(m)));
  assert.ok(logs2.some((m) => /ADMIN_STEAM_ID is not a valid/.test(m)));
  await app2.stop();

  // Invalid port
  await assert.rejects(start({ env: { WEB_PORT: 'abc' }, serverFiles: dir }), /WEB_PORT/);

  // As a process: listens, answers, stops on SIGTERM.
  const run = (extra) => spawn(process.execPath, [path.join(__dirname, '..', '..', 'web', 'server', 'main.cjs')], {
    env: { PATH: process.env.PATH, SR_SERVER_FILES: dir, WEB_PORT: '0', WEB_HOST: '127.0.0.1', SR_SUPERVISOR_SOCKET: path.join(dir, 'none.sock'), ...extra },
  });
  const child = run({});
  let out = '';
  const port = await new Promise((resolve, reject) => {
    // The line goes through log.cjs (container log format) when it is there, to stdout or stderr.
    const seen = (d) => { out += d; const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(out); if (m) resolve(Number(m[1])); };
    child.stdout.on('data', seen); child.stderr.on('data', seen);
    child.on('exit', (c) => reject(new Error(`exited early ${c}`)));
    setTimeout(() => reject(new Error('no start line')), 8000);
  });
  assert.ok(/Web interface ready/.test(out));
  assert.strictEqual(JSON.parse((await get(port, '/api/session')).text).user, null);
  const exited = new Promise((r) => child.on('exit', (code, signal) => r({ code, signal })));
  child.kill('SIGTERM');
  const res = await exited;
  if (process.platform !== 'win32') {
    assert.strictEqual(res.code, 0);
    assert.ok(/SIGTERM received/.test(out + ''));
  }

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('main.test.cjs: all tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
