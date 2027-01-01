'use strict';
// Entry point of the web interface, started by the container supervisor.
// Environment: WEB_PORT (8780), WEB_HOST (0.0.0.0), WEB_ADDRESS (public names of the interface), ADMIN_STEAM_ID,
// SR_SERVER_FILES (/home/steam/server-files), SR_SUPERVISOR_SOCKET (/tmp/sr-supervisor.sock), SR_SAVE_FILE (optional).

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const tls = require('./tls.cjs');
const path = require('node:path');

const { createHandler } = require('./http.cjs');
const { createApi } = require('./api.cjs');
const { createSteam } = require('./steam.cjs');
const { createSessions, createLimiter, createProxyInfo } = require('./sessions.cjs');
const { createStore, refreshPace } = require('./settings.cjs');
const { createSupervisorClient } = require('./supervisor-client.cjs');

// Same line format as the other scripts of the image when log.cjs is next to it.
let say = (msg) => console.log(`[web] ${msg}`);
try {
  const lines = require('../../supervisor/log.cjs');
  say = (msg) => lines.say('Web', /^Warning: /.test(msg) ? 'warn' : 'info', String(msg).replace(/^Warning: /, ''));
} catch { /* development copy without log.cjs */ }

/** Fingerprint of the files of the page (web/public): a page loaded before an update sees it change and reloads itself. */
function pageBuild(dir) {
  const hash = crypto.createHash('sha256');
  const walk = (d) => {
    let names = [];
    try { names = fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)); } catch { return; }
    for (const e of names) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else { hash.update(path.relative(dir, f)); try { hash.update(fs.readFileSync(f)); } catch { /* unreadable */ } }
    }
  };
  walk(dir);
  return hash.digest('hex').slice(0, 16);
}

/** Newest AutoSave0.sav of the server (any session folder). Returns a path or null. */
function findSaveFile(serverFiles) {
  const base = path.join(serverFiles, 'StarRupture', 'Saved', 'SaveGames');
  let best = null;
  let entries = [];
  try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch { return null; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const f = path.join(base, e.name, 'AutoSave0.sav');
    try {
      const m = fs.statSync(f).mtimeMs;
      if (!best || m > best.m) best = { f, m };
    } catch { /* no save in this folder */ }
  }
  return best && best.f;
}

/** Optional modules of lot A: absent or unusable means "unavailable", never a crash. */
function optionalModule(name) {
  try { return require(name); } catch (e) { if (e && e.code === 'MODULE_NOT_FOUND') return null; throw e; }
}

