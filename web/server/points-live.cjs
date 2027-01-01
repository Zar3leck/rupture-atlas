'use strict';
// Data points of the world changed while the game runs, without a restart.
// Checked on the running game, build 27247824: SetIntPropertyByName of the engine on the one actor CrCorporationsOwner, property
// DataPoints; 3 873 113 became 3 874 113, and the players saw it. The level and the reputation of a corporation have no such way (no
// function of the game, the console command that sets a value is refused): they go through the save.
// Only the calls of ALLOWED are sent, one at a time through the queue of the live reader.
const { MAX_POINTS } = require('../public/js/save/edits.js').kinds.progress;

const WORLD = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain';
const STATICS = '/Script/Engine.Default__GameplayStatics', KISMET = '/Script/Engine.Default__KismetSystemLibrary';
const OWNER_CLASS = '/Script/Chimera.CrCorporationsOwner';
const OWNER = /^\/Game\/Chimera\/Maps\/ChimeraMain\/ChimeraMain\.ChimeraMain:PersistentLevel\.CrCorporationsOwner_\d+$/;
/** The same limits as the change through the save (web/public/js/save/edits.js). */
const isPoints = (v) => Number.isInteger(v) && v >= 0 && v <= MAX_POINTS;
const ALLOWED = (objectPath, fn, p = {}) => (objectPath === STATICS && fn === 'GetAllActorsOfClass' && p.WorldContextObject === WORLD && p.ActorClass === OWNER_CLASS)
  || (objectPath === KISMET && fn === 'SetIntPropertyByName' && typeof p.Object === 'string' && OWNER.test(p.Object) && p.PropertyName === 'DataPoints' && isPoints(p.Value));

class PointsLiveError extends Error { constructor(code) { super(code); this.code = code; } }

/**
 * options: call (queued call of the live reader), read (async (): the data points now as the live reader reads them, or null),
 * gate (async {online}), log, sleep.
 */
function createPointsLive({ call, read, gate = null, log = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (typeof call !== 'function' || typeof read !== 'function') throw new TypeError('call and read are required');
  let busy = false;
  const send = async (objectPath, fn, parameters) => {
    if (!ALLOWED(objectPath, fn, parameters)) throw new PointsLiveError('not_allowed');
    try { return await call(objectPath, fn, parameters); } catch { throw new PointsLiveError('game_error'); }
  };
  const value = async () => { try { const v = await read(); return Number.isFinite(v) ? v : null; } catch { return null; } };

  return {
    /** Returns {asked, before, after}: before and after null when the game did not give them. Throws PointsLiveError. */
    async apply({ dataPoints } = {}) {
      if (!isPoints(dataPoints)) throw new PointsLiveError('not_allowed');
      if (busy) throw new PointsLiveError('busy');
      busy = true;
      try {
        let g = null;
        try { g = gate ? await gate() : { online: true }; } catch { g = null; }
        if (!g || !g.online) throw new PointsLiveError('game_offline');
        const actors = (await send(STATICS, 'GetAllActorsOfClass', { WorldContextObject: WORLD, ActorClass: OWNER_CLASS }))?.OutActors;
        // One actor holds them: with none or several, nothing is written on a guess.
        if (!Array.isArray(actors) || actors.length !== 1 || typeof actors[0] !== 'string' || !OWNER.test(actors[0])) throw new PointsLiveError('game_error');
        const before = await value();
        await send(KISMET, 'SetIntPropertyByName', { Object: actors[0], PropertyName: 'DataPoints', Value: dataPoints });
        let after = null;
        for (let i = 0; i < 3; i++) {
          if (i) await sleep(400);
          after = await value();
          if (after === null || after === dataPoints) break;
        }
        const said = (v) => (v === null ? 'not read' : String(v));
        log(`Data points of the world changed in the running game, without a restart: ${said(before)} -> ${said(after)}${after === dataPoints ? '' : ` (asked: ${dataPoints})`}`);
        return { asked: dataPoints, before, after };
      } finally { busy = false; }
    },
  };
}

module.exports = { createPointsLive, PointsLiveError, ALLOWED, isPoints };
