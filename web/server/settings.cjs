'use strict';
// Web interface settings: Web/settings.json in the server volume.
// Created once from the environment variables of the container, then the last change wins,
// made in the interface or in those variables (followDocker).
// Passwords are never stored here.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { newWorldValues, SCHEMA } = require('./gamesettings.cjs');
const moduleSettings = require('./module-settings.cjs');
const restartPlan = require('./restart-plan.cjs');

const STEAM_ID = /^7656119\d{10}$/;
const WORLD_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;
const RELEASE = /^[A-Za-z0-9._-]{0,64}$/;
const IPV4 = /^(\d{1,3})(\.\d{1,3}){3}(\/\d{1,2})?$/;

function defaults() {
  return {
    version: 1,
    admins: [],
    worldDrafts: [],
    worldEdits: [],
    // Variables of the container as they were last seen, so that a change made in Docker is noticed (followDocker).
    docker: {},
    server: {
      joinPassword: 'required', autosave: '15', saveOnStop: true, saveOnEmpty: true,
      snapshots: 5, dailyArchives: 7, gameLog: 'full', publicAddress: 'show',
      logStyle: 'unicode', timeZone: '', steamMode: 'none', release: '',
      // UDP port the game listens on, and tells Epic: Docker must publish the same number on both sides.
      gamePort: 7777,
      eosDelay: 0, ensurePercent: 0, controlConsole: true, webWatchdog: true, world: '', worldMissing: 'stop', saveName: '',
    },
    // Teleportation of a player by an administrator, and beyond the edge of the radiation: set by the main administrator only.
    web: { wholeMapForPlayers: true, otherPlayers: 'details', fogDefault: 'light', iconsDefault: 'ui', extraPlayers: [], trustedProxies: [], publicHosts: '', teleport: true, teleportOutside: false, teleportPlayers: 'off',
      // Pace of the live reads of the game.
      refresh: 'normal' },
    // The server module (module-settings.cjs): its own checks, its own route.
    module: moduleSettings.defaults(),
    // Automatic restarts of the game server (restart-plan.cjs): off by default.
    restarts: restartPlan.defaults(),
  };
}

const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const oneOf = (...list) => (v) => (list.includes(v) ? v : undefined);
const bool = (v) => (typeof v === 'boolean' ? v : undefined);
const intIn = (min, max) => (v) => (isInt(v, min, max) ? v : undefined);
const text = (re) => (v) => (typeof v === 'string' && re.test(v) ? v : undefined);

function timeZone(v) {
  if (typeof v !== 'string' || v.length > 64) return undefined;
  if (v === '') return v;
  if (!/^[A-Za-z0-9_+\-/]+$/.test(v)) return undefined;
  try { new Intl.DateTimeFormat('en', { timeZone: v }); return v; } catch { return undefined; }
}

function autosave(v) {
  const s = typeof v === 'number' ? String(v) : v;
  return ['15', '30', '60', 'off'].includes(s) ? s : undefined;
}

function idList(max) {
  return (v) => {
    if (!Array.isArray(v) || v.length > max) return undefined;
    if (!v.every((x) => typeof x === 'string' && STEAM_ID.test(x))) return undefined;
    return [...new Set(v)];
  };
}

function proxyList(v) {
  if (!Array.isArray(v) || v.length > 20) return undefined;
  for (const x of v) {
    if (typeof x !== 'string' || x.length > 64) return undefined;
    const ip = x.replace(/^::ffff:/i, '');
    if (!IPV4.test(ip) && !/^[0-9a-f:]+$/i.test(x)) return undefined;
    // A range wider than /8 would let almost anyone choose the address the server believes.
    if (ip.includes('/') && Number(ip.split('/')[1]) < 8) return undefined;
    if (IPV4.test(ip) && Number(ip.split('/')[1] || 32) > 32) return undefined;
    if (IPV4.test(ip) && !ip.split('/')[0].split('.').every((n) => Number(n) <= 255)) return undefined;
  }
  return [...new Set(v)];
}