function buildSave(serverFiles, env, mod) {
  if (!mod) return { load: async () => null, knownIds: async () => [], fogTiles: () => { throw new Error('save reader not installed'); } };
  // Each world folder with its save, newest save file first. Read even when the game is stopped.
  const worldSaves = () => {
    const base = path.join(serverFiles, 'StarRupture', 'Saved', 'SaveGames');
    let dirs = [];
    try { dirs = fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch { return []; }
    const out = [];
    for (const d of dirs) {
      let best = null;
      try {
        for (const f of fs.readdirSync(path.join(base, d.name))) {
          if (!f.endsWith('.sav')) continue;
          const full = path.join(base, d.name, f), m = fs.statSync(full).mtimeMs;
          if (!best || m > best.m) best = { file: full, m };
        }
      } catch { /* unreadable folder */ }
      if (best) out.push(best);
    }
    return out;
  };
  const idsByFile = new Map();
  return {
    // Players of every world may sign in, so that switching worlds locks nobody out.
    async knownIds() {
      const ids = new Set();
      for (const { file, m } of worldSaves()) {
        let entry = idsByFile.get(file);
        if (!entry || entry.m !== m) {
          try { const sv = await mod.readSave(file); entry = { m, ids: (sv.players || []).map((p) => p.id).filter((id) => typeof id === 'string') }; idsByFile.set(file, entry); } catch { /* keep the former answer */ }
        }
        for (const id of (entry && entry.ids) || []) ids.add(id);
      }
      return [...ids];
    },
    // The save of the active world as the bytes of its JSON, or null: for the changes that are worked out on its text.
    async bytes() {
      let file = env.SR_SAVE_FILE;
      if (!file && typeof mod.savePath === 'function') { try { file = mod.savePath(serverFiles); } catch { file = null; } }
      return file && fs.existsSync(file) && typeof mod.readBytes === 'function' ? mod.readBytes(file) : null;
    },
    async load() {
      let file = env.SR_SAVE_FILE;
      if (!file && typeof mod.savePath === 'function') { try { file = mod.savePath(serverFiles); } catch { file = null; } }
      // The world named by DSSettings.txt has no save yet (a new world, before its first save): no save at all, never the save
      // of another world (its wave timer, progress and players would be shown for this one; seen on 15 December 2026).
      if (file) return fs.existsSync(file) ? mod.readSave(file) : null;
      // No DSSettings.txt to name the world: the newest save, as before.
      file = findSaveFile(serverFiles);
      return file ? mod.readSave(file) : null;
    },
    fogTiles: (player) => (mod.fogTiles || mod.fogGrid)(player),
  };
}

/**
 * mod: live.cjs (or a double). options: serverFiles (data folder, for Web/cache/pois.json), supervisor (state of the
 * game for the background reader: it never asks the game whether it is online).
 * The places come from a background cache: pointsOfInterest() answers at once with {available, loading, pois}.
 */
function buildLive(mod, options = {}) {
  if (!mod) return { pointsOfInterest: async () => null, players: async () => null, wave: async () => null, time: async () => null, attack: async () => null, onPoisChange: () => () => {}, start() {}, stop() {} };
  const { serverFiles, supervisor, port, pace } = options;
  const gate = supervisor ? async () => {
    const st = await supervisor.request('status');
    return { online: Boolean(st && st.ok && st.game === 'online'), players: Number(st && st.players) || 0, since: (st && st.since) || '',
      build: (st && st.build) || '', world: st?.world || '', mode: st?.mode || null };
  } : undefined;
  const src = typeof mod.createLive === 'function'
    ? mod.createLive({ ...(port ? { port } : {}), ...(pace ? { pace } : {}), ...(serverFiles ? { cacheFile: path.join(serverFiles, 'Web', 'cache', 'pois.json'), recipesFile: path.join(serverFiles, 'Web', 'cache', 'recipes.json'), waveLogFile: path.join(serverFiles, 'Web', 'cache', 'wave-log.jsonl'), gameLogFile: path.join(serverFiles, 'StarRupture', 'Saved', 'Logs', 'StarRupture.log') } : {}), ...(gate ? { gate } : {}) })
    : mod;
  // The reader answers {available, ...}; the API wants the data or null (unavailable).
  const pick = (key) => async () => {
    const r = await src[key]();
    if (!r || r.available === false) return null;
    return r[key] ?? null;
  };
  return {
    pointsOfInterest: async () => {
      const r = await src.pointsOfInterest();
      return r ? { available: r.available !== false, loading: Boolean(r.loading), pois: Array.isArray(r.pois) ? r.pois : [] } : null;
    },
    players: pick('players'), wave: pick('wave'),
    waveAgain: typeof src.waveAgain === 'function' ? (how) => src.waveAgain(how) : null,
    // Infection of the loaded base cores, as the reader gives it ({available, cores, ageSec}): the API reads it as is (14 December 2026,
    // it was missing here, so the live attack never reached the page on the real server).
    cores: async () => (typeof src.cores === 'function' ? src.cores() : null),
    attack: async () => (typeof src.attack === 'function' ? src.attack() : null),
    progress: (world, since) => (typeof src.progress === 'function' ? src.progress(world, since) : null),
    profile: (player, world, since, light) => src.profile?.(player, world, since, light) ?? null,
    gauge: typeof src.gauge === 'function' ? (player, key) => src.gauge(player, key) : null,
    gaugeTold: (id, key, value) => src.gaugeTold?.(id, key, value),
    effects: (player, world, since) => src.effects?.(player, world, since) ?? null,
    maxima: (player, world, since) => src.maxima?.(player, world, since) ?? {},
    maximum: async (player, key) => (typeof src.maximum === 'function' ? src.maximum(player, key) : null),
    maximaAgain: (id, keys, value) => src.maximaAgain?.(id, keys, value),
    effectsTold: (id, effect, handle) => src.effectsTold?.(id, effect, handle),
    bag: (...asked) => src.bag?.(...asked) ?? null,
    bagTold: (id, items) => src.bagTold?.(id, items),
    recipes: () => src.recipes?.() ?? null,
    map: (world, since) => src.map?.(world, since) ?? null,
    reactor: (world, since) => src.reactor?.(world, since) ?? null,
    geoscanners: (world, since) => src.geoscanners?.(world, since) ?? null,
    found: (world, since) => src.found?.(world, since) ?? null,
    dataPoints: typeof src.dataPoints === 'function' ? () => src.dataPoints() : null,
    monsters: (world, since) => src.monsters?.(world, since) ?? null,
    time: async () => { const r = typeof src.time === 'function' ? await src.time() : null; return r && r.available !== false ? r : null; },
    serial: typeof src.serial === 'function' ? (o, f, p) => src.serial(o, f, p) : null,
    onPoisChange: (fn) => (typeof src.onPoisChange === 'function' ? src.onPoisChange(fn) : () => {}),
    start: () => { if (typeof src.start === 'function') src.start(); },
    stop: () => { if (typeof src.stop === 'function') src.stop(); },
  };
}

/**
 * Assemble and start. options (all optional, mainly for tests): env, serverFiles, webRoot, save, live, supervisor, fetch, log.
 * Resolves with {server, port, host, api, stop()}.
 */
async function start(options = {}) {
  const env = options.env || process.env;
  const log = options.log || say;
  const serverFiles = options.serverFiles || env.SR_SERVER_FILES || '/home/steam/server-files';
  const webRoot = options.webRoot || path.resolve(__dirname, '..');
  const port = options.port !== undefined ? options.port : Number(env.WEB_PORT || 8780);
  const host = options.host || env.WEB_HOST || '0.0.0.0';
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('WEB_PORT must be a port number');

  const settings = createStore(serverFiles, env);
  if (settings.created) log('Settings file created from the environment of the container, it is now the only reference');
  for (const w of settings.warnings) log(`Warning: ${w}`);

  let adminSteamId = String(env.ADMIN_STEAM_ID || '').trim();
  if (!/^7656119\d{10}$/.test(adminSteamId)) {
    if (adminSteamId) log('Warning: ADMIN_STEAM_ID is not a valid SteamID64, it is ignored');
    else log('Warning: ADMIN_STEAM_ID is not set, only administrators listed in the settings can manage the server');
    adminSteamId = '';
  }

  const save = options.save || buildSave(serverFiles, env, optionalModule('./save.cjs'));
  const client = options.supervisor || createSupervisorClient({ socketPath: env.SR_SUPERVISOR_SOCKET || '/tmp/sr-supervisor.sock' });
  // The control service of the game follows the port of the game that runs, which every answer of the supervisor gives.
  let controlPort = Number(env.SR_CONTROL_PORT || 7777);
  const supervisor = Object.assign(Object.create(client), { request: async (cmd, ...rest) => {
    const r = await client.request(cmd, ...rest);
    if (cmd === 'status' && r && Number.isInteger(r.port)) controlPort = r.port;
    return r;
  } });
  const live = options.live || buildLive(optionalModule('./live.cjs'), { serverFiles, supervisor, port: () => controlPort, pace: () => refreshPace(settings.get()) });
  // Administrator actions on the enemies: functions of the game, through the queue of the live reader.
  const enemiesModule = optionalModule('./enemies.cjs');
  const worldGate = async () => { const st = await supervisor.request('status'); return { online: Boolean(st && st.ok && st.game === 'online' && !st.mode), since: (st && st.since) || '' }; };
  const enemies = options.enemies !== undefined ? options.enemies
    : (enemiesModule && live && typeof live.serial === 'function' ? enemiesModule.createEnemies({ call: live.serial, log, gate: worldGate }) : null);
  // Teleportation of a player onto the map: the teleporter device of the game, the height from the ground grid.
  const teleportModule = optionalModule('./teleport.cjs'), terrainModule = optionalModule('./terrain.cjs');
  const teleport = options.teleport !== undefined ? options.teleport
    : (teleportModule && terrainModule && live && typeof live.serial === 'function' ? teleportModule.createTeleport({
      // By the server module when it is there, without the fade of the teleporter of the game.
      quick: async ({ pawn, x, y, z }) => Boolean((await supervisor.request('move', { pawn: pawn.split('.').pop(), x: Math.round(x), y: Math.round(y), z: Math.round(z) }))?.ok),
      call: live.serial, log, gate: worldGate, terrain: terrainModule.loadTerrain(path.join(webRoot, 'assets', 'terrain')),
      standing: teleportModule.loadStanding(path.join(webRoot, 'assets', 'data', 'reactor-standing.json')),
    }) : null);
  // Items added to or taken from a connected player: functions of the game, through the same queue.
  const inventoryLiveModule = optionalModule('./inventory-live.cjs');
  const inventoryLive = options.inventoryLive !== undefined ? options.inventoryLive
    : (inventoryLiveModule && live && typeof live.serial === 'function' ? inventoryLiveModule.createInventoryLive({ call: live.serial, log, gate: worldGate }) : null);
  // Gauges of a connected player: functions and effects of the game, through the same queue.
  const vitalsLiveModule = optionalModule('./vitals-live.cjs');
  const vitalsLive = options.vitalsLive !== undefined ? options.vitalsLive
    : (vitalsLiveModule && live && typeof live.serial === 'function' && typeof live.gauge === 'function' ? vitalsLiveModule.createVitalsLive({ call: live.serial, read: live.gauge, log, gate: worldGate }) : null);
  // Machines of the players turned off or on: functions of the game, through the same queue.
  const machinesModule = optionalModule('./machines-live.cjs');
  const machines = options.machines !== undefined ? options.machines
    : (machinesModule && live && typeof live.serial === 'function' ? machinesModule.createMachines({ call: live.serial, log, gate: worldGate }) : null);
  // Data points of the world: one property of the game, through the same queue.
  const pointsLiveModule = optionalModule('./points-live.cjs');
  const pointsLive = options.pointsLive !== undefined ? options.pointsLive
    : (pointsLiveModule && live && typeof live.serial === 'function' && typeof live.dataPoints === 'function' ? pointsLiveModule.createPointsLive({ call: live.serial, read: live.dataPoints, log, gate: worldGate }) : null);
  // Effects of a connected player, and the maximum of their health and shield: the same way.
  const effectsLiveModule = optionalModule('./effects-live.cjs');
  const effectsLive = options.effectsLive !== undefined ? options.effectsLive
    : (effectsLiveModule && live && typeof live.serial === 'function' ? effectsLiveModule.createEffectsLive({ call: live.serial, readMax: live.maximum, log, gate: worldGate }) : null);
  // The wave paused, resumed, started, moved on: four functions of the game, each sent only after fresh readings.
  const waveLiveModule = optionalModule('./wave-live.cjs');
  const waveLive = options.waveLive !== undefined ? options.waveLive
    : (waveLiveModule && live && typeof live.serial === 'function' && typeof live.waveAgain === 'function' ? waveLiveModule.createWaveLive({ call: live.serial, again: live.waveAgain, log, gate: worldGate, frozen: async () => (await live.time())?.paused }) : null);
  // Official server management of the game (settings mode), on the control service inside the container.
  const managementModule = optionalModule('./management.cjs');
  const management = options.management !== undefined ? options.management
    : (managementModule ? managementModule.createManagement({ port: () => controlPort, dir: serverFiles }) : null);
  // The world of DSSettings.txt, the one the game loads and the settings mode is about.
  const activeWorld = options.activeWorld || (() => {
    const d = JSON.parse(fs.readFileSync(path.join(serverFiles, 'DSSettings.txt'), 'utf8'));
    return { session: String(d.SessionName || ''), saveName: String(d.SaveGameName || '') };
  });

  // Players of the save may sign in. Refreshed at most once a minute; the last good answer is kept on failure.
  let known = { at: 0, ids: [] };
  let refreshing = null;
  const knownPlayerIds = async () => {
    if (Date.now() - known.at > 60000 && !refreshing) {
      refreshing = (async () => {
        try {
          if (typeof save.knownIds === 'function') { known = { at: Date.now(), ids: await save.knownIds() }; return; }
          const sv = await save.load();
          if (sv && Array.isArray(sv.players)) known = { at: Date.now(), ids: sv.players.map((p) => p.id).filter((id) => typeof id === 'string') };
          else known = { at: Date.now(), ids: known.ids };
        } catch { known = { at: Date.now(), ids: known.ids }; }
      })().finally(() => { refreshing = null; });
    }
    if (refreshing && !known.at) await refreshing;
    return known.ids;
  };

  const sessions = createSessions({ dir: serverFiles });
  const proxy = createProxyInfo(() => settings.get().web.trustedProxies);
  const publicDir = path.join(webRoot, 'public');
  const revision = pageBuild(publicDir);
  const api = createApi({
    settings, sessions, steam: createSteam({ fetch: options.fetch || globalThis.fetch }), supervisor, save, live,
    knownPlayerIds, adminSteamId, playersFile: path.join(serverFiles, 'Web', 'players.json'), proxy, limiter: createLimiter({ max: 20, windowMs: 10 * 60 * 1000 }), log,
    webAddress: env.WEB_ADDRESS || '', management, activeWorld, serverFiles, build: revision, enemies, teleport, inventoryLive, vitalsLive, pointsLive, machines, effectsLive, waveLive,
    historyFile: path.join(serverFiles, 'Web', 'history.json'), journeyFile: path.join(serverFiles, 'Web', 'journey.json'), joinPasswordFile: path.join(serverFiles, 'Web', 'join-password'),
  });
  const handler = createHandler({
    publicDir, assetsDir: path.join(webRoot, 'assets'), api, pageBuild: () => revision, log,
  });
  // HTTP and HTTPS on the same port; plain HTTP from outside the local network goes to HTTPS.
  const creds = options.tls === false ? null : tls.loadOrCreate(path.join(serverFiles, 'Web', 'tls'), log);
  const guarded = (req, res) => { if (!tls.requireHttps(req, res, proxy, Boolean(creds))) handler(req, res); };
  const web = http.createServer(guarded);
  const secure = creds ? https.createServer({ key: creds.key, cert: creds.cert }, guarded) : null;
  for (const s of [web, secure]) if (s) { s.requestTimeout = 30000; s.headersTimeout = 15000; }
  const server = tls.dualServer(web, secure);

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => { server.off('error', reject); resolve(); });
  });
  const bound = server.address();
  log(`Web interface ready on http://${host}:${bound.port}${secure ? ` and https://${host}:${bound.port}` : ''} (the game can be stopped, this page stays online). From outside the local network, use HTTPS.`);

  // Background reading of the places (one call at a time, only while the game is online).
  if (live && typeof live.start === 'function') live.start();

  let stopped = false;
  async function stop() {
    if (stopped) return;
    stopped = true;
    if (live && typeof live.stop === 'function') live.stop();
    if (enemies && typeof enemies.close === 'function') enemies.close();
    api.close();
    sessions.flush();
    await new Promise((resolve) => { server.close(() => resolve()); web.closeAllConnections(); if (secure) secure.closeAllConnections(); });
    log('Web interface stopped');
  }
  return { server, port: bound.port, host, api, settings, stop };
}

if (require.main === module) {
  start().then((app) => {
    const bye = (signal) => {
      say(`${signal} received, shutting down`);
      const force = setTimeout(() => process.exit(0), 5000);
      force.unref();
      app.stop().then(() => process.exit(0), () => process.exit(1));
    };
    process.on('SIGTERM', () => bye('SIGTERM'));
    process.on('SIGINT', () => bye('SIGINT'));
  }).catch((e) => {
    console.error(`[web] Cannot start the web interface: ${e && e.message ? e.message : 'unknown error'}`);
    process.exit(1);
  });
}

module.exports = { start, findSaveFile, buildLive, buildSave, pageBuild };
