'use strict';
// Teleportation of a player onto a point of the map, for the administrator.
// The only safe way found on build 27247824: the teleporter device of the Forgotten Engine (CrMegamachineTeleporterDevice).
// ActivateTeleporter({InTeleportationData: {PlayerCharacter, PlayerController, Location, Rotation}}) moves the player to any
// Location, waits for the area to load (bWaitForWorldPartitionStreaming) and never crashed (tried on a test world, 16 and 17 December).
// NEVER K2_TeleportTo nor RespawnPlayerInBase on a living player: both crashed the server (game thread stuck under Wine).
// The server does not load the ground far from the players, so the height comes from the ground grid (terrain.cjs): the highest
// ground within 2 m, plus 3 m (a player stands about 2.3 m above the ground; the player drops a little).
// Only the calls of ALLOWED are sent, one at a time through the queue of the live reader.

const WORLD = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain';
const STATICS = '/Script/Engine.Default__GameplayStatics';
const DEVICE = '/Script/Chimera.CrMegamachineTeleporterDevice';
const PAWN = /^\/Game\/Chimera\/Maps\/ChimeraMain\/ChimeraMain\.ChimeraMain:PersistentLevel\.BP_PlayerCharacter_C_\d+$/;
const CONTROLLER = /^\/Game\/Chimera\/Maps\/ChimeraMain\/ChimeraMain\.ChimeraMain:PersistentLevel\.[A-Za-z_]*PlayerController[A-Za-z_]*_\d+$/;
const DEVICE_PATH = /^\/Game\/Chimera\/Maps\/ChimeraMain\/ChimeraMain[^\s]*Teleporter[^\s]*$/;
const MARGIN_CM = 300;
// The middle of a standing player is about 1 m above his feet (98 cm in the saves of the game); a sphere of BODY_CM around it.
// The measured surface is the highest thing at a point: at the Forgotten Engine, the top of its model, 320 m above its entrance (a player
// sent beside it landed up there and fell). Beside a thing, a landing point stands at most LEDGE_CM above the bare
// ground (rocks and slabs around the other places of the map: 21 m at most); anywhere else, ROOF_CM (higher, there is the engine only).
const LEDGE_CM = 3000, ROOF_CM = 6000;
// Places where a player was seen standing in the game, for the things whose surroundings the grids do not tell. place: middle of his body.
// The entrance of the Forgotten Engine: on the rock in front of it, which the grids do not have (they give the ground under it, 46 m lower).
const KNOWN_REACH_CM = 500, FEET_CM = 98;
const KNOWN = [{ thing: [-180748, -138396], place: [-182661, -138179, 15270] }];
const NEAR_HEIGHT_CM = 150, FLOOR_TRIES = 3;
const BODY_CM = 30, STAND_CM = 110, FREE_RINGS_CM = [100, 200, 300, 400, 600, 800];
// The teleporter of the game fades out for 2 s, moves the player (about 3 s after the call, measured), then fades in for 2 s. A place
// read before MOVE_MS is the one he left; a second call before CYCLE_MS is ignored by the teleporter, still busy.
// By the server module there is no fade: the player is moved within half a second and stands about a second after the call, 800 m away as
// well. The game of the player waits behind its loading screen for a floor under the place, for ever when there is none:
// only where the server finds a floor within QUICK_FLOOR_CM, and the player must then be seen going down. Otherwise, the teleporter.
// Far away, his game first loads the place and he hangs there meanwhile: he is waited for (QUICK_LOAD_MS). Sent again by the teleporter
// after 4 s, then after 30 s, he started loading all over again (both seen on 1 January 2027, a slow computer needs more than 30 s).
const QUICK_MS = 500, QUICK_WAIT_MS = 4000, QUICK_LOAD_MS = 80000, QUICK_FLOOR_CM = 700, QUICK_DROP_CM = 10;
const MOVE_MS = 3000, CYCLE_MS = 5500, BLOCKED_UP_CM = 600;
// Inside a closed ring of points [[x, y], …] (even-odd rule).
function inside(ring, x, y) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
// Dangerous areas of the level (world-zones.json: heat, corrosion, corrosive gas, infection, deadly walls), already filtered for the
// state of the reactor by the caller. Shapes: {circle: [x, y, r]}, {box: [x, y, ex, ey, yaw]} (oriented), {ring: [[x, y], …]}.
// MARGIN_DANGER_CM around each, so a player never lands at the very edge.
const MARGIN_DANGER_CM = 500;
function inDanger(dangers, x, y) {
  for (const d of dangers || []) {
    if (d.circle) { const [cx, cy, r] = d.circle; if (Math.hypot(x - cx, y - cy) <= r + MARGIN_DANGER_CM) return d.kind || 'danger'; }
    else if (d.box) {
      const [cx, cy, ex, ey, yaw] = d.box, a = -(yaw || 0) * Math.PI / 180;
      const dx = x - cx, dy = y - cy, lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a);
      if (Math.abs(lx) <= ex + MARGIN_DANGER_CM && Math.abs(ly) <= ey + MARGIN_DANGER_CM) return d.kind || 'danger';
    } else if (d.ring && inside(d.ring, x, y)) return d.kind || 'danger';
  }
  return null;
}
const KISMET = '/Script/Engine.Default__KismetSystemLibrary';
const ALLOWED = (objectPath, fn) => (objectPath === STATICS && fn === 'GetAllActorsOfClass')
  || (objectPath === KISMET && (fn === 'LineTraceSingle' || fn === 'SphereTraceSingle'))
  || (PAWN.test(objectPath) && (fn === 'GetController' || fn === 'K2_GetActorLocation'))
  || (DEVICE_PATH.test(objectPath) && fn === 'ActivateTeleporter');

