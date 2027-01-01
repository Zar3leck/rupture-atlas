'use strict';
// First setup of a new server, upload of a save, administrator password of the game.
//
//   GET    /api/setup                      main administrator: is the setup needed, state of the game, download progress
//   POST   /api/setup/finish               main administrator: world (new or imported), join password -> the world starts
//   PUT    /api/import/<id>/sav|met        administrators: one file of a save, raw bytes (64 MiB at most), staged in Web/import-<id>
//   POST   /api/import/<id>/check          administrators: both files belong together -> sheet of the world, or a typed refusal
//   DELETE /api/import/<id>                administrators: the staged files are dropped
//   POST   /api/admin/import               administrators: the staged save becomes a new world, never over another one
//   GET    /api/admin/passwords            administrators: which password files exist (warnings of the interface)
//   GET    /api/admin/admin-password       main administrator: the administrator password of the game, when the interface set it
//   POST   /api/admin/admin-password       main administrator: a new generated administrator password, for the next start
//
// The game keeps its passwords encrypted with a public key: the interface can only show a password it set itself.
// Those copies (Web/admin-password, Web/join-password) are mode 600, never logged, never part of a state.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { HttpError } = require('./http.cjs');
const { WORLD_NAME } = require('./settings.cjs');
const { keptJoin } = require('../../supervisor/passwords.cjs');
const { checkPair } = require('../../supervisor/savepair.cjs');
const { worldDefaults, publicSchema } = require('./gamesettings.cjs');

const ID = /^[A-Za-z0-9]{12,32}$/;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'; // no 0/O, 1/l/I
const STAGE_TTL_MS = 60 * 60 * 1000;

function generatePassword(length = 20) {
  let s = '';
  for (let i = 0; i < length; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return s;
}

// Last Steam progress line of the log: "| Steam | Downloading ━━┄┄ 50 %  10.6 GiB of 20.7 GiB".
function progressOf(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /\|\s*Steam\s*\|\s*([A-Za-z]+)\b.*?(\d{1,3}) %\s+([\d.]+ [KMGT]?i?B) of ([\d.]+ [KMGT]?i?B)/.exec(String(lines[i]));
    if (m) return { phase: m[1].toLowerCase(), percent: Math.min(100, Number(m[2])), done: m[3], total: m[4] };
    if (/\|\s*Steam\s*\|/.test(String(lines[i]))) return { phase: 'steam', percent: null, done: null, total: null };
  }
  return null;
}

