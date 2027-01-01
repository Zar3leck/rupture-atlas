'use strict';
// Tests of history.cjs: joins, leaves, play time, restart of the interface, names only in the snapshot.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHistory } = require('../../web/server/history.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-hist-'));
const file = path.join(dir, 'Web', 'history.json');
const A = { id: '76561198000000001', name: 'Zar3leck' }; const B = { id: '76561198000000002', name: 'Nova' };
const clock = { t: Date.UTC(2026, 11, 14, 13, 0, 0) };
let h = createHistory({ file, now: () => clock.t });
h.observe([A], true);
clock.t += 60000; h.observe([A, B], true);
clock.t += 30 * 60000; h.observe([A, B], true);
clock.t += 15000; h.observe([A], true);
let s = h.snapshot();
assert.deepStrictEqual(s.history.map((e) => [e.name, e.kind]), [['Nova', 'leave'], ['Nova', 'join'], ['Zar3leck', 'join']], 'newest first');
assert.strictEqual(s.history[0].sessionSec, 30 * 60, 'Nova counted from her join to the last poll she was in');
assert.deepStrictEqual(s.ranking.map((r) => [r.name, r.online]), [['Zar3leck', true], ['Nova', false]]);
assert.strictEqual(s.ranking[0].totalSec, 31 * 60 + 15, 'open session counted');
assert.ok(!JSON.stringify(s).includes('7656119'), 'never an identifier');
// The game stops: everyone leaves at the last time seen; nothing changes on an unknown state.
clock.t += 10 * 60000; h.observe(null, true);
assert.strictEqual(h.snapshot().ranking[0].online, true);
h.observe(null, false);
s = h.snapshot();
assert.strictEqual(s.history[0].kind, 'leave'); assert.strictEqual(s.history[0].sessionSec, 31 * 60 + 15, 'closed at the last poll, not at the stop');
assert.strictEqual(s.ranking[0].online, false);
// Kept on disk (mode 600 where the platform has it), restored by a new instance, open sessions closed at the next poll.
h.observe([B], true); h.flush();
assert.ok(fs.existsSync(file));
if (process.platform !== 'win32') assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
clock.t += 5 * 60000;
h = createHistory({ file, now: () => clock.t });
assert.strictEqual(h.snapshot().ranking.find((r) => r.name === 'Nova').online, true);
h.observe([], true);
assert.strictEqual(h.snapshot().ranking.find((r) => r.name === 'Nova').online, false);
assert.strictEqual(h.snapshot().history.length <= 30, true);
// A player without identifier is kept by name; at most 500 events.
const many = createHistory({ now: () => clock.t, keep: 5 });
for (let i = 0; i < 10; i += 1) { many.observe([{ name: `P${i}` }], true); clock.t += 1000; }
assert.strictEqual(many.snapshot().history.length, 5);
// Maintenance: reset keeps the former file beside it and starts again from zero.
{
  const f2 = path.join(dir, 'reset.json');
  const h2 = createHistory({ file: f2, now: () => clock.t, flushMs: 0 });
  h2.observe([{ name: 'Nova' }], true); clock.t += 60000; h2.observe([], true);
  assert.ok(h2.snapshot().ranking.length === 1);
  const r = h2.reset();
  assert.ok(r.backup && fs.existsSync(path.join(dir, r.backup)));
  assert.deepStrictEqual(h2.snapshot(), { history: [], ranking: [] });
  assert.deepStrictEqual(createHistory({ file: f2 }).snapshot(), { history: [], ranking: [] });
}
fs.rmSync(dir, { recursive: true, force: true });
console.log('history.test.cjs: all tests passed');