const RULES = {
  server: {
    joinPassword: oneOf('required', 'none'), autosave, saveOnStop: bool, saveOnEmpty: bool,
    snapshots: intIn(1, 50), dailyArchives: intIn(0, 60), gameLog: oneOf('full', 'events'),
    publicAddress: oneOf('show', 'hide'), logStyle: oneOf('unicode', 'plain'), timeZone,
    steamMode: oneOf('none', 'check', 'update', 'validate'), release: text(RELEASE),
    // 8780 and 30020 are taken inside the container: the interface, and a local service of the game.
    gamePort: (v) => (isInt(v, 1024, 65535) && v !== 8780 && v !== 30020 ? v : undefined),
    eosDelay: intIn(0, 120), ensurePercent: intIn(0, 100), controlConsole: bool, webWatchdog: bool,
    world: (v) => (v === '' || (typeof v === 'string' && WORLD_NAME.test(v)) ? v : undefined),
    worldMissing: oneOf('stop', 'create'),
    saveName: (v) => (v === '' || (typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(v)) ? v : undefined),
  },
  web: {
    // What a player (not an administrator) sees of the others who are online: nothing, their position, or also their gauges and levels.
    otherPlayers: oneOf('none', 'position', 'details'),
    wholeMapForPlayers: bool, fogDefault: oneOf('light', 'black'), iconsDefault: oneOf('ui', 'game'),
    extraPlayers: idList(200), trustedProxies: proxyList, publicHosts: text(/^[A-Za-z0-9 ,;.:/[\]_-]{0,400}$/), teleport: bool, teleportOutside: bool,
    // Players (not administrators) may teleport themselves from the map: no, within the edge of the radiation, or anywhere.
    teleportPlayers: oneOf('off', 'limit', 'anywhere'),
    refresh: oneOf('fast', 'normal', 'light'),
  },
};

/**
 * Strict validation of a partial settings object ({server:{...}, web:{...}}).
 * Unknown sections or fields are errors. admins and version cannot be set here.
 */
