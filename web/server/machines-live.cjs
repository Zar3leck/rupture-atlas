'use strict';
// A machine of the players turned off or on while the game runs, without a restart.
// Checked on the running game, build 27247824, server and player side: DisableBuilding and EnableBuilding of the building (the same
// order as the button of the game), on a crafter, a furnace and a drill. The game only has a building in hand near a player: farther,
// there is nothing to call. The building is found by its exact place, which is the one of the save.
// The game itself has no such button for its generators, its base cores and the furniture of the habitats: none is offered here either.
// Only the calls of ALLOWED are sent, one at a time through the queue of the live reader.

const WORLD = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain';
const KISMET = '/Script/Engine.Default__KismetSystemLibrary', BUILDING = '/Script/Chimera.CrBuildingActorBase';
const ACTOR = /^\/Game\/Chimera\/Maps\/ChimeraMain\/ChimeraMain\.ChimeraMain:PersistentLevel\.BP_([A-Za-z0-9_]+)_C_\d+$/;
const KIND = /^(?:Smelter|Furnace|(?:Military)?(?:Crafter|Assembler)|Factory|Forge|Hammer|Refinery|Pressurizer|Synthetizer|ChemicalProcessor|(?:Mechanical|Sonic|Laser)Drill|(?:Acid|Gas|Liquid)Extractor|Turret|Exporter)(?:Tier\d)?(?:_?[Vv]ariants?)?$/;
const REACH_CM = 30, SAME_CM = 5;
/** True for a building of the save (DA_Crafter) that can be turned off. */
const switchable = (name) => typeof name === 'string' && name.startsWith('DA_') && KIND.test(name.slice(3));
const isMachine = (path) => { const m = typeof path === 'string' && ACTOR.exec(path); return Boolean(m && KIND.test(m[1])); };
const isPlace = (p) => Boolean(p) && ['x', 'y', 'z'].every((k) => typeof p[k] === 'number' && Number.isFinite(p[k]) && Math.abs(p[k]) < 1e6);
const ALLOWED = (objectPath, fn, p = {}) => (objectPath === KISMET && fn === 'SphereOverlapActors' && p.WorldContextObject === WORLD && p.ActorClassFilter === BUILDING && p.SphereRadius === REACH_CM)
  || (isMachine(objectPath) && ['K2_GetActorLocation', 'IsBuildingDisabled', 'DisableBuilding', 'EnableBuilding'].includes(fn));

class MachineError extends Error { constructor(code) { super(code); this.code = code; } }

/** options: call (queued call of the live reader), gate (async {online}), log, sleep. */
function createMachines({ call, gate = null, log = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (typeof call !== 'function') throw new TypeError('call is required');
  let busy = false;
  const send = async (objectPath, fn, parameters = {}) => {
    if (!ALLOWED(objectPath, fn, parameters)) throw new MachineError('not_allowed');
    try { return await call(objectPath, fn, parameters); } catch { throw new MachineError('game_error'); }
  };
  async function find(place) {
    if (!isPlace(place)) throw new MachineError('not_allowed');
    let g = null;
    try { g = gate ? await gate() : { online: true }; } catch { g = null; }
    if (!g || !g.online) throw new MachineError('game_offline');
    const at = { X: place.x, Y: place.y, Z: place.z };
    const r = await send(KISMET, 'SphereOverlapActors', { WorldContextObject: WORLD, SpherePos: at, SphereRadius: REACH_CM, ObjectTypes: [], ActorClassFilter: BUILDING, ActorsToIgnore: [] });
    for (const path of (Array.isArray(r && r.OutActors) ? r.OutActors : []).filter(isMachine).slice(0, 4)) {
      const l = (await send(path, 'K2_GetActorLocation'))?.ReturnValue;
      if (l && Math.hypot(l.X - at.X, l.Y - at.Y, l.Z - at.Z) <= SAME_CM) return path;
    }
    return null;
  }
  const isOff = async (path) => { const v = (await send(path, 'IsBuildingDisabled'))?.ReturnValue; if (typeof v !== 'boolean') throw new MachineError('game_error'); return v; };

  return {
    /** {near: false} when no player is close enough for the game to have it in hand, else {near: true, on}. Throws MachineError. */
    async state(place) {
      const path = await find(place);
      return path ? { near: true, on: !(await isOff(path)) } : { near: false };
    },
    /** Turns it on or off, then says what the game answers. Throws MachineError. */
    async turn(place, on) {
      if (typeof on !== 'boolean') throw new MachineError('not_allowed');
      if (busy) throw new MachineError('busy');
      busy = true;
      try {
        const path = await find(place);
        if (!path) throw new MachineError('machine_far');
        if (await isOff(path) === on) await send(path, on ? 'EnableBuilding' : 'DisableBuilding');
        for (let i = 0; i < 4; i++) {
          if (i) await sleep(400);
          if (await isOff(path) !== on) {
            log(`A machine was turned ${on ? 'on' : 'off'} from the web interface (${ACTOR.exec(path)[1]}).`);
            return { near: true, on };
          }
        }
        throw new MachineError('game_error');
      } finally { busy = false; }
    },
  };
}

module.exports = { createMachines, MachineError, ALLOWED, switchable };