// ---- What the players built around a thing, from the save: [{name, x, y, z}] (cm). The server itself only knows the buildings near a player.
const PLATFORM = /^DA_(?:Modular_|Massive).*(?:Platform|Foundation)/, PLATFORM_TOP_CM = 30;
/** Whether a player standing at this height (cm) would touch a building: a platform at the height of their body, a pillar, anything close. */
function builtOn(around, x, y, ground, room) {
  return around.some((b) => {
    const away = Math.max(Math.abs(b.x - x), Math.abs(b.y - y)), up = b.z - ground;
    if (!PLATFORM.test(b.name)) return away < room && up > -300 && up < 400;
    // A base platform stands on a pillar that goes down to the ground.
    return away < 350 && ((/BasePlatform/.test(b.name) && up > 50) || (up + PLATFORM_TOP_CM > 20 && up < 250));
  });
}
class TeleportError extends Error { constructor(code) { super(code); this.code = code; } }

/**
 * options: call (queued call of the live reader), quick (async {pawn, x, y, z} → whether the server module took it, or null), gate (async {online}), terrain (terrain.cjs or null), standing (loadStanding or null), log.
 */
function createTeleport({ call, gate, terrain, quick = null, standing = null, log = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), arriveMs = 9000 } = {}) {
  if (typeof call !== 'function') throw new TypeError('call is required');
  const send = async (objectPath, fn, parameters) => {
    if (!ALLOWED(objectPath, fn)) throw new TeleportError('not_allowed');
    try { return await call(objectPath, fn, parameters); } catch { throw new TeleportError('game_error'); }
  };

  // ---- What the game says of a place, once the area is loaded around the player. Channel 2 (camera): channel 1 (visibility) is
  // stopped by the model of the player himself (BP_Engineer_TPP_Cosmetic, another actor than his pawn), read on 26 December 2026.
  const TRACE = (pawn) => ({ WorldContextObject: WORLD, TraceChannel: 'TraceTypeQuery2', bTraceComplex: false, ActorsToIgnore: [pawn], DrawDebugType: 'None', bIgnoreSelf: true });
  /** First solid thing on a segment: {z, distance} or null. */
  async function ray(pawn, Start, End) {
    try {
      const r = await send(KISMET, 'LineTraceSingle', { ...TRACE(pawn), Start, End });
      const h = r && r.ReturnValue && r.OutHit, z = h && h.ImpactPoint && h.ImpactPoint.Z;
      return Number.isFinite(z) ? { z, distance: Number.isFinite(h.Distance) ? h.Distance : Math.abs(Start.Z - z) } : null;
    } catch { return null; }
  }
  /** Something solid within BODY_CM of this point. A failed read counts as free: nobody is moved on a doubt. */
  async function taken(pawn, at) {
    try { return Boolean((await send(KISMET, 'SphereTraceSingle', { ...TRACE(pawn), Start: at, End: { X: at.X, Y: at.Y, Z: at.Z + 1 }, Radius: BODY_CM }))?.ReturnValue); } catch { return false; }
  }
  /** The floor under a point, wide enough for the gap between two platforms. distance 0: the point is inside something. */
  async function floorUnder(pawn, at) {
    try {
      const r = await send(KISMET, 'SphereTraceSingle', { ...TRACE(pawn), Start: at, End: { ...at, Z: at.Z - QUICK_FLOOR_CM }, Radius: 20 });
      return Boolean(r && r.ReturnValue && !(r.OutHit?.Distance < 5));
    } catch { return false; }
  }
  /** The place of the player once he no longer moves (he drops a little after arriving), read for 4 s at most. */
  async function settled(pawn, here, nap = sleep) {
    for (let i = 0; i < 8; i++) {
      await nap(500);
      let now = null;
      try { now = (await send(pawn, 'K2_GetActorLocation', {}))?.ReturnValue; } catch { now = null; }
      if (!now) return here;
      const still = Math.hypot(now.X - here.X, now.Y - here.Y, now.Z - here.Z) < 5;
      here = now;
      if (still) break;
    }
    return here;
  }
  /**
   * The floors to stand on beside a thing built above the ground, one after the other: {X, Y, Z}. Those within 2 m of the height of the
   * thing first, then within 5 m, the closest first on each ring: the ground among the pillars may be less than 5 m under the platform.
   * above: never a place lower than this one (the middle of the player where he stands). A floor is looked for once only.
   */
  async function * floorsAt(pawn, thing, height, above) {
    const rings = new Map(), tried = new Set();
    for (const reach of [200, 500]) {
      for (const ring of [600, 900, 1200, 1600]) {
        if (!rings.has(ring)) {
          const found = [];
          for (let k = 0; k < 8; k++) {
            const a = (k / 8) * 2 * Math.PI, X = Math.round(thing.X + ring * Math.cos(a)), Y = Math.round(thing.Y + ring * Math.sin(a));
            const floor = await ray(pawn, { X, Y, Z: height + 500 }, { X, Y, Z: height - 500 });
            if (floor && floor.distance >= 5 && floor.z + STAND_CM > above) found.push({ X, Y, z: floor.z, gap: Math.abs(floor.z - height) });
          }
          rings.set(ring, found.sort((p, q) => p.gap - q.gap));
        }
        for (const f of rings.get(ring)) {
          if (f.gap > reach || tried.has(f)) continue;
          tried.add(f);
          const { X, Y } = f, Z = f.z + STAND_CM;
          if (await taken(pawn, { X, Y, Z }) || await taken(pawn, { X, Y, Z: Z + 70 })) continue;
          yield { X, Y, Z: Z + 20 };
        }
      }
    }
  }
  /**
   * Nearest free place around a player who is inside something: a floor under it, room for the body and the head. {X, Y, Z} or null.
   * At his own height only (NEAR_HEIGHT_CM): on a platform, the free place 4 m lower was under it, among the pillars, where he got stuck.
   */
  async function freeNear(pawn, here) {
    for (const ring of FREE_RINGS_CM) {
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * 2 * Math.PI, X = Math.round(here.X + ring * Math.cos(a)), Y = Math.round(here.Y + ring * Math.sin(a));
        const floor = await ray(pawn, { X, Y, Z: here.Z + NEAR_HEIGHT_CM }, { X, Y, Z: here.Z - FEET_CM - NEAR_HEIGHT_CM });
        // A ray that starts inside something stops at once: that place is taken too.
        if (!floor || floor.distance < 5) continue;
        const Z = floor.z + STAND_CM;
        if (Math.abs(floor.z + FEET_CM - here.Z) > NEAR_HEIGHT_CM) continue;
        if (await taken(pawn, { X, Y, Z }) || await taken(pawn, { X, Y, Z: Z + 70 })) continue;
        return { X, Y, Z: Z + 20 };
      }
    }
    return null;
  }

  // Beside a thing of the map (geoscanner, monolith, base…), never in it: the ground grid does not know the things built on the ground
  // (a teleport onto a geoscanner put the player inside it). The first point of ground on a ring of NEAR_CM around it,
  // the one whose ground is closest to the ground at the thing (no landing on a cliff or in a ditch).
  const NEAR_CM = 1000;
  /** The bare ground, without what stands on it, or null. */
  const bare = (x, y) => (typeof terrain?.bareAltitude === 'function' ? terrain.bareAltitude(x, y, 200) : null);
  function beside(x, y, limit = null, dangers = null) {
    if (!terrain) return null;
    const known = KNOWN.find((k) => Math.hypot(k.thing[0] - x, k.thing[1] - y) <= KNOWN_REACH_CM);
    if (known) {
      const [px, py, pz] = known.place, zone = target(px, py, limit, dangers).zone, ground = pz - FEET_CM;
      if (zone === 'ground') return { x: px, y: py, zone, ground, z: ground + MARGIN_CM };
    }
    // The height to stay close to: the top of a giant structure is not the place of the thing at its foot.
    const low = bare(x, y), top = terrain.safeAltitude(x, y, 200), here = low !== null && top - low > LEDGE_CM ? low : top;
    // 10 m first; 20 and 30 m when every point of the first ring is refused (a thing inside a dangerous area).
    for (const ring of [NEAR_CM, 2 * NEAR_CM, 3 * NEAR_CM]) {
      let best = null;
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * 2 * Math.PI, px = Math.round(x + ring * Math.cos(a)), py = Math.round(y + ring * Math.sin(a));
        const t = target(px, py, limit, dangers);
        if (t.zone !== 'ground' || t.ground === null || t.ground - (bare(px, py) ?? t.ground) > LEDGE_CM) continue;
        const gap = here === null ? 0 : Math.abs(t.ground - here);
        if (!best || gap < best.gap) best = { x: px, y: py, gap, t };
      }
      if (best) return { x: best.x, y: best.y, ...best.t };
    }
    return null;
  }
  /**
   * The place to stand beside a thing of a base, chosen with the save before leaving: a free platform at the height of the thing, otherwise
   * the ground at that height, away from the pillars. {x, y, zone, ground, z, deck} or null. Never a game read.
   */
  function besideBuilt(x, y, height, around, limit = null, dangers = null) {
    const places = [];
    for (const b of around) {
      const d = Math.hypot(b.x - x, b.y - y), top = b.z + PLATFORM_TOP_CM;
      if (/^DA_Modular_.*Platform/.test(b.name) && d >= 600 && d <= 1800 && Math.abs(top - height) <= 200) places.push({ x: b.x, y: b.y, ground: top, deck: true, d });
    }
    for (const d of [800, 1000, 1300, 1600]) {
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * 2 * Math.PI, px = Math.round(x + d * Math.cos(a)), py = Math.round(y + d * Math.sin(a)), t = target(px, py, limit, dangers);
        if (t.zone === 'ground' && t.ground !== null && Math.abs(t.ground - height) <= 200) places.push({ x: px, y: py, ground: t.ground, deck: false, d });
      }
    }
    places.sort((p, q) => q.deck - p.deck || p.d - q.d);
    for (const room of [700, 450]) {
      for (const p of places) {
        if (builtOn(around, p.x, p.y, p.ground, room) || (p.deck && ['limit', 'danger'].includes(target(p.x, p.y, limit, dangers).zone))) continue;
        return { x: p.x, y: p.y, zone: 'ground', ground: Math.round(p.ground), z: Math.round(p.ground + STAND_CM + 40), deck: p.deck };
      }
    }
    return null;
  }
  /** Where a player would land at (x, y): {zone, ground, z} (cm). Never a game read. */
  // limit (optional): the ring of the real map, the edge of the radiation for the current state of the reactor (behind it, the deadly
  // walls of the level). Outside it the zone is 'limit', unless the main administrator allowed teleportation beyond it.
  function target(x, y, limit = null, dangers = null) {
    if (!terrain) return { zone: 'unknown', ground: null, z: null };
    if (Array.isArray(limit) && limit.length > 2 && !inside(limit, x, y)) return { zone: 'limit', ground: null, z: null };
    const danger = inDanger(dangers, x, y);
    if (danger) return { zone: 'danger', danger, ground: null, z: null };
    const zone = terrain.zone(x, y);
    const ground = zone === 'ground' ? terrain.safeAltitude(x, y, 200) : null;
    // The top of a giant structure: a player put there falls from it.
    if (ground !== null && ground - (bare(x, y) ?? ground) > ROOF_CM) return { zone: 'roof', ground: null, z: null };
    return { zone, ground: ground === null ? null : Math.round(ground), z: ground === null ? null : Math.round(ground + MARGIN_CM) };
  }

  // Inside the Forgotten Engine: the nearest place of the floor where a player can stand (reactor-standing.json),
  // never the point itself: walls, machines and shafts are everywhere. {x, y, ground, z} or null when there is none close enough.
  const INDOOR_REACH_CM = 1500, INDOOR_DROP_CM = 150;
  function indoor(floor, x, y, away = 0) {
    const f = standing && standing.floors && standing.floors[String(floor)];
    if (!f || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    let best = null;
    for (const [px, py, pz] of f.points) {
      const d = Math.hypot(px - x, py - y);
      if (d >= away && d <= INDOOR_REACH_CM && (!best || d < best.d)) best = { d, x: px, y: py, ground: pz === undefined ? f.z : pz };
    }
    return best && { x: best.x, y: best.y, zone: 'ground', ground: best.ground, z: best.ground + INDOOR_DROP_CM };
  }

  return {
    available: () => Boolean(terrain),
    indoor,
    target,
    /** Landing point beside a thing at (x, y): {x, y, zone, ground, z} or null. Never a game read. */
    beside,
    /**
     * Teleports the player (pawn of the live reader) to (x, y) on the ground. Throws TeleportError.
     * around: what they built around the thing, from the save: [{name, x, y, z}].
     * built: what the players built over that point, from the save: {top: height of the platform there or null}, null when nothing.
     */
    async teleport({ pawn, x, y, near = false, height = null, limit = null, dangers = null, floor = null, built = null, around = null } = {}) {
      if (!terrain) throw new TeleportError('teleport_unavailable');
      let X = Number(x), Y = Number(y), room = null, spot = null;
      const thing = { X, Y };
      if (floor !== null) { room = indoor(floor, X, Y); if (!room) throw new TeleportError('teleport_no_room'); X = room.x; Y = room.y; }
      else if (near) { const b = (Number.isFinite(height) && around?.length ? besideBuilt(X, Y, height, around, limit, dangers) : null) || beside(X, Y, limit, dangers); if (!b) throw new TeleportError({ limit: 'teleport_limit', danger: 'teleport_danger', roof: 'teleport_roof' }[target(X, Y, limit, dangers).zone] || 'teleport_outside'); X = b.x; Y = b.y; spot = b; }
      let t = room || spot || target(X, Y, limit, dangers), deck = Boolean(spot?.deck), covered = false;
      // A point of the map over a base on pillars: the ground of the grid is under the base, among the rocks. Its platform is aimed at.
      if (!near && !room && t.zone === 'ground' && built) {
        const { top } = built;
        if (Number.isFinite(top) && top > t.ground + NEAR_HEIGHT_CM && top <= t.ground + LEDGE_CM) { deck = true; t = { ...t, ground: Math.round(top), z: Math.round(top + MARGIN_CM) }; } else covered = !Number.isFinite(top);
      }
      if (t.zone !== 'ground' || t.z === null) throw new TeleportError({ hole: 'teleport_hole', reactor: 'teleport_reactor', limit: 'teleport_limit', danger: 'teleport_danger', roof: 'teleport_roof' }[t.zone] || 'teleport_outside');
      if (typeof pawn !== 'string' || !PAWN.test(pawn)) throw new TeleportError('player_offline');
      let g = null;
      try { g = gate ? await gate() : { online: true }; } catch { g = null; }
      if (!g || !g.online) throw new TeleportError('game_offline');
      const controller = (await send(pawn, 'GetController', {}))?.ReturnValue;
      if (typeof controller !== 'string' || !CONTROLLER.test(controller)) throw new TeleportError('player_offline');
      const devices = (await send(STATICS, 'GetAllActorsOfClass', { WorldContextObject: WORLD, ActorClass: DEVICE }))?.OutActors;
      const device = Array.isArray(devices) ? devices.find((d) => typeof d === 'string' && DEVICE_PATH.test(d)) : null;
      if (!device) throw new TeleportError('teleport_unavailable');
      // Time is counted by the waits themselves, so the tests run without waiting.
      let clock = 0, sent = 0, tries = 0, fast = false, swift = Boolean(quick);
      const why = [];
      const nap = async (ms) => { clock += ms; await sleep(ms); };
      const go = async (z) => {
        fast = false;
        if (swift) {
          // A platform of the save only appears in the game when a player comes near: nothing to look for yet.
          if (deck || await floorUnder(pawn, { X, Y, Z: z })) { try { fast = Boolean(await quick({ pawn, x: X, y: Y, z })); } catch { fast = false; } swift = fast; }
        }
        if (fast) { tries++; return; }
        // Never a second call while the teleporter is still busy with the first one.
        if (sent) { const left = sent + CYCLE_MS - clock; if (left > 0) await nap(left); }
        await send(device, 'ActivateTeleporter', { InTeleportationData: {
          PlayerCharacter: pawn, PlayerController: controller, Location: { X, Y, Z: z }, Rotation: { Pitch: 0, Yaw: 0, Roll: 0 },
        } });
        sent = clock || 1; tries++;
      };
      const who = 'A player'; // never a name in the log
      /** Said when one call was not enough: each one costs the player a fade of the screen and more than 5 s. */
      const attempts = () => (tries > 1 ? ` It took ${tries} attempts, about ${Math.round(clock / 1000)} s: ${why.join('; then ')}.` : '');
      /**
       * The place of the player once the teleporter has moved him near (X, Y), or null when he never arrives. left: where he stood before a
       * second teleportation a few metres away: read there, he has not moved yet (31 December 2026: on the ground under a platform, his
       * old place was taken for the new one, and he was moved again from there).
       */
      const arrived = async (left = null) => {
        const from = clock, first = fast ? QUICK_MS : MOVE_MS;
        let wait = fast ? QUICK_WAIT_MS : arriveMs;
        await nap(first);
        while (clock - from < first + wait) {
          let p = null;
          try { p = (await send(pawn, 'K2_GetActorLocation', {}))?.ReturnValue; } catch { p = null; }
          const off = (q) => Math.hypot(p.X - q.X, p.Y - q.Y, p.Z - q.Z);
          // Inside the reactor the floors are one above the other, 11 m apart: the same place on another floor is not the one asked for.
          if (p && Math.hypot(p.X - X, p.Y - Y) < 500 && (!room || Math.abs(p.Z - z) < 900) && (!fast || p.Z < z - QUICK_DROP_CM) && (!left || off({ X, Y, Z: z }) < off(left))) return p;
          if (fast && p && off({ X, Y, Z: z }) < 100) wait = QUICK_LOAD_MS;
          await nap(500);
        }
        // The module did not move him: the teleporter of the game does it, from now on.
        if (fast) { swift = false; why.push('the server module did not put the player there, the teleporter of the game was used'); await go(z); return arrived(left); }
        return null;
      };
      let corrected = false, raised = false, z = t.z;
      await go(t.z);
      let here = await arrived();
      // The teleporter of the game does not move a player into something solid: it shifts him a little, or does nothing at all
      // (26 December 2026: a point inside a wall, asked twice, the player never left his place). One more try, 6 m higher, above
      // what stands there; if he still has not moved, the teleportation is said to have failed, never to have worked.
      if (!here && !room) {
        why.push('the game refused the first place (something solid there), the second one is 6 m higher');
        z = t.z + BLOCKED_UP_CM; await go(z); here = await arrived();
        if (!here) log(`${who} was not teleported from the web interface to ${Math.round(X / 100)}, ${Math.round(Y / 100)} (m): the game refused the place twice, the second time 6 m higher (about ${Math.round(clock / 1000)} s).`);
        if (!here) throw new TeleportError('teleport_blocked');
        corrected = raised = true;
      }
      // Inside the reactor the game refuses a place against a wall the same way: the next one is 3 m away at least. Refused twice, it is
      // said: until 1 January 2027 it was told as done, the player still on the other floor.
      if (!here && room) {
        const other = indoor(floor, X, Y, 300);
        if (other) { why.push('the game refused the first place (something solid there), the second one is a few metres away'); t = other; X = other.x; Y = other.y; z = other.z; await go(z); here = await arrived(); }
        if (!here) { log(`${who} was not teleported from the web interface inside the Forgotten Engine, floor ${floor}: the game refused the place.`); throw new TeleportError('teleport_blocked'); }
      }
      if (room) {
        // No ray here (it would find the roof). The floor may load after the player arrives: he is put back once if he fell through it.
        if (here) { await nap(1500); try { here = (await send(pawn, 'K2_GetActorLocation', {}))?.ReturnValue; } catch { here = null; } }
        if (here && here.Z < t.ground - 200) { why.push('the floor was not loaded yet, the player fell through it'); await go(t.z); corrected = true; }
        log(`${who} was teleported from the web interface inside the Forgotten Engine, floor ${floor}, at ${Math.round(X / 100)}, ${Math.round(Y / 100)} (m)${corrected ? ', then put back on the floor' : ''}.${attempts()}`);
        return { ...t, corrected };
      }
      // Rocks placed on the ground, platforms, walls and buildings are not in the grid. Once the player has arrived and stands still,
      // the game is asked whether something solid touches the middle of his body (a sphere of 30 cm, 1 m above his feet: it does not
      // reach the floor he stands on). Free: he is left where he is, under a roof or not. Taken: he is inside a wall or a rock
      //, and is put on the nearest free place that has a floor under it; when there is none within
      // 8 m (the inside of a big rock), on the surface a ray from the sky finds above him.
      let moved = false, lifted = false, stuck = false, sought = Number.isFinite(height) ? 'not needed' : 'no height';
      if (here) {
        here = await settled(pawn, here, nap);
        // The thing stands well above the ground (a base core on a platform held by pillars): the ground beside it is under that
        // platform, among the pillars. The player is put on a floor found at the height of the thing.
        // 0.6 m is enough: the place of a player is the middle of his body, already about 1 m above the ground he stands on. A base
        // core on a low platform stood 1.13 m above a player left in the ground under it: 1.2 m missed it.
        if (near && Number.isFinite(height) && height > here.Z + 60) {
          let there = true;  // he stands where the last teleportation aimed
          sought = 'none';
          for await (const up of floorsAt(pawn, thing, height, here.Z)) {
            if (tries > FLOOR_TRIES) break;
            why.push(lifted ? 'that floor was not free, the next one is another floor at the same height' : 'the first place was under the thing, the next one is on a floor at its height');
            X = up.X; Y = up.Y; z = Math.round(up.Z);
            await go(z);
            const p = await arrived(here);
            there = false;
            // The game did not move him, or he fell through: another floor at that height, never a lower place.
            if (!p) { if (!lifted) sought = 'found, but the game did not put the player on it'; continue; }
            here = await settled(pawn, p, nap);
            if (here.Z < up.Z - NEAR_HEIGHT_CM) { sought = 'found, but the player fell from it'; lifted = stuck = false; continue; }
            corrected = lifted = there = true; sought = 'found';
            stuck = await taken(pawn, here);
            if (!stuck) break;
          }
          // The last one did not work: the place told is the one where he stands.
          if (!there) { X = Math.round(here.X); Y = Math.round(here.Y); z = Math.round(here.Z); }
        }
        // On a floor at the height of the thing he stays there: a free place around could only be worse.
        if (!lifted && await taken(pawn, here)) {
          const free = await freeNear(pawn, here);
          if (free) { why.push('the place before was inside something solid (wall, rock or building)'); X = free.X; Y = free.Y; z = Math.round(free.Z); await go(z); corrected = moved = true; if (fast) here = await arrived(here) || here; }
          else {
            const top = await ray(pawn, { X, Y, Z: here.Z + 8000 }, { X, Y, Z: here.Z - 4000 });
            // Never the top of a giant structure: he stays where the game put him.
            if (top && top.z > here.Z - 100 && top.z - t.ground <= (near ? LEDGE_CM : ROOF_CM)) { why.push('the place before was inside something solid, the last one is on top of it'); z = Math.round(top.z + 250); await go(z); corrected = true; } else stuck = true;
          }
        }
      }
      log(`${who} was teleported from the web interface to ${Math.round(X / 100)}, ${Math.round(Y / 100)} (m)${lifted ? `, on a floor at the height of the thing${stuck ? ', where something solid touches them' : ''}` : raised && !moved ? ', 6 m higher than asked: the game refused the place itself (something solid there)' : moved ? ', then moved out of what he had landed in (wall, rock or building) to the nearest free place' : stuck ? ', where something solid touches them: no free place was found around' : corrected ? ', then put back on the surface found above him (rock, platform or building)' : `, ${Math.round((t.z - t.ground) / 100)} m above the ${deck ? 'platform built there (known from the last save)' : 'ground'}`}.${attempts()}`);
      if (covered) log('The players built something above this place: the player was put on the ground under it. The last save knows no platform there.');
      // For the next reading of the log: whether a floor was looked for at the height of the thing (no name, no identifier).
      if (near) log(`Teleportation beside a thing: its height ${Number.isFinite(height) ? Math.round(height / 100) + ' m' : 'not given by the page'}, the player ${here ? Math.round(here.Z / 100) + ' m' : 'not read'}, floor at that height: ${sought}`);
      return { ...t, x: X, y: Y, z, corrected, moved, lifted };
    },
  };
}

/** Places where a player can stand inside the Forgotten Engine (web/assets/data/reactor-standing.json), or null. */
function loadStanding(file) {
  try {
    const d = JSON.parse(require('node:fs').readFileSync(file, 'utf8'));
    return d && d.floors && Object.values(d.floors).every((f) => Number.isFinite(f.z) && Array.isArray(f.points)) ? d : null;
  } catch { return null; }
}

module.exports = { createTeleport, loadStanding, TeleportError, MARGIN_CM, inside, inDanger };