function validate(partial) {
  const errors = [];
  const value = {};
  if (partial === null || typeof partial !== 'object' || Array.isArray(partial)) {
    return { ok: false, errors: [{ field: '', error: 'invalid_type' }] };
  }
  for (const [section, body] of Object.entries(partial)) {
    const rules = Object.prototype.hasOwnProperty.call(RULES, section) ? RULES[section] : null;
    if (!rules) { errors.push({ field: section, error: 'unknown_field' }); continue; }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      errors.push({ field: section, error: 'invalid_type' }); continue;
    }
    for (const [key, raw] of Object.entries(body)) {
      const rule = Object.prototype.hasOwnProperty.call(rules, key) ? rules[key] : null;
      if (!rule) { errors.push({ field: `${section}.${key}`, error: 'unknown_field' }); continue; }
      const v = rule(raw);
      if (v === undefined) { errors.push({ field: `${section}.${key}`, error: 'invalid_value' }); continue; }
      (value[section] || (value[section] = {}))[key] = v;
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

function merge(settings, partial) {
  return {
    ...settings,
    server: { ...settings.server, ...(partial.server || {}) },
    web: { ...settings.web, ...(partial.web || {}) },
  };
}

// ---- environment <-> settings -------------------------------------------------

const ENV_PARSERS = {
  JOIN_PASSWORD: (v) => ['server', 'joinPassword', { required: 'required', none: 'none' }[v.toLowerCase()]],
  SAVE_GAME_INTERVAL: (v) => ['server', 'autosave', v.toLowerCase() === 'off' ? 'off' : (/^(15|30|60)\s*min$/i.test(v) ? v.match(/\d+/)[0] : undefined)],
  SAVE_ON_STOP: (v) => ['server', 'saveOnStop', { on: true, off: false }[v.toLowerCase()]],
  SAVE_ON_EMPTY: (v) => ['server', 'saveOnEmpty', { on: true, off: false }[v.toLowerCase()]],
  BACKUP_COUNT: (v) => ['server', 'snapshots', /^\d+$/.test(v) ? Number(v) : undefined],
  BACKUP_DAYS: (v) => ['server', 'dailyArchives', /^\d+$/.test(v) ? Number(v) : undefined],
  GAME_LOG: (v) => ['server', 'gameLog', { full: 'full', events: 'events' }[v.toLowerCase()]],
  PUBLIC_ADDRESS: (v) => ['server', 'publicAddress', { show: 'show', hide: 'hide' }[v.toLowerCase()]],
  LOG_STYLE: (v) => ['server', 'logStyle', { unicode: 'unicode', plain: 'plain' }[v.toLowerCase()]],
  TZ: (v) => ['server', 'timeZone', v],
  // Former template values (manual, check, update, validate) mean the same modes.
  STEAM_MODE: (v) => ['server', 'steamMode', { 'no update': 'none', manual: 'none', 'check version': 'check', check: 'check', 'update game': 'update', update: 'update', 'verify files': 'validate', validate: 'validate' }[v.toLowerCase()]],
  SERVER_RELEASE: (v) => ['server', 'release', v],
  EOS_DELAY: (v) => ['server', 'eosDelay', /^\d+$/.test(v) ? Number(v) : undefined],
  SR_ENSURE_PERCENT: (v) => ['server', 'ensurePercent', /^\d+$/.test(v) ? Number(v) : undefined],
  SR_CONTROL_CONSOLE: (v) => ['server', 'controlConsole', { on: true, off: false }[v.toLowerCase()]],
  SR_WEB_WATCHDOG: (v) => ['server', 'webWatchdog', { on: true, off: false }[v.toLowerCase()]],
  SESSION_NAME: (v) => ['server', 'world', v],
  WORLD_MISSING: (v) => ['server', 'worldMissing', { stop: 'stop', 'create it': 'create' }[v.toLowerCase()]],
  SAVE_GAME_NAME: (v) => ['server', 'saveName', v],
};

/** Build initial settings from the container environment. Returns {settings, warnings}. */
function fromEnv(env) {
  const settings = defaults();
  const warnings = [];
  for (const [name, parse] of Object.entries(ENV_PARSERS)) {
    const raw = env[name];
    if (raw === undefined || String(raw).trim() === '') continue;
    const [section, key, value] = parse(String(raw).trim());
    const checked = value === undefined ? undefined : RULES[section][key](value);
    if (checked === undefined) warnings.push(`Environment variable ${name} has an unusable value, the default is used`);
    else settings[section][key] = checked;
  }
  return { settings, warnings };
}

/** Variables for the game cycle (existing scripts keep reading the environment). */
function toEnv(settings) {
  const s = settings.server;
  const cap = (v) => v.charAt(0).toUpperCase() + v.slice(1);
  return {
    JOIN_PASSWORD: cap(s.joinPassword),
    SAVE_GAME_INTERVAL: s.autosave === 'off' ? 'Off' : `${s.autosave} min`,
    SAVE_ON_STOP: s.saveOnStop ? 'On' : 'Off',
    SAVE_ON_EMPTY: s.saveOnEmpty ? 'On' : 'Off',
    BACKUP_COUNT: String(s.snapshots),
    BACKUP_DAYS: String(s.dailyArchives),
    GAME_LOG: cap(s.gameLog),
    PUBLIC_ADDRESS: cap(s.publicAddress),
    LOG_STYLE: cap(s.logStyle),
    TZ: s.timeZone,
    STEAM_MODE: { none: 'No update', check: 'Check version', update: 'Update game', validate: 'Verify files' }[s.steamMode],
    SERVER_RELEASE: s.release,
    GAME_PORT: String(s.gamePort),
    EOS_DELAY: String(s.eosDelay),
    SR_ENSURE_PERCENT: String(s.ensurePercent),
    SR_CONTROL_CONSOLE: s.controlConsole ? 'On' : 'Off',
    // Watch of the Web interface by the supervisor (restarted when it stops answering, the game goes on).
    SR_WEB_WATCHDOG: s.webWatchdog === false ? 'Off' : 'On',
    SESSION_NAME: s.world,
    WORLD_MISSING: s.worldMissing === 'create' ? 'Create it' : 'Stop',
    SAVE_GAME_NAME: s.saveName,
  };
}

/** Variables of the container that set something here, those that are not empty. Never a password: those are not read here. */
const variables = (env) => Object.fromEntries(Object.keys(ENV_PARSERS).filter((n) => env[n] !== undefined && String(env[n]).trim() !== '').map((n) => [n, String(env[n]).trim().slice(0, 500)]));
/**
 * The last change wins, whether it was made in Docker or in the interface: a variable that is not what it was the last time sets its
 * setting, one that did not move leaves the setting of the interface alone. seen: the variables of the last time, undefined in a file
 * written before they were kept (they are then only noted). Returns true when the file must be written again.
 */
function followDocker(settings, env, seen, warnings) {
  const now = variables(env);
  for (const [name, raw] of Object.entries(now)) {
    const [section, key, value] = ENV_PARSERS[name](raw);
    const checked = value === undefined ? undefined : RULES[section][key](value);
    if (seen && seen[name] !== raw) {
      if (checked === undefined) warnings.push(`Environment variable ${name} has an unusable value, the setting is left as it was`);
      else if (settings[section][key] !== checked) { settings[section][key] = checked; warnings.push(`${name} was changed in Docker: the interface now uses it`); }
    } else if (name !== 'TZ' && checked !== undefined && settings[section][key] !== checked) {
      warnings.push(`${name} says something else in Docker: the setting was changed later in the interface, which is used`);
    }
  }
  settings.docker = now;
  return !seen || Object.keys({ ...seen, ...now }).some((n) => seen[n] !== now[n]);
}

// ---- file -----------------------------------------------------------------------

const fileOf = (dir) => path.join(dir, 'Web', 'settings.json');

/** Atomic write: temporary file (mode 600), fsync, rename. */
function save(dir, settings) {
  const file = fileOf(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    fs.writeFileSync(fd, `${JSON.stringify(settings, null, 2)}\n`);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try { fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  try { fs.chmodSync(file, 0o600); } catch { /* not supported on every platform */ }
}

/**
 * Load Web/settings.json, creating it from env on first start, then following what changes in env. env null: only read.
 * Returns {settings, created, warnings}. Throws if the file exists but is not valid JSON
 * (it is never overwritten in that case).
 */
function load(dir, env = process.env) {
  const file = fileOf(dir);
  const warnings = [];
  if (!fs.existsSync(file)) {
    const init = fromEnv(env || {});
    if (env) init.settings.docker = variables(env);
    save(dir, init.settings);
    return { settings: init.settings, created: true, warnings: init.warnings };
  }
  let stored;
  try { stored = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error('Web/settings.json is not valid JSON, fix or remove it'); }
  const settings = defaults();
  if (stored && typeof stored === 'object') {
    if (Array.isArray(stored.admins)) {
      for (const a of stored.admins) {
        if (a && typeof a.steamId === 'string' && STEAM_ID.test(a.steamId) && !settings.admins.some((x) => x.steamId === a.steamId)) {
          settings.admins.push({ steamId: a.steamId, added: typeof a.added === 'string' ? a.added : '' });
        }
      }
    }
    if (Array.isArray(stored.worldDrafts)) {
      for (const draft of stored.worldDrafts) {
        if (typeof draft?.name !== 'string' || !WORLD_NAME.test(draft.name) || settings.worldDrafts.some((w) => w.name === draft.name)) continue;
        try { settings.worldDrafts.push({ name: draft.name, settings: newWorldValues(draft.settings).settings }); }
        catch { warnings.push('A prepared world has invalid settings and was ignored'); }
      }
    }
    if (Array.isArray(stored.worldEdits)) {
      for (const edit of stored.worldEdits) {
        if (typeof edit?.name !== 'string' || !WORLD_NAME.test(edit.name) || !/^[a-f0-9]{64}$/.test(edit.revision || '')
            || settings.worldEdits.some(w => w.name === edit.name)) continue;
        try {
          newWorldValues(edit.settings);
          const entries = Object.entries(edit.settings);
          if (entries.length && entries.every(([key]) => SCHEMA.some(f => f.key === key && f.editable))) {
            settings.worldEdits.push({ name: edit.name, revision: edit.revision, settings: edit.settings });
          }
        } catch { warnings.push('A pending world settings change was invalid and was ignored'); }
      }
    }
    for (const section of ['server', 'web']) {
      for (const [key, raw] of Object.entries((stored[section] && typeof stored[section] === 'object') ? stored[section] : {})) {
        const rule = RULES[section][key];
        const v = rule ? rule(raw) : undefined;
        if (v === undefined) warnings.push(`Setting ${section}.${key} is unknown or invalid in settings.json, the default is used`);
        else settings[section][key] = v;
      }
    }
  }
  if (stored && typeof stored === 'object' && stored.module !== undefined) settings.module = moduleSettings.load(stored.module);
  if (stored && typeof stored === 'object' && stored.restarts !== undefined) settings.restarts = restartPlan.load(stored.restarts);
  if (env) {
    const seen = stored && typeof stored === 'object' && stored.docker && typeof stored.docker === 'object' ? stored.docker : undefined;
    if (followDocker(settings, env, seen, warnings)) save(dir, settings);
  } else if (stored?.docker) settings.docker = stored.docker;
  return { settings, created: false, warnings };
}

/** In-memory holder with persistence, used by the web server. */
function createStore(dir, env = process.env) {
  const first = load(dir, env);
  let current = first.settings;
  const persist = (next) => { save(dir, next); current = next; return next; };
  return {
    warnings: first.warnings,
    created: first.created,
    get: () => current,
    /** partial already validated. Returns {settings, restartNeeded}. */
    update(partial) {
      // The watch of the interface is read live by the supervisor: the game needs no restart for it.
      const restartNeeded = Object.entries(partial.server || {}).some(([k, v]) => k !== 'webWatchdog' && current.server[k] !== v);
      persist(merge(current, partial));
      return { settings: current, restartNeeded };
    },
    /** A change of the module, checked. Returns its settings, or null when it is refused. */
    updateModule(patch) {
      const next = moduleSettings.change(current.module, patch);
      if (next) persist({ ...current, module: next });
      return next;
    },
    /** A change of the automatic restarts, checked. Returns them, or null when it is refused. */
    updateRestarts(patch) {
      const next = restartPlan.change(current.restarts, patch);
      if (next) persist({ ...current, restarts: next });
      return next;
    },
    prepareWorld(name, settings, { replace = false } = {}) {
      const exists = current.worldDrafts.some((w) => w.name === name);
      if (exists !== replace) return false;
      const other = current.worldDrafts.filter((w) => w.name !== name);
      persist({ ...current, worldDrafts: [...other, { name, settings }] });
      return true;
    },
    discardWorldDrafts(names) {
      const remaining = current.worldDrafts.filter((w) => !names.has(w.name));
      if (remaining.length !== current.worldDrafts.length) persist({ ...current, worldDrafts: remaining });
    },
    setWorldEdit(name, revision, changes) {
      const remaining = current.worldEdits.filter(edit => edit.name !== name);
      if (Object.keys(changes).length) remaining.push({ name, revision, settings: changes });
      persist({ ...current, worldEdits: remaining });
    },
    completeWorldEdit(name, saveName) {
      persist({ ...merge(current, {server:{world:name, saveName}}), worldEdits: current.worldEdits.filter(edit => edit.name !== name) });
    },
    addAdmin(steamId) {
      if (!STEAM_ID.test(steamId) || current.admins.some((a) => a.steamId === steamId)) return false;
      persist({ ...current, admins: [...current.admins, { steamId, added: new Date().toISOString() }] });
      return true;
    },
    removeAdmin(steamId) {
      if (!current.admins.some((a) => a.steamId === steamId)) return false;
      persist({ ...current, admins: current.admins.filter((a) => a.steamId !== steamId) });
      return true;
    },
  };
}

// Factor applied to the interval of every live read of the game.
const refreshPace = (s) => ({ fast: 0.5, light: 3 })[s && s.web && s.web.refresh] || 1;

module.exports = { refreshPace, defaults, validate, merge, fromEnv, toEnv, load, save, createStore, STEAM_ID, WORLD_NAME };
