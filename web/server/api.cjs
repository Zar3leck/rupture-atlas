'use strict';
// Routes: /auth/*, /api/*, /events. Everything but /auth/* and /api/session needs a valid session.
//
// Injected dependencies (all replaceable by test doubles):
//   settings        store of settings.cjs (get, update, addAdmin, removeAdmin)
//   sessions        sessions.cjs createSessions()
//   steam           steam.cjs createSteam()
//   supervisor      { request(cmd, args, opts) } (supervisor-client.cjs)
//   save            { load() -> Promise<Save|null>, fogTiles(player) -> Uint8Array(768*768) }
//   live            { pointsOfInterest(), players(), wave(), time(), onPoisChange(fn)? }  each resolves to data or null (unavailable).
//                   pointsOfInterest() must answer at once from a background cache: {available, loading, pois}
//                   (a bare array or null from an older double is understood too). An HTTP request never waits for a slow game read.
//   knownPlayerIds  () -> iterable of SteamID64 found in a save of the server (sync or async)
//   adminSteamId    ADMIN_STEAM_ID, main administrator, cannot be removed
//   proxy, limiter  sessions.cjs createProxyInfo(), createLimiter()
//   management      management.cjs createManagement() (official server management of the game, settings mode), optional
//   activeWorld     () -> {session, saveName} of DSSettings.txt (the world the settings mode is about), optional
//   historyFile     Web/history.json: connections and play time seen by the interface (history.cjs), optional
//   journeyFile     Web/journey.json: where each world stood at each save (journey.cjs), optional
//   joinPasswordFile Web/join-password: copy of the join password set from the interface, shown to the players, optional

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pipeline } = require('node:stream/promises');
const zlib = require('node:zlib');
const { sendJson, sendError, readJson, readRaw, HttpError } = require('./http.cjs');
const { registerSetup } = require('./setup.cjs');
const { cookie, parseCookies, COOKIE, FLASH } = require('./sessions.cjs');
const { validate, WORLD_NAME, STEAM_ID, refreshPace } = require('./settings.cjs');
const { AsyncLocalStorage } = require('node:async_hooks');
const moduleSettings = require('./module-settings.cjs');
const restartPlan = require('./restart-plan.cjs');
const { createCommands, CATALOG } = require('./commands.cjs');
const { withVisitedCaves } = require('./caves.cjs');
const { discoveredPart } = require('./map-view.cjs');
const View = require('../public/js/save/view.js');
const { hostName, parseHosts, isAllowedHost } = require('./hosts.cjs');
const levelPois = require('../assets/data/level-pois.json');
const referencePois = Object.entries(levelPois.positions)
  .flatMap(([type, points]) => points.map(([x, y]) => ({ type, x, y, state: 'Unknown' })));
const gameSettings = require('./gamesettings.cjs');
const { createHistory } = require('./history.cjs');
const { createBuildingCounter } = require('./buildings.cjs');
const { switchable } = require('./machines-live.cjs');
const { archiveDir, format: ARCHIVE_ID } = require('../../supervisor/snapshots.cjs');
const { createJourney } = require('./journey.cjs');
const SaveEdits = require('../public/js/save/edits.js');
const PROJECT = require('./project.cjs');
const { valid: validProgress } = require('../../supervisor/progress.cjs');
const { valid: validInventory } = require('../../supervisor/inventory.cjs');
const { amountsOf, isPlain, MAX_AMOUNT } = require('./inventory-live.cjs');
const { isChange: isGaugeChange } = require('./vitals-live.cjs');
const { isRequest: isWaveRequest } = require('./wave-live.cjs');
const { baseKey } = require('./live/found.cjs');
const { honestMaxima } = require('./effects.cjs');
const { isEffectChange, isMaxChange } = require('./effects-live.cjs');
const { stacks: ITEM_STACKS, offered: ITEMS_OFFERED } = require('../assets/data/item-stacks.json');
const ITEM_NAMES = new Map(require('../assets/data/items.json').items.map((i) => [i.id, i.name?.en || i.id]));
const { valid: validStorage } = require('../../supervisor/storage.cjs');
const { selected } = require('../../supervisor/maintenance.cjs');
const { stat: safeStat, validateNames } = require('../../supervisor/files.cjs');
const { collectDownload, writeSaveZip } = require('./save-download.cjs');
const countBuildings = createBuildingCounter();

const ACTIONS = { save: 'save', start: 'start', stop: 'stop', restart: 'restart' };
const ARCHIVE_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._:+-]{0,127}$/;
const FOG_SIZE = 768;
const OWN = 'sr_own'; // short cookie: the Steam identifier of a refused person, for their own sign-in page only
const LEVELS = new Set(['good', 'note', 'hold', 'warn', 'error']);

const redact = (s) => String(s).replace(/\b7656119\d{10}\b/g, '[id]').replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '[ip]');
const short = (s) => redact(typeof s === 'string' ? s : 'refused').slice(0, 200);

function cached(fn, ttlMs, now) {
  let at = -Infinity; let value; let pending = null;
  const read = () => {
    if (now() - at < ttlMs) return Promise.resolve(value);
    if (!pending) {
      pending = Promise.resolve().then(fn).then((v) => { value = v; at = now(); return v; }, () => { value = null; at = now(); return null; })
        .finally(() => { pending = null; });
    }
    return pending;
  };
  /** Read again at the next call: something was just changed. */
  read.forget = async () => { if (pending) await pending; at = -Infinity; };
  return read;
}

