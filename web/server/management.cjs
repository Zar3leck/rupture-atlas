'use strict';
// Official server management of the game (the "Manage server" screen of the client), called from inside the
// container on the game control service (127.0.0.1 only). It exists only while the game waits on its start map
// (DedicatedServerStart, settings mode of the supervisor). Checked on build 27247824 on 14 December 2026
// (two separate checks):
//   CheckPassword(InPassword) takes the encrypted text of Password.json as it is and answers PASSWORDMATCHING:<token>;
//   GetSessionCustomGameSettings(InSessionName, InSaveGameName, InToken) answers a JSON text;
//   LoadCustomSessionSave(InSessionName, InSaveGameName, InOverrides, InToken) answers SESSIONSTARTING, then the
//   game loads the world with its new settings (a few seconds).
// Never logged, never sent to the page: the content of Password.json and the token.
// One call at a time (the game crashed on /remote/batch), only the functions listed below.

const fs = require('node:fs');
const path = require('node:path');

const MANAGER = '/Game/Chimera/Maps/DedicatedServerStart.DedicatedServerStart:PersistentLevel.BP_DedicatedServerSettingsActor_C_1.DedicatedServerSettingsComp';
const START = '/Game/Chimera/Maps/DedicatedServerStart.DedicatedServerStart';
const WORLD = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain';
const STATICS = '/Script/Engine.Default__GameplayStatics';
const ALLOWED = new Map([
  [MANAGER, new Set(['CheckPassword', 'GetSessionCustomGameSettings', 'LoadCustomSessionSave', 'StartCustomSession'])],
  [STATICS, new Set(['GetCurrentLevelName', 'GetGameState'])],
]);
// The game state object of the loaded world: its number changes at each start.
const GAME_STATE = /^\/Game\/Chimera\/Maps\/ChimeraMain\/ChimeraMain\.ChimeraMain:PersistentLevel\.[A-Za-z_]*GameState[A-Za-z_]*_\d+$/;
const allowed = (objectPath, fn) => (ALLOWED.has(objectPath) ? ALLOWED.get(objectPath).has(fn) : GAME_STATE.test(objectPath) && fn === 'GetCustomGameSettings');

class ManagementError extends Error { constructor(code, detail) { super(code); this.code = code; this.detail = detail || ''; } }

/**
 * options: port (game control service), dir (server data folder, for Password.json), fetchImpl, timeout.
 */
function createManagement({ port = 7777, dir = '.', fetchImpl, timeout = 15000 } = {}) {
  const doFetch = fetchImpl || fetch;
  let queue = Promise.resolve();
  // Calls are chained: never two at once from this module.
  const serial = (fn) => { const run = queue.then(fn, fn); queue = run.catch(() => {}); return run; };

  async function call(objectPath, functionName, parameters = {}) {
    if (!allowed(objectPath, functionName)) throw new ManagementError('not_allowed', functionName);
    return serial(async () => {
      let answer;
      try {
        answer = await doFetch(`http://127.0.0.1:${typeof port === 'function' ? port() : port}/remote/object/call`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ objectPath, functionName, parameters }), signal: AbortSignal.timeout(timeout),
        });
      } catch { throw new ManagementError('unavailable'); }
      const text = await answer.text();
      if (!answer.ok) throw new ManagementError('refused', String(answer.status));
      try { return text ? JSON.parse(text).ReturnValue : undefined; } catch { throw new ManagementError('unreadable'); }
    });
  }

  function encryptedAdminPassword() {
    let value;
    try { value = JSON.parse(fs.readFileSync(path.join(dir, 'Password.json'), 'utf8')).password; } catch { value = null; }
    if (typeof value !== 'string' || !/^[A-Za-z0-9+/]{683}=$/.test(value)) throw new ManagementError('no_admin_password');
    return value;
  }
  async function token() {
    const r = await call(MANAGER, 'CheckPassword', { InPassword: encryptedAdminPassword() });
    const m = /^PASSWORDMATCHING:(\S+)$/.exec(typeof r === 'string' ? r : '');
    if (!m) throw new ManagementError('password_refused', typeof r === 'string' ? r.split(':')[0].slice(0, 40) : '');
    return m[1];
  }

  return {
    authenticate: token,
    /** Creates a new world from the start map. The caller authenticates before sending this one-shot request. */
    startCustom(session, overrides, auth) {
      return call(MANAGER, 'StartCustomSession', { NewSessionName: session, InOverrides: overrides, InToken: auth });
    },
    /** 'world' (the planet is loaded), 'start' (start map, no world), or null (game not answering). Never throws. */
    async level() {
      for (const [ctx, name, value] of [[WORLD, 'ChimeraMain', 'world'], [START, 'DedicatedServerStart', 'start']]) {
        try { if (await call(STATICS, 'GetCurrentLevelName', { WorldContextObject: ctx, bRemovePrefixString: true }) === name) return value; } catch { /* next */ }
      }
      return null;
    },
    /** Settings of the loaded world, live, or null. Never throws. */
    async liveSettings() {
      try {
        const gs = await call(STATICS, 'GetGameState', { WorldContextObject: WORLD });
        if (typeof gs !== 'string' || !gs || gs === 'None') return null;
        const raw = await call(gs, 'GetCustomGameSettings');
        // Live, the game names the fields as in C++ (SurvivalStatsDepletionRate); the save and the management use
        // camelCase (survivalStatsDepletionRate). Booleans (bGodMode...) are the same in both. Measured 14 December 2026.
        const r = raw && typeof raw === 'object' ? Object.fromEntries(Object.entries(raw).map(([k, v]) => [/^b[A-Z]/.test(k) ? k : k.charAt(0).toLowerCase() + k.slice(1), v])) : raw;
        return r && typeof r === 'object' ? r : null;
      } catch { return null; }
    },
    /** {settings, customGame, incompatible} of a world, read by the official management. Throws ManagementError. */
    async read(session, saveName) {
      const t = await token();
      const r = await call(MANAGER, 'GetSessionCustomGameSettings', { InSessionName: session, InSaveGameName: saveName, InToken: t });
      let o;
      try { o = JSON.parse(r); } catch { throw new ManagementError('unreadable'); }
      if (!o || typeof o.settings !== 'object') throw new ManagementError('unreadable');
      return { settings: o.settings, customGame: o.bCustomGame === true, incompatible: o.bIsIncompatible === true, hasMetadata: o.bHasMetadata === true };
    },
    /** Loads the world with new settings (JSON text from gamesettings.toOverrides). Resolves the answer of the game. */
    async apply(session, saveName, overrides, auth) {
      const t = auth || await token();
      const r = await call(MANAGER, 'LoadCustomSessionSave', { InSessionName: session, InSaveGameName: saveName, InOverrides: overrides, InToken: t });
      return typeof r === 'string' ? r : '';
    },
  };
}

module.exports = { createManagement, ManagementError, MANAGER };