function registerSetup({ route, sup, expectOk, settings, serverFiles, writeJoinCopy, log = () => {}, now = () => Date.now(), setupPending, worldValues }) {
  const web = serverFiles ? path.join(serverFiles, 'Web') : null;
  const adminFile = web && path.join(web, 'admin-password');
  const stageDir = (id) => path.join(web, `import-${id}`);
  const need = () => { if (!web) throw new HttpError(503, 'unavailable'); };

  function writeSecret(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    const fd = fs.openSync(tmp, 'w', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify({ version: 1, value, at: new Date(now()).toISOString() })); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch { /* platform */ }
  }
  function readSecret(file) {
    try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); return d && typeof d.value === 'string' && d.value ? d : null; } catch { return null; }
  }
  const rememberAdmin = (value) => { if (adminFile) { try { writeSecret(adminFile, value); } catch { /* a convenience only */ } } };

  // Staged uploads left behind are removed after an hour.
  function sweep() {
    let names = [];
    try { names = fs.readdirSync(web); } catch { return; }
    for (const n of names) {
      if (!/^import-[A-Za-z0-9]{12,32}$/.test(n)) continue;
      try { if (now() - fs.statSync(path.join(web, n)).mtimeMs > STAGE_TTL_MS) fs.rmSync(path.join(web, n), { recursive: true, force: true }); } catch { /* gone */ }
    }
  }
  function staged(id) {
    if (!ID.test(id || '')) throw new HttpError(400, 'bad_request');
    const dir = stageDir(id);
    let sav; let met;
    try { sav = fs.readFileSync(path.join(dir, 'AutoSave0.sav')); met = fs.readFileSync(path.join(dir, 'AutoSave0.met')); } catch { throw new HttpError(400, 'files_missing'); }
    try { return { summary: checkPair(sav, met), rel: `Web/import-${id}` }; } catch (e) {
      throw new HttpError(422, e.code || 'save-invalid', { metSavedAt: e.metSavedAt || null, savSavedAt: e.savSavedAt || null });
    }
  }
  const validPlayer = (v) => typeof v === 'string' && v.length >= 1 && v.length <= 64 && !/[^\x20-\x7e]/.test(v);

  route('GET', /^\/api\/setup$/, 'main', async () => {
    need();
    let st = null;
    try { st = await sup('status'); } catch { st = null; }
    let progress = null;
    if (st && st.ok && st.game === 'preparing') {
      try { const l = await sup('log', { lines: 80 }); progress = progressOf(Array.isArray(l.lines) ? l.lines : []); } catch { progress = null; }
    }
    const problem = st && st.problem && typeof st.problem.code === 'string' ? st.problem.code : null;
    return { status: 200, body: { needed: setupPending(), game: (st && st.ok && st.game) || 'unknown',
      creating: st?.mode === 'creating', problem, progress } };
  });

  route('GET', /^\/api\/setup\/world-defaults$/, 'main', async () => ({
    status: 200, body: { settings: worldDefaults(), schema: publicSchema() },
  }));

  route('PUT', /^\/api\/import\/([A-Za-z0-9]{12,32})\/(sav|met)$/, 'admin', async ({ match, body }) => {
    need();
    sweep();
    if (!Buffer.isBuffer(body) || !body.length) throw new HttpError(400, 'empty_file');
    const dir = stageDir(match[1]);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, `AutoSave0.${match[2]}`), body, { mode: 0o600 });
    return { status: 200, body: { ok: true, size: body.length } };
  }, { raw: true });
  route('POST', /^\/api\/import\/([A-Za-z0-9]{12,32})\/check$/, 'admin', async ({ match }) => {
    need();
    return { status: 200, body: { ok: true, summary: staged(match[1]).summary } };
  });
  route('DELETE', /^\/api\/import\/([A-Za-z0-9]{12,32})$/, 'admin', async ({ match }) => {
    need();
    fs.rmSync(stageDir(match[1]), { recursive: true, force: true });
    return { status: 200, body: { ok: true } };
  });

  let finishing = false;
  route('POST', /^\/api\/setup\/finish$/, 'main', async ({ body }) => {
    if (finishing) throw new HttpError(409, 'busy');
    need();
    if (!setupPending()) throw new HttpError(409, 'setup_done');
    const { world, mode } = body;
    if (typeof world !== 'string' || !WORLD_NAME.test(world) || !['new', 'import'].includes(mode)) throw new HttpError(400, 'bad_request');
    const open = Boolean(body.join && body.join.required === false);
    const player = open ? undefined : body.join && body.join.password;
    if (!open && !validPlayer(player)) throw new HttpError(400, 'bad_password');
    const imported = mode === 'import' ? staged(body.importId) : null;
    const plan = mode === 'new' ? worldValues(body.settings) : null;
    const custom = Boolean(plan?.changed.length);
    finishing = true;
    try {
      // The launcher needs the join policy before either kind of first start.
      const server = { world, joinPassword: open ? 'none' : 'required', ...(custom ? { saveName: 'AutoSave0.sav' } : {}) };
      settings.update({ server });
      const admin = generatePassword();
      const request = { admin, ...(open ? {} : { player }), ...(imported ? { import: imported.rel } : {}),
        ...(custom ? { name: world, settings: plan.settings } : {}) };
      const r = await sup('setup', request, { timeoutMs: custom ? 230000 : 150000 });
      if (!r || r.ok !== true) throw new HttpError(409, 'setup_failed', { detail: String((r && r.error) || '').slice(0, 200) });
      rememberAdmin(admin);
      if (!open) writeJoinCopy(player);
      log(`First setup finished from the web interface (${mode === 'import' ? 'imported save' : custom ? 'custom world' : 'new world'})`);
      return { status: 200, body: { ok: true } };
    } finally { finishing = false; }
  });

  route('POST', /^\/api\/admin\/import$/, 'admin', async ({ body }) => {
    need();
    if (typeof body.world !== 'string' || !WORLD_NAME.test(body.world)) throw new HttpError(400, 'bad_request');
    const known = expectOk(await sup('worlds'));
    if ((Array.isArray(known.worlds) ? known.worlds : []).some((w) => w && w.name === body.world)) throw new HttpError(409, 'world_exists');
    const imported = staged(body.importId);
    const r = expectOk(await sup('import-world', { name: body.world, import: imported.rel }, { timeoutMs: 150000 }));
    log('Save imported as a new world from the web interface');
    return { status: 200, body: { ok: true, world: r.world || body.world } };
  });

  route('GET', /^\/api\/admin\/passwords$/, 'admin', async () => {
    need();
    const has = (f) => fs.existsSync(path.join(serverFiles, f));
    return { status: 200, body: {
      admin: has('Password.json'), player: has('PlayerPassword.json') || Boolean(keptJoin(serverFiles)),
      joinRequired: settings.get().server.joinPassword !== 'none', adminViewable: Boolean(adminFile && readSecret(adminFile)),
    } };
  });
  route('GET', /^\/api\/admin\/admin-password$/, 'main', async () => {
    need();
    const d = readSecret(adminFile);
    return { status: 200, body: d ? { available: true, value: d.value, since: typeof d.at === 'string' ? d.at : null } : { available: false } };
  });
  route('POST', /^\/api\/admin\/admin-password$/, 'main', async () => {
    need();
    const value = generatePassword();
    expectOk(await sup('password', { kind: 'admin', value }));
    rememberAdmin(value);
    log('A new administrator password was generated from the web interface');
    return { status: 200, body: { ok: true, value, restartNeeded: true } };
  });

  return { rememberAdmin };
}

module.exports = { registerSetup, generatePassword, progressOf };