function createApi(deps) {
  const {
    settings, sessions, steam, supervisor, save, live, knownPlayerIds, proxy, limiter,
    adminSteamId = '', playersFile = null, now = () => Date.now(), log = () => {},
    // The project's own donation link (project.cjs), never a setting of the server.
    donationLink = require('./project.cjs').DONATION_URL,
    management = null, activeWorld = null, sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t.unref) t.unref(); }),
    historyFile = null, journeyFile = null, journeySeed = null, joinPasswordFile = null, trackMs = 15000, cgroupDir = '/sys/fs/cgroup',
    serverFiles = null, readSaveFile = require('./save.cjs').readSave,
    // Fingerprint of the page files of this run (main.cjs): a page from an older version reloads itself.
    build = '', demo = false,
    // Public names of the interface given to the container (WEB_ADDRESS); the setting web.publicHosts adds to them.
    webAddress = '',
    // Administrator actions on the enemies (enemies.cjs), or null when the game control is not available.
    enemies = null,
    // Teleportation of a player onto the map (teleport.cjs), or null.
    teleport = null,
    // Items added to or taken from a connected player (inventory-live.cjs), or null.
    inventoryLive = null,
    // Gauges of a connected player changed (vitals-live.cjs), or null.
    vitalsLive = null,
    // Data points of the world changed without a restart (points-live.cjs), or null.
    pointsLive = null,
    // Machines turned off or on in the running game (machines-live.cjs), or null.
    machines = null,
    // Effects of a connected player added or removed, maximum of their health and shield (effects-live.cjs), or null.
    effectsLive = null,
    // The actions on the wave (wave-live.cjs), or null.
    waveLive = null,
  } = deps;
  // Connections and play time, observed in the background whether or not a page is open.
  const history = createHistory({ file: historyFile, now });
  const journey = createJourney({ file: journeyFile, seed: journeySeed });
  const names = new Map(); // steamId -> display name (memory only)
  // steamId -> last nickname seen live, kept in Web/players.json (mode 600). Never sent as is:
  // the API only gives the names, attached to the numbers of the players.
  const seen = new Map();
  if (playersFile) {
    try {
      const d = JSON.parse(fs.readFileSync(playersFile, 'utf8'));
      for (const [k, v] of Object.entries((d && d.names) || {})) if (STEAM_ID.test(k) && typeof v === 'string') seen.set(k, v.slice(0, 64));
    } catch { /* first start or unreadable file */ }
  }
  function persistSeen() {
    if (!playersFile) return;
    try {
      fs.mkdirSync(path.dirname(playersFile), { recursive: true });
      const tmp = `${playersFile}.${process.pid}.tmp`;
      const fd = fs.openSync(tmp, 'w', 0o600);
      try { fs.writeFileSync(fd, JSON.stringify({ version: 1, names: Object.fromEntries(seen) })); } finally { fs.closeSync(fd); }
      try { fs.renameSync(tmp, playersFile); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
      try { fs.chmodSync(playersFile, 0o600); } catch { /* platform */ }
    } catch { /* the names are a convenience only */ }
  }
  function rememberPlayers(list) {
    if (!Array.isArray(list)) return list;
    let changed = false;
    for (const p of list) {
      if (!p || !p.id || !p.name || !STEAM_ID.test(p.id)) continue;
      const n = String(p.name).slice(0, 64);
      if (seen.get(p.id) !== n) { seen.set(p.id, n); changed = true; }
    }
    if (changed) persistSeen();
    return list;
  }
  const safe = (fn) => async (...a) => { try { return (await fn(...a)) ?? null; } catch { return null; } };
  // The places come from a cache fed in the background: the snapshot is instant. A guard still
  // answers "loading" if a reader ever took more than 200 ms.
  const livePois = async () => {
    let r = null;
    try {
      let timer;
      const late = new Promise((resolve) => { timer = setTimeout(() => resolve('late'), 200); });
      r = await Promise.race([Promise.resolve().then(() => live.pointsOfInterest()), late]);
      clearTimeout(timer);
    } catch { r = null; }
    if (r === 'late') return { available: false, loading: true, pois: [] };
    if (Array.isArray(r)) return { available: true, loading: false, pois: r };
    if (r && typeof r === 'object' && Array.isArray(r.pois)) return { available: r.available !== false, loading: Boolean(r.loading), pois: r.pois };
    return { available: false, loading: Boolean(r && r.loading), pois: [] };
  };
  const liveWave = safe(() => live.wave());
  // Infection of the base cores the game has loaded (background cache, instant): an attack shows at once, without waiting for a save.
  const liveCores = safe(() => (live.cores ? live.cores() : null));
  // Base attack followed live (live.cjs, attack.cjs): needs the console commands of the control service; otherwise null.
  const liveAttack = safe(() => (live.attack ? live.attack() : null));
  const liveProgress = safe((world, since) => live.progress?.(world, since));
  const liveTime = cached(safe(() => (live.time ? live.time() : null)), 1500, now);
  const livePlayers = cached(safe(async () => rememberPlayers(await live.players())), 1500, now);
  const readSave = safe(() => save.load());
  let saveKey, cachedSave;
  function loadSave() {
    const revision = activeSave();
    const key = revision && revision.key;
    if (!cachedSave || key !== saveKey) {
      saveKey = key;
      // Each new save adds a point to the history of its world (journey.cjs), once.
      let noted = false;
      const world = currentWorld();
      cachedSave = cached(async () => {
        const model = await readSave();
        if (model && !noted && world && revision) { noted = true; try { journey.record(world, model, new Date(revision.stamp).toISOString()); } catch { /* never in the way of the page */ } }
        return model;
      }, 3000, now);
    }
    return cachedSave();
  }
  const supStatus = cached(async () => { try { return await supervisor.request('status'); } catch { return null; } }, 1500, now);
  const placesFor = (poi, gameBuild) => poi.available ? poi.pois : gameBuild === levelPois.build ? referencePois : [];

  // ---------------------------------------------------------------- access
  // A new server whose first setup is not finished (no administrator password for the game yet): only the main
  // administrator may sign in, to set it up.
  const setupPending = () => Boolean(serverFiles) && (!fs.existsSync(path.join(serverFiles, 'Password.json'))
    || fs.existsSync(path.join(serverFiles, '.sr-setup-pending')));
  async function isKnownPlayer(id) {
    try {
      const list = await knownPlayerIds();
      return list instanceof Set ? list.has(id) : [...list].includes(id);
    } catch { return false; }
  }
  async function access(steamId) {
    const inSave = await isKnownPlayer(steamId);
    const s = settings.get();
    if (adminSteamId && steamId === adminSteamId) return { role: 'admin', main: true, inSave };
    if (setupPending()) return null;
    if (s.admins.some((a) => a.steamId === steamId)) return { role: 'admin', main: false, inSave };
    if (inSave || s.web.extraPlayers.includes(steamId)) return { role: 'player', main: false, inSave };
    return null;
  }
  // Addresses where the Steam sign-in works (hosts.cjs).
  const declaredHosts = () => [...parseHosts(webAddress), ...parseHosts(settings.get().web.publicHosts)];
  async function hostAllowed(req) {
    const host = proxy.host(req);
    if (isAllowedHost(host, declaredHosts())) return true;
    let own = null;
    try { own = hostName((await supStatus())?.address); } catch { own = null; }
    return isAllowedHost(host, [], own || null);
  }
  // The main administrator already signed in at a public address (session made before the addresses were declared):
  // that address is theirs, it is kept. Their session cookie is only ever sent to the address that made it.
  function keepHost(req) {
    const h = hostName(proxy.host(req));
    if (!h || h.length > 120 || !/^[a-z0-9.:-]+$/.test(h) || isAllowedHost(h, declaredHosts())) return;
    const next = [...parseHosts(settings.get().web.publicHosts), h].join(', ');
    if (next.length > 400) return;
    settings.update({ web: { publicHosts: next } });
    log('Address of the interface kept for the sign-in');
  }
  /** -> {user|null, token, refused} */
  async function authenticate(req) {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (!token) return { user: null, token: null };
    const sess = sessions.get(token);
    if (!sess) return { user: null, token: null };
    const acc = await access(sess.steamId);
    if (!acc) { sessions.destroy(token); return { user: null, token: null, refused: true, refusedId: sess.steamId }; }
    if (acc.main) keepHost(req);
    return { token, user: { steamId: sess.steamId, name: sess.name || names.get(sess.steamId) || '', ...acc } };
  }

  function checkWrite(req) {
    if (req.headers['x-requested-with'] !== 'sr-web') throw new HttpError(403, 'csrf');
    const origin = req.headers.origin;
    let ok = false;
    if (origin) { try { ok = new URL(origin).host.toLowerCase() === proxy.host(req).toLowerCase(); } catch { ok = false; } }
    if (!ok) throw new HttpError(403, 'bad_origin');
  }

  // ---------------------------------------------------------------- supervisor helpers
  async function sup(cmd, args, opts) {
    try { return await supervisor.request(cmd, args, opts); } catch (e) { throw new HttpError(502, 'supervisor_unavailable', { code: e && e.code }); }
  }
  function expectOk(reply) {
    if (!reply || reply.ok !== true) throw new HttpError(409, 'game_refused', { detail: short(reply && reply.error) });
    return reply;
  }

  // ---------------------------------------------------------------- data builders
  // address, passwordRequired and build come from the supervisor (SERVER ONLINE block of the log).
  // The address is given only when the publicAddress setting is "show".
  const addressOf = (st) => (settings.get().server.publicAddress === 'show' && typeof st.address === 'string' && /^[A-Za-z0-9.:_[\]-]{1,80}$/.test(st.address) ? st.address : null);
  const MODES = new Set(['settings', 'applying']);
  const gameOf = (st, level = null) => (st && st.ok ? {
    state: st.game, since: st.since || null, openAt: st.openAt || null, world: st.world || '', version: st.version || '', build: st.build || '',
    address: addressOf(st), portClosed: st.portPublished === false ? st.port : null, passwordRequired: typeof st.passwordRequired === 'boolean' ? st.passwordRequired : null,
    mode: MODES.has(st.mode) ? st.mode : null, settingsUntil: typeof st.settingsUntil === 'string' ? st.settingsUntil : null, level,
    problem: st.problem && typeof st.problem.code === 'string' ? st.problem.code : null,
    restartAt: typeof st.restartAt === 'string' ? st.restartAt : null, restartAuto: st.restartAuto === true,
  } : { state: 'unknown', since: null, openAt: null, world: '', version: '', build: '', address: null, passwordRequired: null, mode: null, settingsUntil: null, level: null, restartAt: null, restartAuto: false });
  // Map the game really runs (start map in settings mode, the planet otherwise), read live while the game process runs.
  const RUNNING = new Set(['loading', 'waiting', 'online', 'settings']);
  const liveLevel = cached(safe(() => (management ? management.level() : null)), 4000, now);
  const levelOf = async (st) => (st && st.ok && RUNNING.has(st.game) ? liveLevel() : null);
  const liveGameSettings = cached(safe(() => (management ? management.liveSettings() : null)), 10000, now);
  // Memory of the container (cgroup v2): what the game and the interface use, against the limit set in Docker.
  const readMemory = cached(async () => {
    const num = (f) => { try { const v = fs.readFileSync(path.join(cgroupDir, f), 'utf8').trim(); return /^\d+$/.test(v) ? Number(v) : null; } catch { return null; } };
    const used = num('memory.current'); const limit = num('memory.max');
    return used === null ? null : { usedBytes: used, limitBytes: limit };
  }, 10000, now);

  // Date of the save file of the world played (a stat, not a read): the page reloads what comes from the save once it changes.
  // The settings of the game of the world that are not those of a standard game (a custom game), by their field.
  const changedSettings = (gs) => { if (!gs || typeof gs !== 'object') return []; const d = gameSettings.worldDefaults(); return gameSettings.KEYS.filter((k) => k in gs && k in d && gs[k] !== d[k]); };
  const currentWorld = () => { try { const w = activeWorld && activeWorld(); return w && typeof w.session === 'string' ? w.session : null; } catch { return null; } };
  function activeSave() {
    if (!serverFiles || !activeWorld) return null;
    try {
      const w = activeWorld();
      if (!w || !w.session || !w.saveName) return null;
      const file = path.join(serverFiles, 'StarRupture', 'Saved', 'SaveGames', w.session, w.saveName);
      const stat = fs.statSync(file);
      return { key: [file, stat.ino, stat.mtimeMs, stat.size].join('|'), stamp: Math.round(stat.mtimeMs) };
    } catch { return null; }
  }
  // Something read in the running game against the save: what was read lately decides; read longer ago (nobody connected, an attack, no
  // answer of the game), it is still right as long as the game has not saved since.
  const stillTrue = (readAt, ms) => now() - readAt <= ms * Math.max(1, refreshPace(settings.get())) || readAt >= (activeSave()?.stamp ?? 0);
  // Data points set in the running game: nobody connected, they are not read, and the save knows them only from the next one.
  let pointsSet = null;
  const pointsNow = (st) => (pointsSet && st?.ok && st.game === 'online' && !st.mode && pointsSet.world === st.world && pointsSet.since === (st.since || '') && pointsSet.at >= (activeSave()?.stamp ?? 0) ? pointsSet.value : null);
  async function worldProgress(st, sv) {
    const saved = sv?.world;
    const corporations = saved?.corporations || sv?.corporations || [];
    const startingCorporationMaxedOut = saved?.startingCorporationMaxedOut === true;
    const reading = st?.ok && st.game === 'online' && !st.mode ? await liveProgress(st.world, st.since || '') : null;
    if (!reading) return { dataPoints: pointsNow(st) ?? saved?.dataPoints ?? null, corporations, startingCorporationMaxedOut, source: sv ? 'save' : null };
    const byName = new Map(corporations.map(c => [c.name, c]));
    return { dataPoints: reading.dataPoints, corporations: reading.corporations.map(c => ({ ...byName.get(c.name), ...c })),
      startingCorporationMaxedOut, source: 'live' };
  }
  async function liteStatus() {
    const st = await supStatus();
    const count = st && st.ok ? Number(st.players) || 0 : 0;
    // Before the wave: a return to calm said to be over never comes with an older reading of the wave.
    const waveCalming = waveLive?.calming?.() ?? null;
    // Live wave values (background cache, instant) only while the game runs; the page completes them with the save.
    const wave = st && st.ok && st.game === 'online' ? await liveWave() : null;
    const tm = await liveTime();
    const paused = tm && tm.available !== false && typeof tm.paused === 'boolean' ? tm.paused : null;
    const sv = count > 0 || typeof live.progress === 'function' ? await loadSave() : null;
    let list = []; let professions = [];
    if (count > 0) {
      const p = await livePlayers();
      if (Array.isArray(p)) {
        const rows = p.map((x) => ({ name: String(x.name || '').slice(0, 64), profession: playerProfession(x, sv) })).filter((r) => r.name);
        list = rows.map((r) => r.name); professions = rows.map((r) => r.profession);
      }
    }
    const progress = typeof live.progress === 'function' ? await worldProgress(st, sv) : undefined;
    const game = gameOf(st, await levelOf(st));
    game.memory = await readMemory();
    // Cores read live in the last minute, while someone plays: {x, y, infection 0..3}. Integrity shown by the game = 1 - infection / 3.
    let coresLive = null;
    if (st && st.ok && st.game === 'online' && count > 0) {
      const c = await liveCores();
      if (c && c.available && Array.isArray(c.cores) && ((c.ageSec ?? 0) <= 60 || paused === true)) coresLive = c.cores.map((k) => ({ x: k.x, y: k.y, infection: k.infection, ...(k.heat ? { heat: k.heat, heatAt: k.heatAt } : {}) }));
    }
    // The attack as the game shows it to every player: phase, core, wave, integrity, signatures, outcome, and every core (level,
    // lost, cooling capacity). Only a recent reading (the world runs while someone plays). Values only, no identifier of a player.
    let attackLive = null;
    // The list of cores outlives the rest: it decides which ones are lost until a newer save, even when the last reading of the attack is
    // late or nobody is connected any more (31 December 2026: a lost core came and went on the page with every late reading). phase is
    // null then: no attack is told from an old reading.
    if (st && st.ok && st.game === 'online') {
      const a = await liveAttack();
      // During a pause nothing is read (the world is frozen): the last reading stays true, it is kept, not dropped for its age.
      const fresh = Boolean(a && a.available && count > 0 && ((a.ageSec ?? 0) <= 30 || paused === true));
      if (fresh || (a && a.available && Array.isArray(a.cores) && a.cores.length && stillTrue(now() - (a.coresAgeSec ?? a.ageSec ?? 0) * 1000, 60000))) {
        // The place of each core from the map markers of the game, by handle: a core built since the last save has one too.
        const marks = new Map(((live.map?.(st.world, st.since)?.buildings) || []).filter((b) => b.handle).map((b) => [b.handle, b]));
        attackLive = { ...(fresh ? { phase: a.phase, core: a.core ?? null, wave: a.wave || 0, maxWaves: a.maxWaves ?? null, level: a.level ?? null,
          integrity: a.integrity ?? null, signature: a.signature ?? null, moving: Boolean(a.moving), outcome: a.outcome || null,
          obelisks: Array.isArray(a.obelisks) ? a.obelisks.filter((o) => o.state === 'AttackInProgress' || o.state === 'EnabledAndVisiblyCharged').map((o) => ({ x: o.x, y: o.y, state: o.state, charge: o.charge })) : null } : { phase: null }),
          cores: Array.isArray(a.cores) ? a.cores.map((k) => ({ id: k.id, x: marks.get(k.handle)?.x ?? null, y: marks.get(k.handle)?.y ?? null, level: k.level, lost: Boolean(k.lost), upgradingTo: k.upgradingTo ?? null, capacity: k.capacity ?? null, used: k.used ?? 0 })) : null };
      }
    }
    // Enemies turned off by an administrator (enemies.cjs): every player sees it, with the time it started.
    const es = enemies ? enemies.status() : null;
    const enemiesOff = es && es.off ? { since: es.since, scope: es.scope, player: es.player, radius: es.radius } : null;
    return { game, players: { count, names: list, professions }, wave, paused, coresLive, attackLive, progress, enemiesOff,
      // Teleportation allowed by the main administrator (the buttons of the map show only then).
      teleport: Boolean(teleport && settings.get().web.teleport),
      // Items of a connected player changed without a restart, by the administrators (their inventory shows its menu only then).
      inventoryLive: Boolean(inventoryLive),
      // The same for their gauges.
      vitalsLive: Boolean(vitalsLive),
      // The same for the data points of the world.
      pointsLive: Boolean(pointsLive),
      // The same for their effects and the maximum of their health and shield.
      effectsLive: Boolean(effectsLive),
      // The administrators can act on the wave; its return to calm while it lasts: {running, stage, error}.
      waveLive: Boolean(waveLive),
      waveCalming,
      teleportPlayers: teleport ? settings.get().web.teleportPlayers || 'off' : 'off',
      supervisor: st ? 'ok' : 'unavailable', ...history.snapshot(), pageBuild: pageRevision(), saveStamp: activeSave()?.stamp ?? null, foundStamp: foundStamp(game) };
  }

  const { summarisePois, summariseGeo, saveInstant } = View;

  /** Geo Scanners counted in the running game, as the save counts them: {total, byState}, or null when they were not read. */
  function geoNow(game) {
    if (!game || game.state !== 'online' || game.mode) return null;
    const g = live.geoscanners?.(game.world, game.since);
    return g && g.total > 0 ? { total: g.total, byState: g.byState } : null;
  }
  /** Bases searched and gatherables depleted in the running game (live/found.cjs): {bases, depleted}, each null when the save decides. */
  function foundNow(game) {
    const f = game && game.state === 'online' && !game.mode ? live.found?.(game.world, game.since) : null;
    const kept = (x) => (x && stillTrue(x.readAt, 180000) ? x : null);
    return { bases: kept(f?.bases), depleted: kept(f?.depleted) };
  }
  // Changes when one of these lists does: the page then asks again for the counts and the map.
  function foundStamp(game) {
    const f = foundNow(game);
    return f.bases || f.depleted ? [f.bases?.changedAt ?? 0, f.depleted?.changedAt ?? 0].join('.') : null;
  }
  /** The abandoned bases, as the save gives them, with what the running game says was searched. */
  function basesNow(game, sv) {
    const saved = sv?.world?.abandonedBases || [], f = foundNow(game).bases;
    if (!f) return saved;
    const byKey = new Map(saved.map((b) => [baseKey(b.poiId), b])), part = (b, s, k) => b[k] || s?.[k] || [0, 0];
    return f.list.map((b) => { const s = byKey.get(b.id); return { ...s, poiId: s ? s.poiId : b.id, state: s?.state ?? null, ...Object.fromEntries(['foundables', 'chests', 'story', 'cysts'].map((k) => [k, part(b, s, k)])) }; });
  }
  const depletedNow = (game, sv) => foundNow(game).depleted?.list || sv?.world?.depletedGatherables;
  async function fullStatus() {
    const [lite, sv, poi] = await Promise.all([liteStatus(), loadSave(), livePois()]);
    const pois = placesFor(poi, lite.game.build);
    const w = sv && sv.world ? sv.world : {};
    const progress = lite.progress || await worldProgress(null, sv);
    return {
      ...lite,
      // Read live when the game runs (live/geoscanners.cjs): a scanner activated since the last save is counted at once (seen on
      // 31 December 2026: 15 of 39 on the page, 16 in the game). The save otherwise.
      world: { reactor: w.reactor || null, radiationLevel: w.radiationLevel ?? null, geoscanners: geoNow(lite.game) || summariseGeo(w.geoscanners), pois: summarisePois(pois),
        // What the players built, by kind (base cores, production, extraction, power), from the save and the game data.
        built: sv ? countBuildings(sv.buildingNames, sv.buildings) : null,
        dataPoints: progress.dataPoints, unlockedInventorySlots: w.unlockedInventorySlots ?? null,
        // Base cores (level, place) and the alien attack on a base, from the last save.
        baseCores: Array.isArray(w.baseCores) ? w.baseCores : null, baseAttack: w.baseAttack || null, highestBaseCoreLevel: w.highestBaseCoreLevel ?? null,
        // Caves visited (depleted gatherables around them), so the card does not wait for the map data.
        caves: sv && pois.length ? (() => { const c = withVisitedCaves(pois, depletedNow(lite.game, sv)).filter((p) => p.type === 'Cave'); return { total: c.length, visited: c.filter((p) => p.depleted > 0).length }; })() : null },
      poisAvailable: poi.available, poisLoading: poi.loading,
      corporations: progress.corporations,
      // The game hides the starting corporation from its status screen once it is maxed out.
      startingCorporationMaxedOut: progress.startingCorporationMaxedOut,
      // The settings of the world the game really runs (live), the save only when the game cannot tell.
      ...(await (async () => {
        const live = lite.game.level === 'world' ? await liveGameSettings() : null;
        if (live) return { gameSettings: live, gameSettingsSource: 'live', gameSettingsChanged: changedSettings(live) };
        const saved = w.customGameSettings || (sv && sv.gameSettings) || null;
        return { gameSettings: saved, gameSettingsSource: saved ? 'save' : null, gameSettingsChanged: changedSettings(saved) };
      })()),
      bases: basesNow(lite.game, sv),
      // timerActor {nextTime, nextPhase, bPause} and worldTime are on the same clock (world seconds, see wavetimes.js).
      savedWave: w.wave === undefined ? null : { wave: w.wave, timer: w.waveTimer ?? null, timerActor: w.waveTimerActor ?? null, worldTime: typeof sv.worldTimeSeconds === 'number' ? sv.worldTimeSeconds : null },
      lastSave: sv ? sv.saveTimestamp || null : null,
      lastSaveAt: sv ? saveInstant(sv.saveTimestamp) : null,
      gameVersion: sv ? sv.gameVersion || null : null,
      saveAvailable: Boolean(sv),
    };
  }

  const encodeFog = (u8) => ({
    size: FOG_SIZE, encoding: 'zlib-base64',
    data: zlib.deflateSync(Buffer.from(u8.buffer, u8.byteOffset, u8.length)).toString('base64'),
  });
  /** Live player of this user: by identifier if the live reader gives one, else by a unique display name. */
  function liveSelf(list, user) {
    if (!Array.isArray(list)) return null;
    const byId = list.find((x) => x.id && x.id === user.steamId);
    if (byId) return byId;
    if (list.some((x) => x.id)) return null;
    const same = user.name ? list.filter((x) => x.name === user.name) : [];
    return same.length === 1 ? same[0] : null;
  }
  const findPlayer = (sv, steamId) => (sv && Array.isArray(sv.players) ? sv.players.findIndex((p) => p.id === steamId) : -1);
  const playerProfession = (p, sv) => p.profession || sv?.players?.[findPlayer(sv, p.id)]?.profession || null;
  const othersShown = (user) => (user.role === 'admin' ? 'details' : settings.get().web.otherPlayers);
  /** What the running game says of the effects of a connected player: {active, set, maxima, shown}. shown: what their own page or an administrator gets. */
  function effectsNow(p, game, user) {
    const active = live.effects?.(p, game.world, game.since) || null, set = effectsLive?.maxima?.(p, game.since) || {};
    const kept = Object.entries(set).filter(([, s]) => s.value).map(([k, s]) => [k, s.value]);
    return { active, set, maxima: live.maxima?.(p, game.world, game.since) || {}, shown: { ...(active ? { effects: active.list } : {}), ...(user.role === 'admin' && kept.length ? { maxSet: Object.fromEntries(kept) } : {}) } };
  }
  // Levels of the connected players, read in the running game by the server module. The last answer is given at once, and asked again
  // when it is older than SKILLS_EVERY. Without the module, or of another run of the game: null, and the levels are those of the save.
  const SKILLS_EVERY = 3000, SKILLS_KEPT = 15000;
  const levels = { at: null, since: null, players: null, asked: null, busy: false };
  function skillsNow(p, game) {
    if (!p?.pawn || !settings.get().module.enabled) return null;
    if (!levels.busy && (levels.asked === null || now() - levels.asked >= SKILLS_EVERY)) {
      levels.busy = true; levels.asked = now();
      Promise.resolve().then(() => supervisor.request('skills')).then((r) => { if (r?.ok && r.players) Object.assign(levels, { at: now(), since: game.since, players: r.players }); })
        .catch(() => { /* the levels of the save are shown */ }).finally(() => { levels.busy = false; });
    }
    if (levels.at === null || levels.since !== game.since || now() - levels.at > SKILLS_KEPT) return null;
    const name = p.pawn.split('.').pop();
    return Object.hasOwn(levels.players, name) ? levels.players[name] : null;
  }
  function privateCharacter(list, user, game, sv) {
    if (game?.state !== 'online' || game.mode || !Array.isArray(list)) return null;
    const mine = list.find((p) => p.id && p.id === user.steamId);
    if (!mine) return null;
    const profile = live.profile?.(mine, game.world, game.since), p = sv?.players?.[findPlayer(sv, mine.id)];
    const inventory = p ? live.bag?.(mine, game.world, game.since, p.inventory, p.itemClasses, sv.saveTimestamp) : null;
    const { active, set, maxima, shown } = effectsNow(mine, game, user);
    const skills = skillsNow(mine, game);
    return profile || inventory || skills || mine.profession ? { ...profile, ...(skills ? { skills } : {}), ...(profile?.vitals ? { vitals: honestMaxima(profile.vitals, p?.vitals, maxima, active, set) } : {}), ...shown, ...(inventory ? { inventory } : {}), ...(mine.profession ? { profession: mine.profession } : {}) } : null;
  }

  /** Donation link of the project, absent unless it is an https address. */
  function donationUrl() {
    const v = typeof donationLink === 'function' ? donationLink() : donationLink; // a function in the development server only
    return typeof v === 'string' && /^https:\/\/[^\s]{1,300}$/i.test(v) ? v : null;
  }

  // Radius (cm) of the area uncovered around each activated Geo Scanner (view.js). Cached until the save or the points change.
  let ringsCache = { key: '', rings: [] };
  function computeRings(sv, pois) {
    const antennas = (pois || []).filter((p) => p.type === 'Antena' && p.state === 'VisibleDiscovered');
    if (!antennas.length || !sv || !Array.isArray(sv.players) || !sv.players.length) return [];
    const key = `${sv.saveTimestamp}|${sv.players.length}|${antennas.map((a) => `${a.x},${a.y}`).join(';')}`;
    if (ringsCache.key === key) return ringsCache.rings;
    let rings;
    try { rings = View.scannerRings(pois, sv.players.map((p) => save.fogTiles(p))); } catch { return []; }
    ringsCache = { key, rings };
    return rings;
  }
  const scannerAreas = (pois, measured) => View.scannerAreas(pois, measured, levelPois.baseScannerRadiusCm);

  // ---------------------------------------------------------------- routes
  const routes = [];
  const route = (method, re, role, fn, opts = {}) => routes.push({ method, re, role, fn, raw: Boolean(opts.raw) });

  route('GET', /^\/api\/status$/, 'player', async () => ({ status: 200, body: await fullStatus() }));
  // History of the game in the active world: the last events worked out from the points kept at each save.
  route('GET', /^\/api\/journey$/, 'player', async () => {
    await loadSave();
    const world = currentWorld();
    if (!world) return { status: 200, body: { points: 0, since: null, sincePlay: null, events: [] } };
    // While the game runs, what it shows since its last save is added (levels of the corporations, data points).
    let now = null;
    try { const p = typeof live.progress === 'function' ? await worldProgress(await supStatus(), null) : null; now = p && p.source === 'live' ? p : null; } catch { now = null; }
    return { status: 200, body: now ? journey.summaryWithLive(world, now) : journey.summary(world) };
  });

  route('GET', /^\/api\/me$/, 'player', async ({ user }) => {
    const [sv, status] = await Promise.all([loadSave(), supStatus()]);
    if (!sv) throw new HttpError(503, 'save_unavailable');
    const i = findPlayer(sv, user.steamId);
    if (i < 0) throw new HttpError(404, 'not_in_save');
    const p = sv.players[i];
    let position = p.position || null;
    const lp = await livePlayers();
    const mine = liveSelf(lp, user);
    if (mine && mine.position) position = mine.position;
    let fog;
    try { fog = encodeFog(save.fogTiles(p)); } catch { throw new HttpError(503, 'save_unavailable'); }
    return { status: 200, body: {
      number: i + 1, profession: p.profession || null, skills: p.skills || [], discoveredBuildings: p.discoveredBuildings ?? 0,
      lem: p.lem || null, inventory: p.inventory || null, vitals: p.vitals || null, effects: p.effects || [],
      equipment: p.equipment || null, hotbar: p.hotbar || null,
      position, savedPosition: p.position || null, death: p.death || null, footsteps: p.footsteps || [], fog, fogDefault: settings.get().web.fogDefault, iconsDefault: settings.get().web.iconsDefault,
      character: privateCharacter(lp, user, gameOf(status), sv),
    } };
  });

  const PASSING = ['toxicity', 'radiation', 'drain', 'corrosion', 'infection', 'heat'];
  // Gauges, passing states and levels of a player who is online, for the others: never the inventory nor an identifier.
  // An administrator also gets the number of the player in the save, to change their gauges.
  function publicCard(p, game, sv, user) {
    const at = p.id ? findPlayer(sv, p.id) : -1, saved = sv?.players?.[at] || null;
    const now = live.profile?.(p, game.world, game.since, true)?.vitals || null, vitals = {};
    const { active, set, maxima, shown } = effectsNow(p, game, user), full = now && honestMaxima(now, saved?.vitals, maxima, active, set);
    const levelsNow = skillsNow(p, game);
    for (const k of ['health', 'shield', 'calories', 'hydration', 'energy', ...PASSING]) {
      const v = now ? full[k] : saved?.vitals?.[k];
      if (v) vitals[k] = [v[0], v[1] ?? null];
    }
    return { name: String(p.name || '').slice(0, 64), profession: playerProfession(p, sv), live: Boolean(now), vitals, skills: (levelsNow || saved?.skills || []).map((k) => ({ skill: k.skill, level: k.level })), ...(levelsNow ? { skillsLive: true } : {}),
      // The effects of somebody are for themselves and the administrators.
      ...(user.role === 'admin' || (p.id && p.id === user.steamId) ? shown : {}),
      ...((vitalsLive || effectsLive) && user.role === 'admin' && saved ? { number: at + 1 } : {}) };
  }
  // Everybody who is online, for the card of the server page (23 December 2026: these gauges were only on the map).
  route('GET', /^\/api\/players$/, 'player', async ({ user }) => {
    if (othersShown(user) !== 'details') throw new HttpError(403, 'forbidden');
    const [sv, status, list] = await Promise.all([loadSave(), supStatus(), livePlayers()]);
    const game = gameOf(status);
    const online = game?.state === 'online' && !game.mode && Array.isArray(list) ? list.filter((p) => p.name) : [];
    return { status: 200, body: { players: online.map((p) => publicCard(p, game, sv, user)) } };
  });
  // One of them, asked for while their card is open on the map.
  route('GET', /^\/api\/player$/, 'player', async ({ user, url }) => {
    if (othersShown(user) !== 'details') throw new HttpError(403, 'forbidden');
    const name = url.searchParams.get('name') || '';
    const [sv, status, list] = await Promise.all([loadSave(), supStatus(), livePlayers()]);
    const game = gameOf(status), same = (Array.isArray(list) ? list : []).filter((p) => String(p.name || '').slice(0, 64) === name);
    if (!name || same.length !== 1 || game?.state !== 'online' || game.mode) throw new HttpError(404, 'not_found');
    return { status: 200, body: publicCard(same[0], game, sv, user) };
  });

  route('GET', /^\/api\/map$/, 'player', async ({ user }) => {
    const [sv, poi, status] = await Promise.all([loadSave(), livePois(), supStatus()]);
    const pois = placesFor(poi, status?.build);
    const whole = user.role === 'admin' || settings.get().web.wholeMapForPlayers;
    // Caves get the number of depleted gatherables around them (never the positions): above 0 = visited.
    const list = withVisitedCaves(pois, depletedNow(gameOf(status), sv));
    const visible = whole ? list : poi.available ? list.filter((p) => p.state !== 'Hidden') : [];
    const rings = computeRings(sv, list);
    // Administrators get the list of the save's players (number, never the identifier) to look through their fog.
    let players = [];
    if (user.role === 'admin' && sv && Array.isArray(sv.players)) {
      const lp = await livePlayers();
      players = sv.players.map((p, i) => {
        const l = Array.isArray(lp) ? lp.find((x) => x.id && x.id === p.id) : null;
        return { number: i + 1, profession: l?.profession || p.profession || null, name: (l && l.name) || seen.get(p.id) || names.get(p.id) || null, self: p.id === user.steamId, online: Boolean(l),
          position: l?.position || p.position || null, savedPosition: p.position || null };
      });
    }
    // A player limited to their own discovery receives that part only (22 December 2026: the page alone hid the rest).
    let part = sv;
    if (sv && !whole) {
      let grid = null;
      try { const i = findPlayer(sv, user.steamId); grid = i >= 0 ? save.fogTiles(sv.players[i]) : null; } catch { grid = null; }
      part = { ...sv, ...discoveredPart(sv, grid), indoor: {} };
    }
    return { status: 200, body: {
      wholeMap: whole, pois: visible, poisAvailable: poi.available, poisLoading: poi.loading, saveAvailable: Boolean(sv), fogDefault: settings.get().web.fogDefault, iconsDefault: settings.get().web.iconsDefault,
      geoscanners: whole && sv && sv.world ? sv.world.geoscanners || [] : [],
      rings, ...(whole ? { wholeRings: status?.build === levelPois.build ? scannerAreas(list, rings) : rings } : {}),
      buildingNames: sv ? sv.buildingNames || [] : [], buildings: part ? part.buildings || [] : [], places: part ? part.places || [] : [], indoor: part ? part.indoor || {} : {},
      // Number of each building in the save, for the administrator who removes or renames one (same order as the buildings).
      ...(user.role === 'admin' && whole && sv && Array.isArray(sv.entityIds) && typeof save.bytes === 'function' ? { entities: sv.entityIds } : {}),
      // Kinds of buildings an administrator can turn off (places in buildingNames).
      ...(user.role === 'admin' && machines && sv ? { switchable: (sv.buildingNames || []).flatMap((n, i) => (switchable(n) ? [i] : [])) } : {}),
      // What each lootable thing still holds (index in the 4th place of its row), and the blueprints already known by the world.
      loot: part ? part.loot || [] : [], recipesUnlocked: sv ? sv.recipesUnlocked || [] : [], blueprintsFound: sv ? sv.blueprintsFound || [] : [],
      // Rails and ziplines with their curve and real length (save).
      rails: part ? part.rails || [] : [],
      // What each machine runs (recipe, output full, items missing), by the index of its row in buildings.
      machines: part ? part.machines || {} : {},
      // Electricity sub-network of each building (index of its row) and the peaks of the save.
      grids: part ? part.grids || {} : {}, electricityPeak: sv ? sv.electricityPeak || null : null,
      // Names given by the players to buildings (teleporters…), by the index of their row.
      labels: part ? part.labels || {} : {},
      // Personal storages, administrators only: number and how full, by the index of their row.
      ...(user.role === 'admin' && sv?.storages ? { storages: Object.fromEntries(Object.entries(sv.storages).map(([row, s]) => [row, [s.id, s.items.length, s.columns * s.rows]])) } : {}),
      foundables: whole && sv ? sv.foundables || [] : [],
      players,
    } };
  });

  // Recipes read in the running game, to correct those of assets/data (encyclopedia, calculator). Same for everyone, nothing personal.
  route('GET', /^\/api\/recipes$/, 'player', async () => ({ status: 200, body: live.recipes?.() || { build: null } }));

  route('GET', /^\/api\/map\/player\/(\d{1,4})$/, 'admin', async ({ match }) => {
    const sv = await loadSave();
    if (!sv) throw new HttpError(503, 'save_unavailable');
    const n = Number(match[1]);
    const p = Array.isArray(sv.players) ? sv.players[n - 1] : null;
    if (!p || n < 1) throw new HttpError(404, 'not_found');
    let fog;
    try { fog = encodeFog(save.fogTiles(p)); } catch { throw new HttpError(503, 'save_unavailable'); }
    return { status: 200, body: { number: n, profession: p.profession || null, position: p.position || null, footsteps: p.footsteps || [], fog } };
  });

  route('GET', /^\/api\/admin\/settings$/, 'admin', async ({ req, user }) => {
    const { server, web } = settings.get();
    // Saved settings the running game does not use yet: the page keeps saying so after a reload.
    let restartNeeded = false;
    try { const st = await supervisor.request('status'); restartNeeded = Boolean(st && st.ok && st.restartNeeded); } catch { restartNeeded = false; }
    return { status: 200, body: { server, web, restartNeeded, proxySeen: user.main ? proxy.undeclared?.(req) || null : null } };
  });
  // Is a game port published by Docker? Asked while it is being chosen: the page then says what to change in Docker.
  route('GET', /^\/api\/admin\/port-check$/, 'admin', async ({ url }) => {
    const port = Number(url.searchParams.get('port'));
    if (!validate({ server: { gamePort: port } }).ok) throw new HttpError(400, 'invalid_settings');
    const r = await sup('port-check', { port });
    return { status: 200, body: { port, published: r && r.ok ? r.published ?? null : null, open: r && r.ok && Array.isArray(r.open) ? r.open : [] } };
  });
  route('PUT', /^\/api\/admin\/settings$/, 'admin', async ({ body, user }) => {
    const v = validate(body);
    if (!v.ok) throw new HttpError(400, 'invalid_settings', { fields: v.errors });
    // Teleportation is set by the main administrator only.
    const cur = settings.get().web, w = v.value.web || {};
    if (!user.main && ['teleport', 'teleportOutside', 'teleportPlayers', 'publicHosts', 'trustedProxies'].some((k) => k in w && String(w[k]) !== String(cur[k]))) throw new HttpError(403, 'main_admin_only');
    const r = settings.update(v.value);
    log('Settings saved from the web interface');
    return { status: 200, body: { ok: true, restartNeeded: r.restartNeeded, server: r.settings.server, web: r.settings.web } };
  });

  // ---------------------------------------------------------------- server module (supervisor/module.cjs)
  const moduleState = async () => {
    try { const r = await supervisor.request('module'); return r && r.ok ? { state: r.state, build: r.build, locked: r.locked === true, reason: r.reason ?? null, since: r.since ?? null, alive: r.alive ?? null, running: r.running === true } : null; } catch { return null; }
  };
  route('GET', /^\/api\/admin\/module$/, 'admin', async () => ({ status: 200, body: { settings: settings.get().module, status: await moduleState(), choices: { colors: moduleSettings.COLORS, minutes: moduleSettings.MINUTES, languages: moduleSettings.LANGUAGES, commands: CATALOG.map(({ id, usage, example }) => ({ id, usage, example })) } } }));
  route('PUT', /^\/api\/admin\/module$/, 'admin', async ({ body }) => {
    const status = await moduleState();
    // Locked by a new version of the game or by a crash: only an update of Rupture Atlas turns it on again.
    if (body && body.enabled === true && status?.locked && !settings.get().module.enabled) throw new HttpError(409, 'module_locked');
    const next = settings.updateModule(body);
    if (!next) throw new HttpError(400, 'invalid_settings');
    let applied = false;
    try { applied = (await supervisor.request('module-config'))?.applied === true; } catch { applied = false; }
    log('Settings of the server module saved from the web interface');
    return { status: 200, body: { ok: true, settings: next, applied, status: await moduleState() } };
  });
  // The chat of the game: read by every player of the server, as in the game. Written under the name of the Steam account signed in here,
  // followed by "(web)": that name is free on Steam, so a message never passes for one of a player in the game. Never in a log.
  const chatMine = (user) => { const s = settings.get().module; return s.enabled && (s.chat === 'all' || (s.chat === 'admins' && user.role === 'admin')); };
  route('GET', /^\/api\/chat$/, 'player', async ({ user }) => {
    const s = settings.get().module;
    if (!s.enabled || s.chat === 'off') return { status: 200, body: { available: false, write: false, messages: [] } };
    let r = null;
    try { r = await supervisor.request('chat'); } catch { r = null; }
    const status = await moduleState(), on = status?.state === 'on' && status.running;
    return { status: 200, body: { available: on, write: on && chatMine(user), confirm: commands.asks(user.steamId), commands: on && s.commands, messages: on && r && r.ok && Array.isArray(r.messages) ? r.messages : [] } };
  });
  const chatLast = new Map();
  route('POST', /^\/api\/chat$/, 'player', async ({ body, user }) => {
    if (!chatMine(user)) throw new HttpError(403, 'forbidden');
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    if (!text || [...text].length > 200 || /[\p{C}<>]/u.test(text)) throw new HttpError(400, 'bad_message');
    const at = now(), last = chatLast.get(user.steamId) || 0;
    if (at - last < 2000) throw new HttpError(429, 'too_fast');
    chatLast.set(user.steamId, at);
    const name = [...String(user.name || '').replace(/[\p{C}<>]/gu, '').trim()].slice(0, 32).join('') || 'Player';
    const r = await sup('say', { name: `${name} (web)`, text });
    if (!r || !r.ok) throw new HttpError(409, 'module_off');
    return { status: 200, body: { ok: true } };
  });

  // ---------------------------------------------------------------- commands typed in the chat of the game (commands.cjs)
  // The words of the page, in the language chosen for the messages of the game.
  const wordsOf = new Map();
  function words(lang) {
    if (!wordsOf.has(lang)) { let d = {}; try { d = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public', 'i18n', `${lang}.json`), 'utf8')); } catch { /* English below */ } wordsOf.set(lang, d); }
    return wordsOf.get(lang);
  }
  // A command typed on the page answers in the language of the page, one typed in the game in the language of the messages.
  const pageLang = new AsyncLocalStorage();
  const wordLang = () => pageLang.getStore() || settings.get().module.language;
  const word = (key, ...v) => {
    const s = words(wordLang())[key] ?? words('en')[key];
    return typeof s === 'string' ? s.replace(/\{(\d)\}/g, (m, i) => v[i] ?? '').replace(/[<>]/g, '') : null;
  };
  const ITEMS = require('../assets/data/items.json').items.filter((i) => Object.hasOwn(ITEMS_OFFERED, i.id) && isPlain(`/Game/Chimera/${ITEMS_OFFERED[i.id]}${i.id}.${i.id}_C`));
  const AS_ADMIN = { steamId: '', name: '', role: 'admin', main: true };
  async function callRoute(method, p, body) {
    const r = routes.find((x) => x.method === method && x.re.test(p));
    return (await r.fn({ body, user: AS_ADMIN, match: r.re.exec(p), url: new URL(p, 'http://localhost') })).body;
  }
  const commands = createCommands({
    call: callRoute, access, items: ITEMS, rights: () => settings.get().module, text: word, log, now, world: () => currentWorld() || '',
    dir: path.join(playersFile ? path.dirname(playersFile) : serverFiles || '.'),
    language: wordLang,
    itemName: (id) => { const n = ITEMS.find((i) => i.id === id)?.name || {}; return n[wordLang()] || n.en || id; },
    players: async () => {
      const [sv, lp] = await Promise.all([loadSave(), livePlayers()]);
      if (!sv || !Array.isArray(lp)) return [];
      return lp.filter((l) => l.id && l.pawn).map((l) => ({ id: l.id, name: String(l.name || '').slice(0, 64), number: findPlayer(sv, l.id) + 1, position: l.position || null })).filter((p) => p.number > 0);
    },
    gauges: async (id) => {
      const [sv, st, lp] = await Promise.all([loadSave(), supStatus(), livePlayers()]), p = (lp || []).find((x) => x.id === id);
      if (!p) return {};
      const { vitals } = publicCard(p, gameOf(st), sv, AS_ADMIN);
      for (const k of ['shield', 'calories', 'hydration', 'toxicity']) { const v = await Promise.resolve(live.gauge?.(p, k)).catch(() => null); if (Number.isFinite(v)) vitals[k] = [v, vitals[k]?.[1] ?? null]; }
      return vitals;
    },
    restart: async (minutes) => { expectOk(await sup('restart-later', { minutes })); },
    announce: async (text) => { expectOk(await sup('say', { name: settings.get().module.signature, text })); },
  });
  let commandsBusy = false;
  async function typedCommands() {
    const m = settings.get().module;
    if (commandsBusy || !m.enabled || !m.commands) return;
    commandsBusy = true;
    try {
      const r = await supervisor.request('commands');
      for (const c of (r && r.ok && r.commands) || []) {
        commands.run(c).then(async (lines) => { for (const l of lines) await supervisor.request('reply', { player: c.player, color: l.color, text: [...l.text].slice(0, 400).join('') }); }).catch(() => {});
      }
    } catch { /* the supervisor or the game is away */ } finally { commandsBusy = false; }
  }
  const tCommands = trackMs > 0 ? setInterval(() => { typedCommands(); }, 400) : null;
  if (tCommands && tCommands.unref) tCommands.unref();
  route('GET', /^\/api\/commands$/, 'player', async ({ user, url }) => {
    const { enabled, commands: on, rights } = settings.get().module;
    const mine = ({ who, players }) => who === 'all' || (who !== 'off' && user.role === 'admin') || (who === 'chosen' && players.includes(user.steamId));
    return { status: 200, body: { on, game: enabled && on,
      // For the choices of a command on the page: who is in the game, what can be given.
      ...(on && url.searchParams.get('form') === '1' ? { players: (await onlineByNumber().catch(() => [])).map(({ number, name }) => ({ number, name })), items: ITEMS.map((i) => i.id) } : {}),
      commands: !on ? [] : CATALOG.filter((c) => mine(rights[c.id])).map(({ id, usage, example }) => ({ id, usage, example, confirm: rights[id].who !== 'all' && !commands.knows(user.steamId) })) } };
  });
  // {text: "/heal", lang, wave: seconds before the warning as the page shows them, -1 during a wave}: the same commands and the same rights as in the game. Steam has said who this is: nothing to confirm.
  route('POST', /^\/api\/commands\/run$/, 'player', async ({ body, user }) => {
    const m = settings.get().module, text = typeof body?.text === 'string' ? body.text.trim() : '';
    if (!m.commands) throw new HttpError(403, 'forbidden');
    if (!text.startsWith('/') || [...text].length > 200 || /[\p{C}<>]/u.test(text)) throw new HttpError(400, 'bad_message');
    const lang = moduleSettings.LANGUAGES.includes(body.lang) ? body.lang : m.language;
    const lines = await pageLang.run(lang, async () => commands.run({ web: true, steamId: user.steamId, key: '', name: user.name || '', text, wave: Number.isInteger(body.wave) && body.wave >= -1 && body.wave < 100000 ? body.wave : null }));
    return { status: 200, body: { lines: lines.map((l) => ({ text: l.text, ok: l.color === 'cyan' })) } };
  });
  route('POST', /^\/api\/commands\/confirm$/, 'player', async ({ body, user }) => {
    if (typeof body?.yes !== 'boolean') throw new HttpError(400, 'bad_request');
    if (!commands.answer(user.steamId, body.yes)) throw new HttpError(409, 'nothing_to_confirm');
    return { status: 200, body: { ok: true } };
  });
  route('POST', /^\/api\/admin\/restart-later$/, 'admin', async ({ body }) => {
    const minutes = body?.minutes ?? null;
    if (minutes !== null && !(Number.isInteger(minutes) && minutes >= 1 && minutes <= 60)) throw new HttpError(400, 'bad_request');
    const r = expectOk(await sup('restart-later', { minutes }));
    await supStatus.forget();
    return { status: 200, body: { ok: true, restartAt: r.restartAt ?? null } };
  });

  // Automatic restarts (restart-plan.cjs). zone: clock the times are read on.
  const restartsView = async () => {
    const s = settings.get(), zone = restartPlan.zoneOf(s.server.timeZone || process.env.TZ), st = await moduleState();
    return { plan: s.restarts, zone, next: restartPlan.next(s.restarts, now(), zone), hours: restartPlan.HOURS, maxTimes: restartPlan.MAX_TIMES, told: st?.state === 'on' && s.module.restart.on };
  };
  route('GET', /^\/api\/admin\/restarts$/, 'admin', async () => ({ status: 200, body: await restartsView() }));
  route('PUT', /^\/api\/admin\/restarts$/, 'admin', async ({ body }) => {
    if (!settings.updateRestarts(body)) throw new HttpError(400, 'invalid_settings');
    try { await supervisor.request('restarts-changed'); } catch { /* read again by the supervisor within seconds */ }
    await supStatus.forget();
    log('Automatic restarts saved from the web interface');
    return { status: 200, body: await restartsView() };
  });

  route('POST', /^\/api\/admin\/game$/, 'admin', async ({ body }) => {
    const cmd = typeof body.action === 'string' && Object.prototype.hasOwnProperty.call(ACTIONS, body.action) ? ACTIONS[body.action] : null;
    if (!cmd) throw new HttpError(400, 'bad_request');
    // Forced stop or restart: the game is closed at once, without a save (a game that no longer answers).
    const force = body.force === true && (cmd === 'stop' || cmd === 'restart');
    const reply = expectOk(await sup(cmd, force ? { force: true } : {}, cmd === 'save' ? { timeoutMs: 60000 } : { timeoutMs: 15000 }));
    log(`Game action requested from the web interface: ${cmd}${force ? ' (forced)' : ''}`);
    return { status: 200, body: { ok: true, ...(cmd === 'save' && reply.file ? { file: String(reply.file).split(/[\\/]/).pop() } : {}) } };
  });

  // ---------------------------------------------------------------- enemies (enemies.cjs)
  // Functions of the game itself, opened by its control service: nothing in the game is changed and no player is credited.
  const ENEMY_ERRORS = { game_offline: [409, 'game_offline'], player_offline: [404, 'player_offline'], bad_radius: [400, 'bad_radius'], game_error: [502, 'game_error'] };
  const enemyCall = async (fn) => {
    if (!enemies) throw new HttpError(503, 'game_offline');
    try { return await fn(); } catch (e) {
      const m = e && ENEMY_ERRORS[e.code];
      if (m) throw new HttpError(m[0], m[1]);
      throw e;
    }
  };
  // Online players by their number in the save (never the identifier), as on the map.
  async function onlineByNumber() {
    const [sv, lp] = await Promise.all([loadSave(), livePlayers()]);
    if (!sv || !Array.isArray(sv.players) || !Array.isArray(lp)) return [];
    return sv.players.map((p, i) => {
      const l = lp.find((x) => x.id && x.id === p.id);
      return l && l.pawn ? { number: i + 1, name: String(l.name || seen.get(p.id) || '').slice(0, 64) || null, pawn: l.pawn } : null;
    }).filter(Boolean);
  }
  route('GET', /^\/api\/admin\/enemies$/, 'admin', async () => {
    if (!enemies) return { status: 200, body: { available: false, off: false, since: null, passes: 0, players: [] } };
    const players = (await onlineByNumber()).map(({ number, name }) => ({ number, name }));
    return { status: 200, body: { available: true, ...enemies.status(), radius: enemies.RADIUS, players } };
  });
  // ---------------------------------------------------------------- teleportation (teleport.cjs)
  const TELEPORT_ERRORS = { game_offline: [409, 'game_offline'], player_offline: [404, 'player_offline'], game_error: [502, 'game_error'],
    teleport_unavailable: [503, 'teleport_unavailable'], teleport_limit: [409, 'teleport_limit'], teleport_disabled: [403, 'teleport_disabled'], teleport_danger: [409, 'teleport_danger'], teleport_hole: [409, 'teleport_hole'], teleport_reactor: [409, 'teleport_reactor'], teleport_outside: [409, 'teleport_outside'], teleport_no_room: [409, 'teleport_no_room'], teleport_blocked: [409, 'teleport_blocked'], teleport_roof: [409, 'teleport_roof'] };
  const coord = (v) => { const n = Number(v); return Number.isFinite(n) && Math.abs(n) < 1e7 ? n : null; };
  // The real map: the edge of the radiation of the level (assets/data/world-zones.json), before or after the activation of the Forgotten
  // Engine; behind it, the deadly walls. Null when the main administrator allowed teleportation beyond it.
  let worldZones = null;
  function zonesOfLevel() {
    if (worldZones) return worldZones;
    try { worldZones = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'assets', 'data', 'world-zones.json'), 'utf8')); } catch { worldZones = {}; }
    return worldZones;
  }
  function radiationRings() {
    const z = zonesOfLevel(), ring = (when) => (z.radiationLayers || []).find((l) => l.when === when)?.rings?.[0] || null;
    return { before: ring('before'), after: ring('after') };
  }
  async function reactorActive() {
    const st = await supStatus();
    let active = null;
    try { const r = live.reactor ? await live.reactor(st?.world, st?.since) : null; if (r && r.state) active = r.state === 'Active'; } catch { active = null; }
    if (active === null) { const sv = await loadSave(); active = sv?.world?.reactor?.forgotten_Engine === 'Active'; }
    return active;
  }
  async function teleportLimit(anywhere = settings.get().web.teleportOutside) {
    if (anywhere) return null;
    const rings = radiationRings();
    return ((await reactorActive()) ? rings.after : rings.before) || rings.before || null;
  }
  // Dangerous areas a teleported player must never land in: heat, corrosion and corrosive gas,
  // infection, deadly walls; each for the state of the reactor (before / after its activation).
  async function teleportDangers() {
    const z = zonesOfLevel(), active = await reactorActive(), now = (e) => (e.after ? active : e.before ? !active : true), out = [];
    for (const h of z.heat || []) if (now(h)) out.push({ kind: 'heat', circle: [h.x, h.y, h.r] });
    for (const k of ['corrosion', 'killbox']) for (const b of z[k] || []) if (now(b)) out.push({ kind: k, box: [b.x, b.y, b.ex, b.ey, b.yaw] });
    for (const i of z.infection || []) if (now(i)) out.push({ kind: 'infection', circle: [i.x, i.y, i.r || Math.max(i.ex, i.ey)] });
    const gas = z.corrosionGas || {};
    for (const r of (active ? gas.after : gas.before) || []) out.push({ kind: 'corrosion', ring: r });
    return out;
  }
  // floor: -1, 0 or 1 inside the Forgotten Engine, otherwise the island.
  const floorOf = (v) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); if (![-1, 0, 1].includes(n)) throw new HttpError(400, 'bad_request'); return n; };
  function landing({ x, y, near, floor, limit, dangers }) {
    if (floor !== null) return (teleport.indoor && teleport.indoor(floor, x, y)) || { zone: 'no_room', ground: null, z: null };
    if (!near) return teleport.target(x, y, limit, dangers);
    const beside = teleport.beside(x, y, limit, dangers);
    if (beside) return beside;
    const here = teleport.target(x, y, limit, dangers).zone, zone = ['limit', 'danger', 'roof'].includes(here) ? here : 'outside';
    return { zone, ground: null, z: null };
  }
  // Where a player would land, and who can be sent there (online players by their number in the save). Never a game read.
  route('GET', /^\/api\/admin\/teleport$/, 'admin', async ({ url }) => {
    const x = coord(url.searchParams.get('x')), y = coord(url.searchParams.get('y'));
    if (x === null || y === null) throw new HttpError(400, 'bad_request');
    if (!teleport || !settings.get().web.teleport) return { status: 200, body: { available: false, enabled: Boolean(settings.get().web.teleport), zone: 'unknown', players: [] } };
    // near=1: a thing of the map, the player lands beside it (never in it).
    const near = url.searchParams.get('near') === '1', floor = floorOf(url.searchParams.get('floor'));
    const limit = await teleportLimit(), dangers = await teleportDangers();
    const t = landing({ x, y, near, floor, limit, dangers });
    const players = (await onlineByNumber()).map(({ number, name }) => ({ number, name }));
    return { status: 200, body: { available: teleport.available(), enabled: true, outsideAllowed: !limit, zone: t.zone, ground: t.ground, z: t.z, near, players } };
  });
  // Players (not administrators) teleport themselves, when the main administrator allows it:
  // only themselves, within the edge of the radiation or anywhere, one teleportation every TELEPORT_PLAYER_MS at most.
  const TELEPORT_PLAYER_MS = 10000;
  // Height of the thing a player is sent beside (cm), when the page knows it from the save; anything else is ignored.
  const heightOf = (v) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 300000 ? Math.round(v) : null);
  // What the players built within 25 m of a thing (save), to choose where to stand beside it: [{name, x, y, z}].
  function builtAround(sv, x, y) {
    const names = sv?.buildingNames || [], places = sv?.places || [];
    return (sv?.buildings || []).flatMap(([n, bx, by], i) => (Math.abs(bx - x) <= 2500 && Math.abs(by - y) <= 2500 && Number.isFinite(places[i]?.[0]) && !/Foundable|_Loot$|^DA_InfectionCyst/.test(names[n] || '') ? [{ name: names[n] || '', x: bx, y: by, z: places[i][0] }] : []));
  }
  // What the players built over a point (save): {top: height of the highest platform there, null when none}, null when nothing stands over
  // it. The top of a platform is 30 cm above its place; a foundation "4x3" is that many metres wide, a massive one 28 m.
  function builtOver(sv, x, y) {
    const names = sv?.buildingNames || [], places = sv?.places || [];
    const ground = teleport?.target?.(x, y)?.ground ?? null;
    let top = null, any = false;
    (sv?.buildings || []).forEach(([n, bx, by], i) => {
      const z = places[i]?.[0], name = names[n] || '';
      if (!Number.isFinite(z) || !Number.isFinite(bx) || !Number.isFinite(by) || Math.abs(bx - x) > 1400 || Math.abs(by - y) > 1400) return;
      if (/Foundable|_Loot$|^DA_InfectionCyst/.test(name)) return;
      const away = Math.max(Math.abs(bx - x), Math.abs(by - y)), size = /(\d+)x(\d+)$/.exec(name);
      const wide = /^DA_MassiveFoundation$/.test(name) ? 1400 : size ? Math.max(100, 50 * Math.max(Number(size[1]), Number(size[2]))) : 200;
      if (/^DA_(?:Modular_|Massive).*(?:Platform|Foundation)/.test(name) && away <= wide) top = Math.max(top ?? -Infinity, z + 30);
      if (ground !== null && away <= 300 && z > ground + 150) any = true;
    });
    return top !== null || any ? { top } : null;
  }
  const lastSelfTeleport = new Map(); // steamId -> time
  const playerMode = () => (teleport ? settings.get().web.teleportPlayers || 'off' : 'off');
  route('GET', /^\/api\/teleport$/, 'player', async ({ url }) => {
    const x = coord(url.searchParams.get('x')), y = coord(url.searchParams.get('y'));
    if (x === null || y === null) throw new HttpError(400, 'bad_request');
    const mode = playerMode();
    if (mode === 'off') return { status: 200, body: { available: false, enabled: false, zone: 'unknown' } };
    const near = url.searchParams.get('near') === '1', floor = floorOf(url.searchParams.get('floor'));
    if (floor !== null && mode !== 'anywhere') return { status: 200, body: { available: teleport.available(), enabled: true, outsideAllowed: false, zone: 'limit', ground: null, z: null, near } };
    const limit = await teleportLimit(mode === 'anywhere'), dangers = await teleportDangers();
    const t = landing({ x, y, near, floor, limit, dangers });
    return { status: 200, body: { available: teleport.available(), enabled: true, outsideAllowed: !limit, zone: t.zone, ground: t.ground, z: t.z, near } };
  });
  route('POST', /^\/api\/teleport$/, 'player', async ({ body, user }) => {
    const x = coord(body.x), y = coord(body.y);
    if (x === null || y === null) throw new HttpError(400, 'bad_request');
    const mode = playerMode();
    if (mode === 'off') throw new HttpError(403, 'teleport_disabled');
    // Inside the reactor, a player goes past its locked doors: only when players may go anywhere.
    const floor = floorOf(body.floor);
    if (floor !== null && mode !== 'anywhere') throw new HttpError(409, 'teleport_limit');
    const last = lastSelfTeleport.get(user.steamId) || 0;
    if (now() - last < TELEPORT_PLAYER_MS) throw new HttpError(429, 'teleport_cooldown');
    const self = liveSelf(await livePlayers(), user);
    if (!self || !self.pawn) throw new HttpError(404, 'player_offline');
    try {
      const t = await teleport.teleport({ pawn: self.pawn, x, y, near: body.near === true, height: heightOf(body.height), floor, built: body.near === true || floor !== null ? null : builtOver(await loadSave(), x, y), around: body.near === true && floor === null ? builtAround(await loadSave(), x, y) : null, limit: await teleportLimit(mode === 'anywhere'), dangers: await teleportDangers() });
      lastSelfTeleport.set(user.steamId, now());
      return { status: 200, body: { ok: true, z: t.z } };
    } catch (e) {
      const m = e && TELEPORT_ERRORS[e.code];
      if (m) throw new HttpError(m[0], m[1]);
      throw e;
    }
  });
  route('POST', /^\/api\/admin\/teleport$/, 'admin', async ({ body }) => {
    const n = Number(body.player), x = coord(body.x), y = coord(body.y);
    if (!Number.isInteger(n) || n < 1 || x === null || y === null) throw new HttpError(400, 'bad_request');
    const floor = floorOf(body.floor);
    if (!teleport) throw new HttpError(503, 'teleport_unavailable');
    if (!settings.get().web.teleport) throw new HttpError(403, 'teleport_disabled');
    const p = (await onlineByNumber()).find((q) => q.number === n);
    if (!p) throw new HttpError(404, 'player_offline');
    try {
      const t = await teleport.teleport({ pawn: p.pawn, x, y, near: body.near === true, height: heightOf(body.height), floor, built: body.near === true || floor !== null ? null : builtOver(await loadSave(), x, y), around: body.near === true && floor === null ? builtAround(await loadSave(), x, y) : null, limit: await teleportLimit(), dangers: await teleportDangers() });
      return { status: 200, body: { ok: true, z: t.z } };
    } catch (e) {
      const m = e && TELEPORT_ERRORS[e.code];
      if (m) throw new HttpError(m[0], m[1]);
      throw e;
    }
  });
  route('POST', /^\/api\/admin\/enemies$/, 'admin', async ({ body }) => {
    const action = typeof body.action === 'string' ? body.action : '';
    if (action === 'kill-all') await enemyCall(() => enemies.killAll());
    else if (action === 'off') await enemyCall(() => enemies.startLoop());
    else if (action === 'on') await enemyCall(async () => enemies.stopLoop());
    else if (action === 'protect') {
      // The enemies around one player, wherever the player goes, until it is turned off or the player leaves.
      const n = Number(body.player), radius = Number(body.radius);
      if (!Number.isInteger(n) || n < 1 || !Number.isFinite(radius)) throw new HttpError(400, 'bad_request');
      const resolve = async () => (await onlineByNumber()).find((x) => x.number === n) || null;
      const p = await resolve();
      if (!p) throw new HttpError(404, 'player_offline');
      await enemyCall(() => enemies.protect({ resolve, radius, name: p.name }));
    }
    else if (action === 'kill-around') {
      const n = Number(body.player), radius = Number(body.radius);
      if (!Number.isInteger(n) || n < 1 || !Number.isFinite(radius)) throw new HttpError(400, 'bad_request');
      const p = (await onlineByNumber()).find((x) => x.number === n);
      if (!p) throw new HttpError(404, 'player_offline');
      await enemyCall(() => enemies.killAround({ pawn: p.pawn, radius }));
    } else throw new HttpError(400, 'bad_request');
    return { status: 200, body: { ok: true, ...enemies.status() } };
  });

  // ---------------------------------------------------------------- connections (history.cjs)
  // Players online while the world runs; any other state ends their sessions at the last time they were seen.
  async function trackPlayers() {
    let st = null;
    try { st = await supervisor.request('status'); } catch { return; }
    if (!st || !st.ok) return;
    if (st.game !== 'online' || st.mode) { history.observe(null, false); return; }
    if (!(Number(st.players) > 0)) { history.observe([], true); return; }
    const list = await livePlayers();
    history.observe(Array.isArray(list) ? list.map((p) => ({ id: p.id || null, name: p.name })) : null, true);
  }
  const tTrack = trackMs > 0 ? setInterval(() => { trackPlayers().catch(() => {}); }, trackMs) : null;
  if (tTrack && tTrack.unref) tTrack.unref();

  // ---------------------------------------------------------------- join password, for the players of the server
  // Only a password set from this interface can be shown: the game keeps an encrypted file, and a public key
  // cannot decrypt it. The copy (mode 600) is never logged and never part of a state.
  function writeJoinCopy(value) {
    if (!joinPasswordFile) return;
    try {
      fs.mkdirSync(path.dirname(joinPasswordFile), { recursive: true });
      const tmp = `${joinPasswordFile}.${process.pid}.tmp`;
      const fd = fs.openSync(tmp, 'w', 0o600);
      try { fs.writeFileSync(fd, JSON.stringify({ version: 1, value, at: new Date(now()).toISOString() })); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, joinPasswordFile);
      try { fs.chmodSync(joinPasswordFile, 0o600); } catch { /* platform */ }
    } catch { /* the copy is a convenience only */ }
  }
  const setupRoutes = registerSetup({ route, sup, expectOk, settings, serverFiles, writeJoinCopy, log, now, setupPending, worldValues });
  route('GET', /^\/api\/join-password$/, 'player', async () => {
    if (settings.get().server.joinPassword === 'none') return { status: 200, body: { available: false, none: true } };
    let d = null;
    try { d = joinPasswordFile ? JSON.parse(fs.readFileSync(joinPasswordFile, 'utf8')) : null; } catch { d = null; }
    if (!d || typeof d.value !== 'string' || !d.value) return { status: 200, body: { available: false } };
    return { status: 200, body: { available: true, value: d.value, since: typeof d.at === 'string' ? d.at : null } };
  });

  // ---------------------------------------------------------------- game settings (settings mode)
  // The game waits on its start map (supervisor settings mode); the official management of the game reads the
  // settings of the world and loads it with the new ones. Password.json and the token never leave the server.
  let applying = false;
  const freshStatus = async () => { try { return await supervisor.request('status'); } catch { return null; } };
  const inSettingsMode = (st) => Boolean(st && st.ok && st.mode === 'settings' && st.game === 'settings');
  function worldOfMode() {
    const w = activeWorld ? safeWorld() : null;
    if (!w) throw new HttpError(503, 'management_unavailable');
    return w;
  }
  function safeWorld() {
    try {
      const w = activeWorld();
      return w && WORLD_NAME.test(w.session) && /^[A-Za-z0-9_][A-Za-z0-9_ .-]{0,63}$/.test(w.saveName) ? w : null;
    } catch { return null; }
  }
  async function currentSettings(w) {
    try {
      const cur = await management.read(w.session, w.saveName);
      return { ...cur, settings: gameSettings.fromGame(cur.settings) };
    } catch { throw new HttpError(503, 'management_unavailable'); }
  }
  // After SESSIONSTARTING: the world loads with its new settings, is saved, then the game restarts normally.
  async function finishApply(changed) {
    let loaded = false;
    try {
      for (let i = 0; i < 60 && !loaded; i += 1) { await sleep(2000); loaded = (await management.level()) === 'world'; }
      if (loaded) {
        await sleep(3000);
        let saved = false;
        try { const r = await supervisor.request('save', {}, { timeoutMs: 60000 }); saved = Boolean(r && r.ok); } catch { saved = false; }
        log(saved ? `Game settings applied and saved (${changed.join(', ')}).` : 'The world loaded with its new settings but was not saved: they may not be kept.');
      } else log('The world did not load with its new settings in time.');
    } finally {
      applying = false;
      try { await supervisor.request('settings-leave', {}, { timeoutMs: 15000 }); } catch { /* the supervisor returns by itself after its delay */ }
    }
  }

  route('POST', /^\/api\/admin\/game-settings\/mode$/, 'admin', async () => {
    if (!management || !activeWorld) throw new HttpError(503, 'management_unavailable');
    const r = await sup('settings-mode', {}, { timeoutMs: 15000 });
    if (!r || r.ok !== true) throw new HttpError(409, 'busy');
    log('Settings mode requested from the web interface');
    return { status: 202, body: { ok: true, settingsUntil: r.settingsUntil || null } };
  });
  route('GET', /^\/api\/admin\/game-settings$/, 'admin', async () => {
    if (!management) throw new HttpError(503, 'management_unavailable');
    if (!inSettingsMode(await freshStatus())) throw new HttpError(409, 'not_in_settings_mode');
    const w = worldOfMode();
    const cur = await currentSettings(w);
    // Time since the end of the last wave, from the save written on entering the mode: the game keeps it and
    // applies the wait of the new frequency to it (measured on 14 December 2026).
    const sv = await loadSave();
    const tm = sv && sv.world && sv.world.waveTimer; const wv = sv && sv.world && sv.world.wave;
    const inWave = Boolean(wv && wv.wave && wv.wave !== 'None');
    const elapsed = !inWave && tm && tm.bWaitingForNextWave && Number.isFinite(tm.currentWaitingDuration) && Number.isFinite(tm.nextWaveTimer)
      ? Math.max(0, tm.currentWaitingDuration - tm.nextWaveTimer) : null;
    return { status: 200, body: { world: w.session, settings: cur.settings, customGame: cur.customGame, schema: gameSettings.publicSchema(),
      wave: { elapsed, inWave, waits: { Rarely: 4800, Normal: 2400, Often: 1200 } } } };
  });
  route('POST', /^\/api\/admin\/game-settings\/apply$/, 'admin', async ({ body }) => {
    if (!management) throw new HttpError(503, 'management_unavailable');
    if (applying || !inSettingsMode(await freshStatus())) throw new HttpError(409, 'not_in_settings_mode');
    const w = worldOfMode();
    const cur = await currentSettings(w);
    let next;
    try { next = gameSettings.merge(cur.settings, body && body.settings); } catch (e) { throw new HttpError(400, 'invalid_settings', { field: e && e.field ? String(e.field) : 'settings' }); }
    if (!next.changed.length) throw new HttpError(400, 'invalid_settings', { field: 'settings' });
    applying = true;
    let answer = '';
    try {
      expectOk(await sup('settings-applying', {}, { timeoutMs: 15000 }));
      answer = await management.apply(w.session, w.saveName, gameSettings.toOverrides(next.settings));
    } catch { answer = ''; }
    if (answer !== 'SESSIONSTARTING') {
      applying = false;
      log(`The game refused the new game settings (${short(answer || 'no answer')}). The world loads again, unchanged.`);
      try { await supervisor.request('settings-leave', {}, { timeoutMs: 15000 }); } catch { /* returns by itself */ }
      throw new HttpError(502, 'game_refused');
    }
    log(`Game settings sent from the web interface (${next.changed.join(', ')}). The world loads with them.`);
    finishApply(next.changed);
    return { status: 202, body: { ok: true, changed: next.changed } };
  });
  route('POST', /^\/api\/admin\/game-settings\/cancel$/, 'admin', async () => {
    if (applying) throw new HttpError(409, 'busy');
    const st = await freshStatus();
    if (!st || !st.ok || st.mode !== 'settings') throw new HttpError(409, 'not_in_settings_mode');
    expectOk(await sup('settings-leave', {}, { timeoutMs: 15000 }));
    log('Settings mode cancelled from the web interface');
    return { status: 202, body: { ok: true } };
  });

  async function savedWorlds() {
    const r = expectOk(await sup('worlds'));
    const worlds = Array.isArray(r.worlds) ? r.worlds : [];
    if (settings.get().worldDrafts.length) {
      settings.discardWorldDrafts(new Set(worlds.filter(w => w.hasSave === true).map(w => w.name)));
    }
    return worlds;
  }
  route('GET', /^\/api\/admin\/worlds$/, 'admin', async ({ url }) => {
    const worlds = await savedWorlds();
    const drafts = new Map(settings.get().worldDrafts.map(w => [w.name, {
      ...w, pending: true, customGame: gameSettings.newWorldValues(w.settings).changed.length > 0,
    }]));
    const list = worlds.map(w => {
      const draft = drafts.get(w.name);
      if (!draft) return { ...w, pendingEdit: settings.get().worldEdits.some(edit => edit.name === w.name) };
      drafts.delete(w.name);
      return { ...w, ...draft };
    });
    const entries = [...list, ...drafts.values()];
    if (url.searchParams.get('overview') === '1') await addSaveOverviews(entries.filter(w=>!w.pending && w.lastSave), w=>w.name);
    return { status: 200, body: { worlds: entries } };
  });
  route('GET', /^\/api\/admin\/world-defaults$/, 'admin', async () => ({
    status: 200, body: { settings: gameSettings.worldDefaults(), schema: gameSettings.publicSchema() },
  }));
  const worldEdit = name => settings.get().worldEdits.find(w => w.name === name);
  const editToken = edit => edit ? JSON.stringify([edit.revision, edit.settings]) : null;
  async function worldSettings(name) {
    const reply = await sup('world-settings', { name }, { timeoutMs: 20000 });
    if (reply?.ok !== true) throw new HttpError(reply?.code === 'busy' ? 409 : 503, reply?.code === 'busy' ? 'busy' : 'save_unavailable');
    return reply;
  }
  route('GET', /^\/api\/admin\/world-settings$/, 'admin', async ({ url }) => {
    const name = url.searchParams.get('world') || '';
    if (!WORLD_NAME.test(name)) throw new HttpError(400, 'bad_request');
    const saved = await worldSettings(name), edit = worldEdit(name);
    return { status: 200, body: { settings: saved.settings, schema: gameSettings.publicSchema(),
      customGame: saved.customGame, revision: saved.revision, pendingSettings: edit?.settings || null,
      stale: Boolean(edit && edit.revision !== saved.revision), editToken: editToken(edit) } };
  });
  let worldActionInProgress = false;
  route('POST', /^\/api\/admin\/worlds$/, 'admin', async ({ body }) => {
    if (worldActionInProgress) throw new HttpError(409, 'busy');
    worldActionInProgress = true;
    try { return await worldAction(body); } finally { worldActionInProgress = false; }
  });
  function worldValues(values) {
    try { return gameSettings.newWorldValues(values === undefined ? {} : values); }
    catch (e) { throw new HttpError(400, 'invalid_settings', { field: e.field || 'settings' }); }
  }
  function confirmWorldLaunch(body, st) {
    if (!st?.ok) throw new HttpError(502, 'supervisor_unavailable');
    if (st.mode || ['preparing', 'loading', 'waiting', 'stopping'].includes(st.game)) throw new HttpError(409, 'busy');
    if (Number(st.players) > 0 && body.allowDisconnect !== true) throw new HttpError(409, 'world_players_changed');
  }
  async function launchNewWorld(body, plan, st, requireConfirmation) {
    if (requireConfirmation || plan.changed.length) confirmWorldLaunch(body, st);
    if (plan.changed.length) {
      expectOk(await sup('new-world', { name: body.name, settings: plan.settings }, { timeoutMs: 230000 }));
      settings.update({ server: { world: body.name, saveName: 'AutoSave0.sav' } });
      settings.discardWorldDrafts(new Set([body.name]));
      log('Custom world created from the web interface');
      return { status: 200, body: { ok: true } };
    }
    const { world, saveName } = settings.get().server;
    settings.update({ server: { world: body.name, saveName: 'AutoSave0.sav' } });
    try { expectOk(await sup('new-world', { name: body.name }, { timeoutMs: 15000 })); }
    catch (error) {
      if (error.code === 'game_refused') settings.update({ server: { world, saveName } });
      throw error;
    }
    log('World action requested from the web interface: new');
    return { status: 200, body: { ok: true } };
  }
  async function worldAction(body) {
    const { action, name } = body;
    if (!['use', 'new', 'delete', 'edit-draft', 'discard-draft', 'edit-world-settings'].includes(action) || typeof name !== 'string' || !WORLD_NAME.test(name)) {
      throw new HttpError(400, 'bad_request');
    }
    if (action === 'delete' && body.confirm !== name) throw new HttpError(400, 'bad_request');
    const known = await savedWorlds();
    const real = known.find(w => w.name === name);
    const draft = settings.get().worldDrafts.find(w => w.name === name);
    if (action === 'edit-draft' || action === 'discard-draft') {
      if (!draft) throw new HttpError(404, 'not_found');
      const st = await freshStatus();
      if (real || st?.world === name) throw new HttpError(409, 'busy');
      if (action === 'edit-draft') settings.prepareWorld(name, worldValues(body.settings).settings, { replace: true });
      else settings.discardWorldDrafts(new Set([name]));
      return { status: 200, body: { ok: true, pending: true } };
    }
    if (action === 'edit-world-settings') {
      if (!real) throw new HttpError(404, 'not_found');
      const saved = await worldSettings(name), edit = worldEdit(name);
      if (body.revision !== saved.revision || (body.editToken ?? null) !== editToken(edit)) throw new HttpError(409, 'world_save_changed');
      let plan;
      try { plan = gameSettings.merge(saved.settings, body.settings); }
      catch (e) { throw new HttpError(400, 'invalid_settings', { field: e.field || 'settings' }); }
      settings.setWorldEdit(name, saved.revision, Object.fromEntries(plan.changed.map(key => [key, plan.settings[key]])));
      return { status: 200, body: { ok: true } };
    }
    if (action === 'use') {
      if (draft) {
        const st = await freshStatus();
        if (real || st?.world === name) throw new HttpError(409, 'busy');
        return launchNewWorld(body, worldValues(draft.settings), st, true);
      }
      // The web server is the only writer of Web/settings.json: it records the world,
      // then the supervisor restarts the game, which reads the settings at each start.
      if (!real) throw new HttpError(400, 'bad_request');
      const edit = worldEdit(name);
      if (edit || body.editToken) {
        if (!edit || body.editToken !== editToken(edit)) throw new HttpError(409, 'world_save_changed');
        confirmWorldLaunch(body, await freshStatus());
        const reply = await sup('load-world-settings', { name, revision: edit.revision, settings: edit.settings }, { timeoutMs: 230000 });
        if (reply?.code === 'world_save_changed') throw new HttpError(409, 'world_save_changed');
        expectOk(reply);
        settings.completeWorldEdit(name, reply.saveName);
        log('Prepared game settings applied to the selected world');
        return { status: 200, body: { ok: true } };
      }
      settings.update({ server: { world: name } });
      expectOk(await sup('restart', {}, { timeoutMs: 15000 }));
      log('World action requested from the web interface: use');
      return { status: 200, body: { ok: true } };
    }
    if (action === 'new') {
      // A new world next to the others: recorded as the world to play, created once by
      // the supervisor (one-time permission to create), loaded normally afterwards.
      if (real || draft) throw new HttpError(409, 'world_exists');
      if (body.loadNow !== undefined && typeof body.loadNow !== 'boolean') throw new HttpError(400, 'bad_request');
      const plan = worldValues(body.settings);
      const st = await freshStatus();
      if (st?.world === body.name) throw new HttpError(409, 'world_exists');
      if (body.loadNow === false) {
        if (!settings.prepareWorld(body.name, plan.settings)) throw new HttpError(409, 'world_exists');
        return { status: 200, body: { ok: true, pending: true } };
      }
      return launchNewWorld(body, plan, st, body.loadNow === true);
    }
    if (!real) throw new HttpError(404, 'not_found');
    const removed = await sup('delete-world', { name, confirm: body.confirm });
    if (removed?.code === 'world_in_use') throw new HttpError(409, 'world_in_use');
    expectOk(removed);
    if (worldEdit(name)) settings.setWorldEdit(name, '', {});
    log(`World action requested from the web interface: ${body.action}`);
    return { status: 200, body: { ok: true } };
  }

  // Summary of a world or of one of its archives, for the details window of the administration: when, the wave then, the game settings
  // of that save, the players (names known to the interface only, never an identifier), the progress, and places for a small map.
  // The save is read on demand (a few hundred ms), the last ones are kept by file and date.
  const summaries = new Map();
  const overviews = new Map();
  let overviewQueue = Promise.resolve();
  function saveLocation(world, saveName, archive = '') {
    validateNames(world,saveName);
    const relative = (archive ? archiveDir(world,saveName)+'/'+archive : 'StarRupture/Saved/SaveGames/'+world)+'/'+saveName;
    return {root:path.join(serverFiles, selected(settings.get().server.release, serverFiles)), relative};
  }
  const { searchedBase } = View;
  async function addSaveOverviews(entries, worldOf, archiveOf = () => '') {
    if (!serverFiles) return;
    for (const entry of entries) {
      entry.overview = null;
      try {
        const {root, relative} = saveLocation(worldOf(entry), entry.saveName || 'AutoSave0.sav', archiveOf(entry));
        const st = safeStat(relative, root);
        if (!st?.isFile()) continue;
        const file = path.join(root,relative);
        const key = file+'|'+st.size+'|'+st.mtimeMs+'|'+st.ctimeMs;
        if (!overviews.has(key)) {
          // A world with many archives should not decode all of the saves concurrently.
          const read = overviewQueue.then(async () => {
            try {
              const m = await readSaveFile(file), w = m.world || {}, players = m.players || [];
              const geoscanners = w.geoscanners || [], bases = w.abandonedBases || [], cores = w.baseCores || [];
              return { ids:players.map(p=>p.id), players:players.length, locatedPlayers:players.filter(p=>Number.isFinite(p.position?.x) && Number.isFinite(p.position?.y)).length,
                playtime:Number.isFinite(w.playtime) ? w.playtime : null,
                reactor:w.reactor?.forgotten_Engine ? w.reactor.forgotten_Engine !== 'Inactive' : null,
                geoscanners:geoscanners.length ? {total:geoscanners.length, activated:geoscanners.filter(g=>g.state==='Activated').length} : null,
                // Where the game was: what the players built, reached and searched.
                dataPoints:w.dataPoints ?? null, built:countBuildings(m.buildingNames, m.buildings),
                cores:cores.length ? {count:cores.length, level:Math.max(...cores.map(c=>c.level || 0))} : null,
                bases:bases.length ? {total:bases.length, searched:bases.filter(searchedBase).length} : null,
                corporations:(w.corporations || []).filter(c=>!c.hidden && c.name !== 'StartingCorporation').map(c=>({name:c.name, level:c.level})) };
            } catch { return null; }
          });
          overviewQueue = read;
          overviews.set(key,read);
          while (overviews.size > 128) overviews.delete(overviews.keys().next().value);
        }
        const found = await overviews.get(key);
        // The names the interface knows today, never the identifiers.
        if (found) { const { ids, ...rest } = found; entry.overview = { ...rest, people:ids.map(id=>seen.get(id) || names.get(id) || null).filter(Boolean) }; }
      } catch { /* an unavailable save must not hide a world or its archives */ }
    }
  }
  function summarise(m, st, archive, createdUtc) {
    const w = m.world || {}, wt = w.waveTimerActor, now = m.worldTimeSeconds;
    const gb = {};
    for (const g of w.geoscanners || []) { const k = String(g.state || 'Unknown'); gb[k] = (gb[k] || 0) + 1; }
    const bases = w.abandonedBases || [];
    return {
      savedAt: createdUtc || new Date(st.mtimeMs).toISOString(), sizeBytes: st.size, archive: archive || null,
      playtime: w.playtime ?? null, worldTime: typeof now === 'number' ? now : null,
      wave: wt && typeof wt.nextTime === 'number' && typeof now === 'number' ? { phase: wt.nextPhase, left: Math.max(0, Math.round(wt.nextTime - now)) } : null,
      gameSettings: w.customGameSettings ? gameSettings.fromGame(w.customGameSettings) : null,
      customGame: !!(w.customGameSettings && w.customGameSettings.bCustomGameSettingsApplied),
      players: (m.players || []).map((p, i) => ({ number: i + 1, name: names.get(p.id) || null, profession: p.profession || null,
        skills: (p.skills || []).map((k) => ({ skill: k.skill, level: k.level })), lem: p.lem ? p.lem.items.length : 0,
        position: p.position ? { x: p.position.x, y: p.position.y } : null })),
      corporations: (w.corporations || []).filter((c) => !c.hidden).map((c) => ({ name: c.name, level: c.level })),
      reactor: w.reactor || null, dataPoints: w.dataPoints ?? null, baseCores: (w.baseCores || []).map((c) => ({ name: c.name || null, level: c.level, x: c.x, y: c.y })),
      built: countBuildings(m.buildingNames, m.buildings),
      geoscanners: { total: (w.geoscanners || []).length, activated: gb.Activated || 0 },
      bases: { total: bases.length, searched: bases.filter(searchedBase).length },
      depleted: Array.isArray(w.depletedGatherables) ? w.depletedGatherables.length : 0,
    };
  }
  route('GET', /^\/api\/admin\/save-summary$/, 'admin', async ({ url }) => {
    const world = url.searchParams.get('world') || '', archive = url.searchParams.get('archive') || '';
    if (!WORLD_NAME.test(world) || (archive && (!ARCHIVE_NAME.test(archive) || archive.includes('..')))) throw new HttpError(400, 'bad_request');
    if (!serverFiles) throw new HttpError(503, 'save_unavailable');
    const saveName = url.searchParams.get('save') || 'AutoSave0.sav';
    let root, relative;
    try { ({root,relative} = saveLocation(world,saveName,archive)); }
    catch { throw new HttpError(400, 'bad_request'); }
    const file = path.join(root,relative);
    const dir = path.dirname(file);
    let st;
    try { st = safeStat(relative, root); if (!st?.isFile()) throw Error('Missing save'); } catch { throw new HttpError(404, 'not_found'); }
    const key = file + '|' + st.mtimeMs;
    if (!summaries.has(key)) {
      let m;
      try { m = await readSaveFile(file); } catch { throw new HttpError(503, 'save_unavailable'); }
      let created = null;
      if (archive) { try { created = new Date(fs.readFileSync(path.join(dir, 'created-utc.txt'), 'utf8').trim()).toISOString(); } catch { created = null; } }
      summaries.set(key, summarise(m, st, archive, created));
      while (summaries.size > 6) summaries.delete(summaries.keys().next().value);
    }
    return { status: 200, body: { world, ...summaries.get(key) } };
  });
  // Maintenance (administrators): restart the Web interface only (the game goes on), or set the connection history and the play time
  // ranking back to zero (the former file is kept). Nothing here touches Docker: the interface has no access to it, on Unraid or elsewhere.
  route('POST', /^\/api\/admin\/maintenance$/, 'admin', async ({ body }) => {
    const action = body && body.action;
    if (action === 'restart-web') {
      log('Web interface restart requested from the web interface');
      expectOk(await sup('web-restart'));
      return { status: 202, body: { ok: true } };
    }
    if (action === 'reset-stats') {
      const r = history.reset();
      log(`Connection history and play time reset from the web interface${r.backup ? ` (former file kept: ${r.backup})` : ''}`);
      return { status: 200, body: { ok: true, backup: r.backup } };
    }
    throw new HttpError(400, 'bad_request');
  });
  route('GET', /^\/api\/admin\/archives$/, 'admin', async ({ url }) => {
    const world = url.searchParams.get('world') || '';
    if (!WORLD_NAME.test(world)) throw new HttpError(400, 'bad_request');
    const r = expectOk(await sup('archives', { world }));
    const entries = Array.isArray(r.archives) ? r.archives : [];
    if (url.searchParams.get('overview') === '1') await addSaveOverviews(entries, ()=>world, a=>a.name);
    return { status: 200, body: { archives: entries } };
  });
  let downloadActive = false;
  route('GET', /^\/api\/admin\/download$/, 'admin', async ({ req, res, url }) => {
    const world = url.searchParams.get('world') || '', kind = url.searchParams.get('kind') || '';
    const archive = url.searchParams.get('archive') || '', saveName = url.searchParams.get('save') || 'AutoSave0.sav';
    try { validateNames(world,saveName); } catch { throw new HttpError(400,'bad_request'); }
    if (!['world','save','archive'].includes(kind) || (kind === 'archive' ? !ARCHIVE_ID.test(archive) : Boolean(archive))) {
      throw new HttpError(400,'bad_request');
    }
    if (!serverFiles) throw new HttpError(503,'save_unavailable');
    const filename = [world, ...(kind === 'archive' ? [archive] : []), ...(kind !== 'world' ? [saveName.slice(0,-4)] : [])].join(' - ')+'.zip';
    const headers = { 'Content-Type':'application/zip','Cache-Control':'private, no-store',
      'Content-Disposition':`attachment; filename="${filename}"` };
    if (downloadActive) throw new HttpError(409,'busy');
    downloadActive = true;
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    res.once('close',disconnect);
    let temp, output, generating = true;
    try {
      const root = path.join(serverFiles, selected(settings.get().server.release, serverFiles));
      const sources = collectDownload(root,{world,kind,archive,saveName});
      if (req.method === 'HEAD') { res.writeHead(200,headers); res.end(); return; }
      temp = await fs.promises.mkdtemp(path.join(os.tmpdir(),'atlas-save-export-'));
      output = path.join(temp,'download.zip');
      const size = await writeSaveZip(output,sources,controller.signal);
      controller.signal.throwIfAborted();
      generating = false; downloadActive = false;
      res.writeHead(200,{...headers,'Content-Length':size});
      await pipeline(fs.createReadStream(output),res,{signal:controller.signal});
    } catch (error) {
      if (controller.signal.aborted) return;
      if (res.headersSent) { res.destroy(); return; }
      if (error.code === 'world_save_changed' || error.code === 'ENOENT') throw new HttpError(409,'world_save_changed');
      if (error.code === 'bad_request') throw new HttpError(400,'bad_request');
      throw new HttpError(503,'save_unavailable');
    } finally {
      res.off('close',disconnect);
      if (output) await fs.promises.rm(output,{force:true}).catch(()=>{});
      if (temp) await fs.promises.rmdir(temp).catch(()=>{});
      if (generating) downloadActive = false;
    }
  });

  route('DELETE', /^\/api\/admin\/archives$/, 'admin', async ({ body }) => {
    const { world, archive, revision } = body;
    const saveName = body.saveName ?? 'AutoSave0.sav';
    if (typeof world !== 'string' || typeof archive !== 'string' || !ARCHIVE_ID.test(archive)
        || typeof revision !== 'string' || !revision || revision.length > 128) throw new HttpError(400, 'bad_request');
    try { archiveDir(world,saveName); } catch { throw new HttpError(400, 'bad_request'); }
    const removed = await sup('delete-archive', { world, archive, saveName, revision });
    if (['busy','archive_changed'].includes(removed?.code)) throw new HttpError(409, removed.code);
    expectOk(removed);
    return { status: 200, body: { ok: true } };
  });
  route('POST', /^\/api\/admin\/archives\/keep$/, 'admin', async ({ body }) => {
    const { world, archive, keep } = body;
    const saveName = body.saveName ?? 'AutoSave0.sav';
    if (typeof world !== 'string' || typeof archive !== 'string' || !ARCHIVE_ID.test(archive) || typeof keep !== 'boolean') throw new HttpError(400, 'bad_request');
    try { archiveDir(world,saveName); } catch { throw new HttpError(400, 'bad_request'); }
    const r = await sup('keep-archive', { world, archive, saveName, keep });
    if (r?.code === 'archive_changed') throw new HttpError(409, r.code);
    expectOk(r);
    return { status: 200, body: { ok: true, kept: keep } };
  });
  route('POST', /^\/api\/admin\/restore$/, 'admin', async ({ body }) => {
    if (typeof body.archive !== 'string' || !ARCHIVE_NAME.test(body.archive) || body.archive.includes('..')) throw new HttpError(400, 'bad_request');
    const world = typeof body.world === 'string' && WORLD_NAME.test(body.world) ? body.world : undefined;
    if (body.saveName !== undefined) {
      try { archiveDir(world,body.saveName); } catch { throw new HttpError(400, 'bad_request'); }
    }
    const r = expectOk(await sup('restore', { archive: body.archive, world, saveName:body.saveName }, { timeoutMs: 120000 }));
    // Restored in place: the same world stays the world to play.
    if (r.world && WORLD_NAME.test(r.world)) settings.update({ server: { world: r.world, ...(r.saveName ? {saveName:r.saveName} : {}) } });
    log('Archive restore requested from the web interface');
    return { status: 200, body: { ok: true, world: r.world || null } };
  });

  // Map discovery: the page names the players by their number in the save, their identifiers stay on the server.
  route('POST', /^\/api\/admin\/discovery$/, 'admin', async ({ body }) => {
    const { mode, players } = body;
    if (!['reveal', 'share'].includes(mode) || !Array.isArray(players) || players.length > 64 || players.length < (mode === 'share' ? 2 : 1)
        || new Set(players).size !== players.length || !players.every((n) => Number.isInteger(n) && n > 0)) throw new HttpError(400, 'bad_request');
    const sv = await loadSave();
    if (!sv) throw new HttpError(503, 'save_unavailable');
    const ids = players.map((n) => sv.players?.[n - 1]?.id);
    if (!ids.every(Boolean)) throw new HttpError(404, 'not_found');
    const r = await sup('discovery', { mode, players: ids }, { timeoutMs: 120000 });
    if (r?.code === 'busy') throw new HttpError(409, 'busy');
    expectOk(r);
    log('Map discovery changed from the web interface');
    return { status: 200, body: { ok: true } };
  });

  // Data points and corporation levels. The supervisor holds the rules (progress.cjs): numbers in range, a level never goes down.
  route('POST', /^\/api\/admin\/progress$/, 'admin', async ({ body }) => {
    const { dataPoints, corporations } = body, asked = { dataPoints, corporations };
    if (!validProgress(asked)) throw new HttpError(400, 'bad_request');
    // The data points alone, the game online: changed in the running game, no restart (points-live.cjs). The levels have no such way.
    // live: true is what the page promised (no restart): when the game went offline meanwhile, it is refused, never done otherwise.
    const alone = corporations === undefined, st = pointsLive && alone ? await supStatus() : null;
    const ready = Boolean(st && st.ok && st.game === 'online' && !st.mode);
    if (body.live === true && !alone) throw new HttpError(400, 'bad_request');
    if (body.live === true && !ready) throw new HttpError(409, 'game_offline');
    if (ready) {
      try {
        const r = await pointsLive.apply({ dataPoints });
        if (r.after !== null) pointsSet = { world: st.world, since: st.since || '', value: r.after, at: now() };
        return { status: 200, body: { ok: true, live: true, ...r } };
      } catch (e) {
        const m = e && LIVE_ERRORS[e.code];
        if (m) throw new HttpError(m[0], m[1]);
        throw e;
      }
    }
    const r = await sup('progress', asked, { timeoutMs: 120000 });
    if (r?.code === 'busy') throw new HttpError(409, 'busy');
    expectOk(r);
    log('World progress changed from the web interface');
    return { status: 200, body: { ok: true } };
  });

  // ---- Items of a connected player, without a restart (inventory-live.cjs): administrators only.
  const LIVE_ERRORS = { game_offline: [409, 'game_offline'], player_offline: [404, 'player_offline'], game_error: [502, 'game_error'], busy: [409, 'busy'],
    effect_missing: [409, 'effect_missing'], player_down: [409, 'player_down'], effect_refused: [409, 'effect_refused'], max_too_low: [409, 'max_too_low'],
    no_wave: [409, 'no_wave'], already_paused: [409, 'already_paused'], not_paused: [409, 'not_paused'],
    wave_running: [409, 'wave_running'], paused: [409, 'paused'], stage_ending: [409, 'stage_ending'], world_paused: [409, 'world_paused'] };
  /** The connected player behind a player of the save when the running game can be asked: {player, status}, or null. */
  async function connected(p) {
    if (!p) return null;
    const [st, lp] = await Promise.all([supStatus(), livePlayers()]);
    if (!st || !st.ok || st.game !== 'online' || st.mode || !Array.isArray(lp)) return null;
    const player = lp.find((x) => x.id && x.id === p.id);
    return player && player.pawn ? { player, status: st } : null;
  }
  const liveCarrier = async (p) => (inventoryLive ? connected(p) : null);
  const bagNow = ({ player, status }, sv, p) => live.bag?.(player, status.world, status.since, p.inventory, p.itemClasses, sv.saveTimestamp) || null;
  /** Class of the game of an item that can be changed live: offered, or already carried in the save. Null otherwise. */
  function liveClass(p, item) {
    if (typeof item !== 'string' || !Object.hasOwn(ITEM_STACKS, item)) return null;
    const cls = p.itemClasses && Object.hasOwn(p.itemClasses, item) ? p.itemClasses[item]
      : Object.hasOwn(ITEMS_OFFERED, item) ? `/Game/Chimera/${ITEMS_OFFERED[item]}${item}.${item}_C` : null;
    return isPlain(cls) ? cls : null;
  }
  async function changeLive(online, sv, p, changes) {
    try {
      const r = await inventoryLive.apply({ pawn: online.player.pawn, changes });
      // The page shows the amounts just counted without waiting for the next reading.
      bagNow(online, sv, p);
      live.bagTold?.(p.id, r.items.map((i) => ({ item: i.item, cls: changes.find((c) => c.item === i.item).cls, total: i.total })));
      return { status: 200, body: { ok: true, live: true, items: r.items, interrupted: r.interrupted } };
    } catch (e) {
      const m = e && LIVE_ERRORS[e.code];
      if (m) throw new HttpError(m[0], m[1]);
      throw e;
    }
  }
  // One item: {player, item, action: 'add' | 'remove' | 'remove-all', amount}. Never through the save: refused when the player is gone.
  route('POST', /^\/api\/admin\/inventory\/live$/, 'admin', async ({ body }) => {
    const { player, item, action, amount } = body;
    if (!Number.isInteger(player) || player < 1 || !['add', 'remove', 'remove-all'].includes(action)
      || (action !== 'remove-all' && !(Number.isInteger(amount) && amount >= 1 && amount <= MAX_AMOUNT))) throw new HttpError(400, 'bad_request');
    const sv = await loadSave();
    if (!sv) throw new HttpError(503, 'save_unavailable');
    const p = sv.players?.[player - 1];
    if (!p) throw new HttpError(404, 'not_found');
    const cls = liveClass(p, item);
    if (!cls) throw new HttpError(400, 'bad_request');
    const online = await liveCarrier(p);
    if (!online) throw new HttpError(404, 'player_offline');
    return changeLive(online, sv, p, [{ item, name: ITEM_NAMES.get(item), cls, ...(action === 'add' ? { add: amount } : { remove: action === 'remove' ? amount : 'all' }) }]);
  });

  // ---- Gauges of a connected player (vitals-live.cjs): administrators only.
  // {player, gauge, action: 'heal' | 'add' | 'remove', amount}: amount in points, by steps of 10, none for heal.
  route('POST', /^\/api\/admin\/vitals\/live$/, 'admin', async ({ body }) => {
    const { player, gauge, action, amount } = body;
    if (!Number.isInteger(player) || player < 1 || !isGaugeChange({ gauge, action, amount })) throw new HttpError(400, 'bad_request');
    const sv = await loadSave();
    if (!sv) throw new HttpError(503, 'save_unavailable');
    const p = sv.players?.[player - 1];
    if (!p) throw new HttpError(404, 'not_found');
    const online = vitalsLive ? await connected(p) : null;
    if (!online) throw new HttpError(404, 'player_offline');
    try {
      const r = await vitalsLive.apply({ player: online.player, gauge, action, amount });
      if (r.after !== null) live.gaugeTold?.(p.id, gauge, r.after);
      return { status: 200, body: { ok: true, ...r } };
    } catch (e) {
      const m = e && LIVE_ERRORS[e.code];
      if (m) throw new HttpError(m[0], m[1]);
      throw e;
    }
  });

  // ---- The fire wave (wave-live.cjs): administrators only. {action: 'pause' | 'resume' | 'start-heat' |
  // 'start-cold' | 'next-stage' | 'to-calm', speed: 'smooth' (by default) | 'fast', for the last two only}. The module asks the game itself, just before, whether the action is possible: outside a wave,
  // the pause crashes the server. 'to-calm' answers after its first stage, the status tells the rest (waveCalming).
  route('POST', /^\/api\/admin\/wave$/, 'admin', async ({ body }) => {
    const { action, speed } = body;
    if (!isWaveRequest({ action, speed })) throw new HttpError(400, 'bad_request');
    if (!waveLive) throw new HttpError(409, 'game_offline');
    try { return { status: 200, body: { ok: true, ...await waveLive.apply({ action, ...(speed === undefined ? {} : { speed }) }), calming: waveLive.calming?.() ?? null } }; } catch (e) {
      const m = e && LIVE_ERRORS[e.code];
      if (m) throw new HttpError(m[0], m[1]);
      throw e;
    }
  });

  // ---- Effects of a connected player (effects-live.cjs): administrators only.
  /** The connected player number n of the save, then act({id, pawn...}): the answer, or the error of the running game. */
  async function onConnected(n, act) {
    const sv = await loadSave();
    if (!sv) throw new HttpError(503, 'save_unavailable');
    const p = sv.players?.[n - 1];
    if (!p) throw new HttpError(404, 'not_found');
    const online = effectsLive ? await connected(p) : null;
    if (!online) throw new HttpError(404, 'player_offline');
    try { return await act(online.player); } catch (e) {
      const m = e && LIVE_ERRORS[e.code];
      if (m) throw new HttpError(m[0], m[1]);
      throw e;
    }
  }
  // {player, effect, action: 'add' | 'remove'}.
  route('POST', /^\/api\/admin\/effects\/live$/, 'admin', async ({ body }) => {
    const { player, effect, action } = body;
    if (!Number.isInteger(player) || player < 1 || !isEffectChange({ effect, action })) throw new HttpError(400, 'bad_request');
    return onConnected(player, async (p) => {
      const { handle, ...r } = await effectsLive.apply({ player: p, effect, action });
      // Shown without waiting for the next reading, which comes at once.
      if (r.interrupted || r.done || action === 'remove') live.effectsTold?.(p.id, r.interrupted ? null : effect, handle);
      return { status: 200, body: { ok: true, ...r } };
    });
  });
  // {player, gauge: 'health' | 'shield', amount}: points added to the maximum, below 0 to lower it, 0 to cancel.
  route('POST', /^\/api\/admin\/vitals\/max$/, 'admin', async ({ body }) => {
    const { player, gauge, amount } = body;
    if (!Number.isInteger(player) || player < 1 || !isMaxChange({ gauge, amount })) throw new HttpError(400, 'bad_request');
    return onConnected(player, async (p) => {
      const r = await effectsLive.setMax({ player: p, gauge, amount });
      live.maximaAgain?.(p.id, [gauge], r.interrupted ? null : r.after);
      return { status: 200, body: { ok: true, ...r } };
    });
  });

  // Inventory of a player: administrators only, players named by their number in the save. The rules are in inventory.cjs.
  route('GET', /^\/api\/admin\/inventory$/, 'admin', async ({ user, url }) => {
    const sv = await loadSave();
    if (!sv?.players?.length) throw new HttpError(503, 'save_unavailable');
    const asked = url.searchParams.get('player'), mine = Math.max(0, findPlayer(sv, user.steamId)), n = asked === null ? mine : Number(asked) - 1;
    if (!sv.players[n]) throw new HttpError(404, 'not_found');
    const list = await livePlayers(), nameOf = (id) => (Array.isArray(list) ? list.find((x) => x.id === id)?.name : null) || seen.get(id) || names.get(id) || null;
    // live: this player is connected, items are added and removed in the running game. ?saved=1: the inventory of the save, for its editor.
    const online = await liveCarrier(sv.players[n]);
    const inventory = (online && url.searchParams.get('saved') !== '1' && bagNow(online, sv, sv.players[n])) || sv.players[n].inventory || null;
    return { status: 200, body: { player: n + 1, live: Boolean(online && inventory), inventory, players: sv.players.map((p, i) => ({ number: i + 1, name: nameOf(p.id) })) } };
  });
  route('POST', /^\/api\/admin\/inventory$/, 'admin', async ({ body }) => {
    const sv = await loadSave();
    if (!sv) throw new HttpError(503, 'save_unavailable');
    if (!Number.isInteger(body.player) || body.player < 1) throw new HttpError(400, 'bad_request');
    const p = sv.players?.[body.player - 1], id = p?.id;
    if (!id) throw new HttpError(404, 'not_found');
    const asked = { player: id, cells: body.cells };
    if (!validInventory(asked)) throw new HttpError(400, 'bad_request');
    // The player is connected and only amounts of plain items change: done in the running game. Anything else goes through the save.
    const online = await liveCarrier(p);
    if (online) {
      const changes = (amountsOf(asked.cells) || []).map((c) => ({ ...c, name: ITEM_NAMES.get(c.item), cls: liveClass(p, c.item) }));
      if (changes.length && changes.every((c) => c.cls && (c.add ?? c.remove) <= MAX_AMOUNT)) return changeLive(online, sv, p, changes);
    }
    asked.cells = asked.cells.map(({ had, ...cell }) => cell);
    const r = await sup('inventory', asked, { timeoutMs: 120000 });
    if (r?.code === 'busy') throw new HttpError(409, 'busy');
    if (/changed in the meantime/.test(r?.error || '')) throw new HttpError(409, 'inventory_changed');
    expectOk(r);
    log('Inventory of a player changed from the web interface');
    return { status: 200, body: { ok: true, ...(online ? { live: false } : {}) } };
  });

  // Content of a personal storage: administrators only, the storage named by its number in the save. Rules in storage.cjs.
  route('GET', /^\/api\/admin\/storage\/(\d{1,12})$/, 'admin', async ({ match }) => {
    const sv = await loadSave();
    if (!sv) throw new HttpError(503, 'save_unavailable');
    const s = Object.values(sv.storages || {}).find((x) => x.id === Number(match[1]));
    if (!s) throw new HttpError(404, 'not_found');
    return { status: 200, body: { storage: s.id, inventory: { columns: s.columns, rows: s.rows, items: s.items } } };
  });
  route('POST', /^\/api\/admin\/storage$/, 'admin', async ({ body }) => {
    const asked = { storage: body.storage, cells: body.cells };
    if (!validStorage(asked)) throw new HttpError(400, 'bad_request');
    const r = await sup('storage', asked, { timeoutMs: 120000 });
    if (r?.code === 'busy') throw new HttpError(409, 'busy');
    if (/changed in the meantime|not in this storage/.test(r?.error || '')) throw new HttpError(409, 'storage_changed');
    expectOk(r);
    log('Content of a storage changed from the web interface');
    return { status: 200, body: { ok: true } };
  });

  // Buildings of the save: what a removal would take, the removal, the name of a building, the check and the
  // repair of the save. The rules are shared with the public site (web/public/js/save/edits.js); the supervisor applies them while
  // the game is stopped (building.cjs). Offered only where the save can be read as text (not in the simulation of the demo).
  const saveText = async () => {
    let bytes = null;
    try { bytes = typeof save.bytes === 'function' ? await save.bytes() : null; } catch { bytes = null; }
    if (!bytes) throw new HttpError(503, 'save_unavailable');
    return bytes;
  };
  const refusedEdit = (e) => new HttpError(/^Invalid /.test(String(e && e.message)) ? 400 : 409, /^Invalid /.test(String(e && e.message)) ? 'bad_request' : 'edit_refused', { detail: String((e && e.message) || '').slice(0, 200) });
  async function changeBuildings(cmd, asked, what) {
    const r = await sup(cmd, asked, { timeoutMs: 180000 });
    if (r?.code === 'busy') throw new HttpError(409, 'busy');
    if (r && r.ok === false && /^Invalid /.test(r.error || '')) throw new HttpError(400, 'bad_request');
    if (r && r.ok === false && r.error) throw new HttpError(409, 'edit_refused', { detail: String(r.error).slice(0, 200) });
    expectOk(r);
    log(what);
    return { status: 200, body: { ok: true } };
  }
  // A machine turned off or on in the running game, found by its place.
  const machineCall = async (run) => {
    if (!machines) throw new HttpError(503, 'unavailable');
    try { return { status: 200, body: await run() }; } catch (e) {
      const m = e && { not_allowed: [400, 'bad_request'], game_offline: [409, 'game_offline'], machine_far: [409, 'machine_far'], busy: [409, 'busy'], game_error: [502, 'game_error'] }[e.code];
      if (m) throw new HttpError(m[0], m[1]);
      throw e;
    }
  };
  route('GET', /^\/api\/admin\/machine$/, 'admin', ({ url }) => machineCall(() => {
    const of = (k) => { const v = url.searchParams.get(k); return v === null || v === '' ? NaN : Number(v); };
    return machines.state({ x: of('x'), y: of('y'), z: of('z') });
  }));
  route('POST', /^\/api\/admin\/machine$/, 'admin', ({ body }) => machineCall(() => machines.turn({ x: body.x, y: body.y, z: body.z }, body.on)));
  route('POST', /^\/api\/admin\/building\/plan$/, 'admin', async ({ body }) => {
    const bytes = await saveText();
    try { return { status: 200, body: SaveEdits.building.summary(bytes, { entities: body.entities, circles: body.circles, dependents: body.dependents }) }; } catch (e) { throw refusedEdit(e); }
  });
  route('POST', /^\/api\/admin\/building$/, 'admin', async ({ body }) => {
    const asked = { entities: body.entities, ...(body.dependents === undefined ? {} : { dependents: body.dependents }) };
    if (!SaveEdits.building.valid(asked) || asked.entities.length > 5000) throw new HttpError(400, 'bad_request');
    return changeBuildings('building', asked, 'Buildings removed from the save from the web interface');
  });
  route('POST', /^\/api\/admin\/building\/name$/, 'admin', async ({ body }) => {
    const asked = { entity: body.entity, name: body.name };
    if (!SaveEdits.name.valid(asked)) throw new HttpError(400, 'bad_request');
    return changeBuildings('name', asked, 'Name of a building changed from the web interface');
  });
  route('GET', /^\/api\/admin\/repair$/, 'admin', async () => {
    const bytes = await saveText();
    try { return { status: 200, body: SaveEdits.repair.inspect(bytes) }; } catch (e) { throw refusedEdit(e); }
  });
  route('POST', /^\/api\/admin\/repair$/, 'admin', async () => changeBuildings('repair', {}, 'Save checked and repaired from the web interface'));

  const adminLookups = new Map();
  async function adminName(steamId) {
    if (names.has(steamId)) return names.get(steamId);
    if (!adminLookups.has(steamId)) adminLookups.set(steamId, cached(() => steam.profileName(steamId), 5 * 60000, now));
    const name = await adminLookups.get(steamId)();
    if (name) names.set(steamId, name);
    return name || null;
  }
  const adminList = async () => {
    const list = [];
    if (adminSteamId) list.push({ steamId: adminSteamId, main: true, added: null });
    for (const a of settings.get().admins) list.push({ steamId: a.steamId, main: false, added: a.added || null });
    return Promise.all(list.map(async (a) => ({ ...a, name: await adminName(a.steamId) })));
  };
  route('GET', /^\/api\/admin\/admins$/, 'admin', async () => ({ status: 200, body: { admins: await adminList() } }));
  route('GET', /^\/api\/admin\/admin-candidates$/, 'admin', async () => {
    const sv = await loadSave();
    const excluded = new Set([adminSteamId, ...settings.get().admins.map((a) => a.steamId)]);
    const players = [];
    for (const [index, player] of (sv?.players || []).entries()) {
      if (!STEAM_ID.test(player.id) || excluded.has(player.id)) continue;
      excluded.add(player.id);
      players.push({ steamId: player.id, name: seen.get(player.id) || player.name || null, number: index + 1 });
    }
    const named = await Promise.all(players.map(async (p) => ({ ...p, name: p.name || await adminName(p.steamId) })));
    return { status: 200, body: { players: named } };
  });
  route('POST', /^\/api\/admin\/admins$/, 'admin', async ({ body }) => {
    if (typeof body.input !== 'string' || body.input.length > 300) throw new HttpError(400, 'bad_request');
    const p = await steam.resolveProfile(body.input);
    if (!p) throw new HttpError(400, 'invalid_profile');
    if (p.steamId === adminSteamId || !settings.addAdmin(p.steamId)) throw new HttpError(409, 'already_admin');
    if (p.name) names.set(p.steamId, p.name);
    publishAdminChange(p.steamId, true);
    log('Administrator added from the web interface');
    return { status: 200, body: { ok: true, admins: await adminList() } };
  });
  route('DELETE', /^\/api\/admin\/admins$/, 'admin', async ({ body, url }) => {
    const id = url.searchParams.get('steamId') || body.steamId;
    if (typeof id !== 'string' || !STEAM_ID.test(id)) throw new HttpError(400, 'bad_request');
    if (adminSteamId && id === adminSteamId) throw new HttpError(403, 'main_admin_protected');
    if (!settings.removeAdmin(id)) throw new HttpError(404, 'not_found');
    adminLookups.delete(id);
    publishAdminChange(id, false);
    log('Administrator removed from the web interface');
    return { status: 200, body: { ok: true, admins: await adminList() } };
  });

  route('POST', /^\/api\/admin\/password$/, 'admin', async ({ body }) => {
    const { kind, value } = body;
    if (!['player', 'admin'].includes(kind) || typeof value !== 'string' || value.length < 1 || value.length > 64 || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new HttpError(400, 'bad_request');
    }
    expectOk(await sup('password', { kind, value }));
    if (kind === 'player') writeJoinCopy(value);
    // The administrator password set here can be read again by the main administrator only.
    if (kind === 'admin') setupRoutes.rememberAdmin(value);
    log(`The ${kind} password was changed from the web interface`);
    return { status: 200, body: { ok: true, restartNeeded: true } };
  });

  route('GET', /^\/api\/admin\/log$/, 'admin', async () => {
    const r = expectOk(await sup('log', { lines: 200 }));
    const all = Array.isArray(r.lines) ? r.lines : [];
    const lines = all.slice(-200).map((l) => redact(String(l).slice(0, 500)));
    // levels[i] is the colour of line i in the console; absent or unknown means normal colour.
    const raw = Array.isArray(r.levels) ? r.levels.slice(-200) : [];
    const levels = lines.map((_, i) => (LEVELS.has(raw[raw.length - lines.length + i]) ? raw[raw.length - lines.length + i] : ''));
    return { status: 200, body: { lines, levels } };
  });

  // ---------------------------------------------------------------- SSE
  // Identity of this run of the web server, sent first on every stream: a page that reconnects to another run (restart, new image)
  // reloads itself, so it never keeps an old code or an old state (request of 14 December 2026).
  const boot = `${process.pid}-${Date.now().toString(36)}`;
  const pageRevision = () => (typeof build === 'function' ? build() : build) || null;
  const clients = new Set();
  let tStatus = null; let tPlayers = null; let tBeat = null; let tFast = null; let lastCount = 0; let attackHot = false; let waveHot = false;
  let busyStatus = false; let busyPlayers = false;

  // Places: published by the background reader when a state changes (or when the list becomes available).
  // Players who may not see the whole map never get the position of a place that is hidden for them.
  function broadcastPois(ev) {
    if (!clients.size || !ev) return;
    for (const c of [...clients]) {
      const whole = c.user.role === 'admin' || settings.get().web.wholeMapForPlayers;
      const changes = ev.full ? [] : (ev.changes || []).map((p) => (whole || p.state !== 'Hidden' ? p : { x: p.x, y: p.y, state: 'Hidden' }));
      write(c, frame('pois', { full: Boolean(ev.full), changes }));
    }
  }
  if (typeof live.onPoisChange === 'function') live.onPoisChange(broadcastPois);

  function write(c, chunk) {
    if (c.res.destroyed || c.res.writableLength > 1024 * 1024) { drop(c); return; }
    c.res.write(chunk);
  }
  function drop(c) { clients.delete(c); try { c.res.end(); } catch { /* closed */ } if (!clients.size) stopTimers(); }
  const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  const publicUser = ({ name, role, main, inSave }) => ({ name, role, main, inSave });

  function updateStreamAccess(c, acc) {
    if (!clients.has(c)) return false;
    if (!acc) {
      write(c, frame('session', { user: null }));
      drop(c);
      return false;
    }
    if (acc.role !== c.user.role || acc.main !== c.user.main || acc.inSave !== c.user.inSave) {
      c.user = { ...c.user, ...acc };
      write(c, frame('session', { user: publicUser(c.user) }));
    }
    return clients.has(c);
  }

  function publishAdminChange(id, admin) {
    for (const c of [...clients]) {
      if (c.user.steamId !== id) continue;
      const { inSave } = c.user;
      const role = admin ? 'admin' : 'player';
      const allowed = admin || inSave || settings.get().web.extraPlayers.includes(id);
      updateStreamAccess(c, allowed ? { role, main: false, inSave } : null);
    }
  }

  const yawOf = (p) => (p && p.rotation && Number.isFinite(p.rotation.yaw) ? (p.rotation.yaw * Math.PI) / 180 : null);
  // Monsters: administrators see those around every player, a player those around them (what the game shows them anyway).
  const MONSTERS_NEAR_CM = 15000;
  function monstersFor(user, mine, game) {
    const all = game && live.monsters ? live.monsters(game.world, game.since) : null;
    if (!all) return null;
    const at = mine && mine.position;
    return all.filter((m) => user.role === 'admin' || (at && Math.hypot(m.x - at.x, m.y - at.y) <= MONSTERS_NEAR_CM)).map((m) => [m.id, m.x, m.y, m.z, m.kind, m.tier, m.hp]);
  }
  function playersPayload(list, user, sv, game) {
    const mine = liveSelf(list, user);
    // Positions of the other players: administrators, and players when the setting allows it; ids never leave the server.
    // number = position of the player in the save (the number /api/map/player/:n expects), null if not in the save.
    return { world: game?.world, since: game?.since, character: privateCharacter(list, user, game, sv), monsters: monstersFor(user, mine, game), players: (Array.isArray(list) ? list : []).map((p) => {
      const shown = p === mine || othersShown(user) !== 'none';
      const i = p.id ? findPlayer(sv, p.id) : -1;
      return { number: i >= 0 ? i + 1 : null, profession: playerProfession(p, sv), name: String(p.name || '').slice(0, 64), position: shown ? p.position || null : null, angle: shown ? yawOf(p) : null, self: p === mine };
    }) };
  }
  function sendLiveMap(c, status) {
    const game = status.game;
    const on = game.state === 'online' && !game.mode;
    const map = on ? live.map?.(game.world, game.since) : null;
    // The Forgotten Engine state is public in the game (map and HUD): sent to everyone, live.
    const reactor = on ? live.reactor?.(game.world, game.since) || null : null;
    const whole = c.user.role === 'admin' || settings.get().web.wholeMapForPlayers;
    // A charge in progress is told to everyone, as the game does; its start is an hour of this server, sent with the hour it is now.
    const scanners = (on ? live.geoscanners?.(game.world, game.since) : null)?.active || [];
    const data = map || reactor || scanners.length ? { radiation: map ? map.radiation : null, ...(map && whole ? { buildings: map.buildings && map.buildings.map(({ x, y, type }) => ({ x, y, type })), foundables: map.foundables } : {}), ...(reactor ? { reactor } : {}), ...(scanners.length ? { scanners } : {}) } : null;
    const key = JSON.stringify([game.world, game.since, data]);
    if (c.mapFrame !== key) { c.mapFrame = key; write(c, frame('map-live', { world: game.world, since: game.since, at: now(), data })); }
  }
  async function tickStatus() {
    if (busyStatus || !clients.size) return;
    busyStatus = true;
    try {
      const d = await liteStatus();
      lastCount = d.players.count;
      // During an attack (monolith or roaming aliens) the page gets the state every 2.5 s: the integrity follows the game closely.
      const ph = d.attackLive && d.attackLive.phase;
      attackHot = Boolean((ph && !['none', 'secured', 'lost'].includes(ph)) || (Array.isArray(d.coresLive) && d.coresLive.some((k) => k.infection > 0.005 && k.infection < 2.995)));
      // The same while a wave is paused or brought back to calm, and until the explosion of a wave that was.
      waveHot = Boolean(d.waveCalming?.running) || Boolean(d.wave && (d.wave.paused || (d.wave.pausedOnce && d.wave.stage === 'PreWave')));
      for (const c of [...clients]) {
        const acc = sessions.get(c.token, { slide: false }) ? await access(c.user.steamId) : null;
        if (updateStreamAccess(c, acc)) { write(c, frame('status', d)); sendLiveMap(c, d); }
      }
    } finally { busyStatus = false; }
  }
  async function tickPlayers() {
    if (busyPlayers || !clients.size || lastCount <= 0) return;
    busyPlayers = true;
    try {
      const [list, sv, status] = await Promise.all([livePlayers(), loadSave(), supStatus()]);
      const game = gameOf(status);
      if (game.state !== 'online' || game.mode) return;
      for (const c of [...clients]) {
        if (!sessions.get(c.token, { slide: false })) continue;
        write(c, frame('players', playersPayload(list, c.user, sv, game)));
        // The live map (Forgotten Engine, radiation, markers) follows at the pace of the players, not every 5 s;
        // sent only when it changed.
        sendLiveMap(c, { game });
      }
    } finally { busyPlayers = false; }
  }
  // Repeated at the pace of the settings. The next one waits at least as long as the last one took: the reads never fill the queue of
  // the game control service, whatever the pace and the number of players.
  function repeat(fn, ms) {
    const h = { off: false, timer: null };
    const next = (wait) => {
      h.timer = setTimeout(async () => {
        const at = Date.now();
        try { await fn(); } catch { /* the next one tries again */ }
        const took = Date.now() - at;
        if (!h.off) next(Math.max(ms * refreshPace(settings.get()) - took, took, 250));
      }, wait);
      h.timer.unref();
    };
    next(ms * refreshPace(settings.get()));
    return h;
  }
  const stopRepeat = (h) => { if (h) { h.off = true; clearTimeout(h.timer); } };
  function startTimers() {
    if (tStatus) return;
    tStatus = repeat(tickStatus, 5000);
    tFast = repeat(async () => { if (attackHot || waveHot) await tickStatus(); }, 2500);
    tPlayers = repeat(tickPlayers, 2000);
    tBeat = setInterval(() => { for (const c of [...clients]) write(c, ': ping\n\n'); }, 15000);
    tBeat.unref();
  }
  function stopTimers() { stopRepeat(tStatus); stopRepeat(tPlayers); stopRepeat(tFast); clearInterval(tBeat); tStatus = tPlayers = tBeat = tFast = null; busyStatus = busyPlayers = false; attackHot = waveHot = false; }

  async function openEvents(req, res, ctx) {
    // A dozen pages for one person, so that nobody takes the place of the others.
    if (clients.size >= 100 || [...clients].filter((c) => c.user.steamId === ctx.user.steamId).length >= 12) throw new HttpError(503, 'too_many_streams');
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const c = { res, token: ctx.token, user: ctx.user };
    clients.add(c);
    req.on('close', () => { clients.delete(c); if (!clients.size) stopTimers(); });
    res.write('retry: 5000\n\n');
    write(c, frame('hello', { boot, build: pageRevision() }));
    write(c, frame('session', { user: publicUser(c.user) }));
    startTimers();
    const d = await liteStatus();
    lastCount = d.players.count;
    if (!clients.has(c)) return;
    write(c, frame('status', d));
    sendLiveMap(c, d);
    if (d.players.count > 0) {
      const [list, sv] = await Promise.all([livePlayers(), loadSave()]);
      if (clients.has(c) && sessions.get(c.token, { slide: false })) write(c, frame('players', playersPayload(list, c.user, sv, d.game)));
    }
  }

  // ---------------------------------------------------------------- auth
  function origin(req) {
    return steam.origin(proxy.isSecure(req) ? 'https' : 'http', proxy.host(req));
  }
  function redirect(res, location, cookies = []) {
    res.writeHead(302, { Location: location, 'Cache-Control': 'no-store', ...(cookies.length ? { 'Set-Cookie': cookies } : {}) });
    res.end();
  }
  const flashCookie = (req, value) => cookie(FLASH, value, { secure: proxy.isSecure(req), maxAgeSec: value ? 300 : 0 });

  async function auth(req, res, url) {
    const p = url.pathname;
    if (p === '/auth/steam' || p === '/auth/steam/return') {
      if (req.method !== 'GET') { sendError(res, 405, 'method_not_allowed', {}, { Allow: 'GET' }); return true; }
      const lim = limiter.hit(`login:${proxy.clientIp(req)}`);
      if (!lim.allowed) { sendError(res, 429, 'rate_limited', { retryAfterSec: lim.retryAfterSec }, { 'Retry-After': String(lim.retryAfterSec) }); return true; }
      const o = origin(req);
      if (!o) { sendError(res, 400, 'bad_request'); return true; }
      if (!(await hostAllowed(req))) {
        log('Sign-in refused: this address is not declared in the settings (Public address of the interface)');
        redirect(res, '/', [flashCookie(req, 'address')]);
        return true;
      }
      if (p === '/auth/steam') { redirect(res, steam.loginUrl(o)); return true; }
      const query = {};
      for (const k of new Set(url.searchParams.keys())) { const all = url.searchParams.getAll(k); query[k] = all.length === 1 ? all[0] : all; }
      const v = await steam.verify(query, o);
      if (!v.ok) {
        log(`Sign-in failed (${v.error})`);
        redirect(res, '/', [flashCookie(req, v.error === 'steam_unavailable' ? 'unavailable' : 'failed')]);
        return true;
      }
      const acc = await access(v.steamId);
      if (!acc) {
        log('Sign-in refused: this Steam account is not authorised');
        redirect(res, '/', [flashCookie(req, 'refused'), cookie(OWN, v.steamId, { secure: proxy.isSecure(req), maxAgeSec: 300 })]);
        return true;
      }
      const name = await steam.profileName(v.steamId);
      if (name) names.set(v.steamId, name);
      const token = sessions.create({ steamId: v.steamId, name });
      log(`Sign-in accepted (${acc.role})`);
      redirect(res, '/', [cookie(COOKIE, token, { secure: proxy.isSecure(req), maxAgeSec: sessions.TTL_SEC }), flashCookie(req, '')]);
      return true;
    }
    if (p === '/auth/logout') {
      if (req.method !== 'POST') { sendError(res, 405, 'method_not_allowed', {}, { Allow: 'POST' }); return true; }
      checkWrite(req);
      const token = parseCookies(req.headers.cookie)[COOKIE];
      if (token) sessions.destroy(token);
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie(COOKIE, '', { secure: proxy.isSecure(req), maxAgeSec: 0 }) });
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- dispatcher
  async function handle(req, res, url) {
    const p = url.pathname;
    if (p.startsWith('/auth/')) return auth(req, res, url);

    if (p === '/api/session') {
      if (req.method !== 'GET' && req.method !== 'HEAD') { sendError(res, 405, 'method_not_allowed', {}, { Allow: 'GET' }); return true; }
      const ctx = await authenticate(req);
      const flash = parseCookies(req.headers.cookie)[FLASH];
      const own = parseCookies(req.headers.cookie)[OWN];
      const clear = [];
      if (flash) clear.push(flashCookie(req, ''));
      if (own) clear.push(cookie(OWN, '', { secure: proxy.isSecure(req), maxAgeSec: 0 }));
      const extra = clear.length ? { 'Set-Cookie': clear } : {};
      const don = donationUrl(); // shown in the footer of every page, the sign-in page included
      const revision = pageRevision();
      const sessionInfo = (body) => ({ ...body, ...(don ? { donationUrl: don } : {}), ...(revision ? { pageBuild: revision } : {}), ...(demo ? { demo: true, siteUrl: PROJECT.SITE_URL || null } : {}) });
      // The own identifier goes to its owner only, in this answer: to a refused person (to be added) and, while
      // no administrator is declared, to the person signed in (to declare themselves in ADMIN_STEAM_ID).
      const noAdmin = !adminSteamId && settings.get().admins.length === 0;
      const setup = setupPending();
      const ownOf = (id) => (/^7656119\d{10}$/.test(String(id || '')) ? { ownSteamId: id, noAdmin } : {});
      if (ctx.user) {
        sendJson(res, 200, sessionInfo({ user: publicUser(ctx.user), ...(setup ? { setup: true } : {}), ...(noAdmin ? ownOf(ctx.user.steamId) : {}) }), extra);
      } else if (ctx.refused || flash === 'refused') sendJson(res, 200, sessionInfo({ user: null, refused: true, ...(setup ? { setup: true } : {}), ...ownOf(ctx.refused ? ctx.refusedId : own) }), extra);
      else if (flash === 'address') sendJson(res, 200, sessionInfo({ user: null, error: 'address_not_declared' }), extra);
      else if (flash === 'failed' || flash === 'unavailable') sendJson(res, 200, sessionInfo({ user: null, error: flash === 'failed' ? 'login_failed' : 'steam_unavailable' }), extra);
      else sendJson(res, 200, sessionInfo({ user: null }), extra);
      return true;
    }

    const isApi = p === '/events' || p === '/api' || p.startsWith('/api/');
    if (!isApi) return false;
    const ctx = await authenticate(req);
    if (!ctx.user) {
      // access withdrawn since sign-in: say so on the next visit to the shell
      sendError(res, 401, 'unauthenticated', {}, ctx.refused ? { 'Set-Cookie': flashCookie(req, 'refused') } : {});
      return true;
    }

    if (p === '/events') {
      if (req.method !== 'GET') { sendError(res, 405, 'method_not_allowed', {}, { Allow: 'GET' }); return true; }
      await openEvents(req, res, ctx);
      return true;
    }

    const method = req.method === 'HEAD' ? 'GET' : req.method;
    const candidates = routes.filter((r) => r.re.test(p));
    if (!candidates.length) { sendError(res, 404, 'not_found'); return true; }
    const r = candidates.find((c) => c.method === method);
    if (!r) { sendError(res, 405, 'method_not_allowed', {}, { Allow: candidates.map((c) => c.method).join(', ') }); return true; }
    if (method !== 'GET') checkWrite(req);
    if ((r.role === 'admin' || r.role === 'main') && ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');
    if (r.role === 'main' && !ctx.user.main) throw new HttpError(403, 'main_admin_only');
    const body = method === 'GET' ? {} : r.raw ? await readRaw(req) : await readJson(req);
    const out = await r.fn({ req, res, url, match: r.re.exec(p), body, user: ctx.user });
    if (out) sendJson(res, out.status, out.body);
    return true;
  }

  function close() {
    for (const c of [...clients]) { try { c.res.end(); } catch { /* closed */ } }
    clients.clear();
    stopTimers();
    if (tTrack) clearInterval(tTrack);
    if (tCommands) clearInterval(tCommands);
    history.flush();
  }

  return { handle, isAuthenticated: async (req) => Boolean((await authenticate(req)).user), isAdmin: async (req) => (await authenticate(req)).user?.role === 'admin', close, _clients: clients, _tick: { status: tickStatus, players: tickPlayers, track: trackPlayers } };
}

module.exports = { createApi, redact };
