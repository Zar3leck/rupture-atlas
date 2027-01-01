'use strict'
// Base attack, read live. Tried on the real game on 14 December 2026: the state the game sends to
// every player lives in one actor, CrBaseCoreReplicationHelper: the alert of the HUD (HUDAlienActivityType), the integrity of the
// attacked core, the "alien signatures" gauge, the core waiting for its attack after an upgrade, the target, and the list of every
// core (level, loss, cooling capacity). The control service refuses to read these properties; the engine command getall reads them
// (live.cjs). This module only turns the text getall gives into values and follows an attack: pure functions, no network.
//
// Measured sequence: upgrade -> waiting core (the monolith is charged at once) -> target (9 to 40 s later) -> aliens marching
// (BaseSiteAttackSubsystem.MovingTowardsBaseActor) and HUD AlienSignaturesDetected -> waves: the signature falls while a wave is
// fought and jumps up at the next one -> end: the target is cleared, then the HUD shows NoHostileActivity (core secured, ~10 s) or
// SignalLost (core lost, InfectionSphere true in the list, ~10 s), then None.

const NO_ENTITY = '4294967295'
// The engine counts the levels of a core from 0 (the game shows them from 1). Waves of an attack by engine level, from the spawner
// configuration of the game (DA_BaseSpawnerConfiguration, client build 27247824): 3 waves up to level 3, 4 from level 4. Measured:
// 3 waves at level 3.
const wavesFor = level => (Number.isFinite(level) ? (level >= 4 ? 4 : 3) : null)

function entity(v) {
  const m = /Entity=\(ID=(\d+)/.exec(String(v ?? ''))
  return m && m[1] !== NO_ENTITY ? Number(m[1]) : null
}
// Handle of an entity in the running world, "index:serial": the map markers of the game carry the same one (character-map-live.cjs),
// which gives the place of a core without any save. It changes at each start of the game.
function handle(v) {
  const m = /\(Index=(\d+),SerialNumber=(\d+)\)/.exec(String(v ?? ''))
  return m ? m[1] + ':' + m[2] : null
}
function number(v) {
  const n = parseFloat(String(v ?? ''))
  return Number.isFinite(n) ? n : null
}
const present = v => { const s = String(v ?? '').trim(); return !!s && s !== 'None' }
const enumName = v => { const s = String(v ?? '').trim().replace(/^.*::/, ''); return s || 'None' }

// The list of cores (BaseCoreDataContainer): getall omits the fields left at their default value (level 0, not lost, nothing used).
function cores(v) {
  const out = []
  for (const chunk of String(v ?? '').split('(BaseCore=').slice(1)) {
    const id = entity(chunk)
    if (id == null) continue
    const g = re => { const m = re.exec(chunk); return m ? m[1] : null }
    const level = Number(g(/UpgradeLevel=(\d+)/) || 0), sel = g(/SelectedLevelToUpgrade=(-?\d+)/)
    out.push({id, handle: handle(chunk), level, lost: /InfectionSphere=True/.test(chunk), upgradingTo: sel != null && Number(sel) > level ? Number(sel) : null,
      capacity: number(g(/CurrentCoolingCapacity=([\d.]+)/)), used: number(g(/CurrentCoolingCapacityUsed=([\d.]+)/)) ?? 0})
  }
  return out
}

// The monoliths the game tells the players about (ACrMassAlienObeliskClientBubbleInfo, AlienObeliskSerializer): those near a connected
// player, with their place (centimetres, as on the map) and their state. getall omits the fields left at their default value (state
// Disabled, charge 0). Read on the running game during an attack, 1 January 2027: the attacking monolith says AttackInProgress, and it
// is not always the one nearest to the attacked core; another one nearby said EnabledAndVisiblyCharged at the same time.
function obelisks(v) {
  const out = []
  for (const chunk of String(v ?? '').split('(Agent=').slice(1)) {
    const p = /Position=\(X=(-?[\d.]+),Y=(-?[\d.]+)/.exec(chunk)
    if (!p) continue
    const state = /AlienObeliskData=\([^)]*?State=(\w+)/.exec(chunk), charge = /AlienObeliskData=\([^)]*?ChargeValue=(-?[\d.]+)/.exec(chunk)
    out.push({x: Math.round(Number(p[1])), y: Math.round(Number(p[2])), state: state ? state[1] : 'Disabled', charge: charge ? Number(charge[1]) : 0})
  }
  return out
}

// Follows the attacks from one reading to the next. update(reading, t): reading = {awaiting, target, type, integrity, signature, moving,
// cores?}, any field may be missing (not read this time).
function createTracker({outcomeMs = 60000, decideMs = 15000} = {}) {
  let s
  const reset = () => { s = {target: null, awaiting: null, type: 'None', integrity: 1, signature: 0, moving: false, wave: 0, falling: false, lastSig: null, level: null, levels: new Map(), outcome: null} }
  reset()
  function update(r, t) {
    if (r.cores) for (const c of r.cores) s.levels.set(c.id, c)
    if (r.target != null && r.target !== s.target) Object.assign(s, {wave: 0, falling: false, lastSig: null, outcome: null, integrity: 1, signature: 0})
    if (r.target === null && s.target != null) s.outcome = {core: s.target, kind: null, at: t, waves: s.wave, level: s.level}
    if (r.target !== undefined) s.target = r.target
    if (r.awaiting !== undefined) s.awaiting = r.awaiting
    if (r.type != null) s.type = r.type
    if (r.integrity != null) s.integrity = r.integrity
    if (r.signature != null) s.signature = r.signature
    if (r.moving != null) s.moving = r.moving
    const id = s.target ?? s.awaiting
    if (id != null && s.levels.has(id)) s.level = s.levels.get(id).level
    // Waves: the gauge falls while a wave is fought and jumps up when the next one comes (a rise after a fall, above 0.05).
    if (s.target != null && s.type === 'AlienSignaturesDetected' && r.signature != null) {
      if (!s.wave) s.wave = 1
      else if (s.lastSig != null) {
        if (s.signature < s.lastSig - 0.004) s.falling = true
        // Never more than the waves of the game (3, or 4 from engine level 4): a fall and rise within one wave is not a new one.
        else if (s.signature > s.lastSig + 0.05 && s.falling) { s.wave = Math.min(s.wave + 1, wavesFor(s.level) || Infinity); s.falling = false }
      }
      s.lastSig = s.signature
    }
    const o = s.outcome
    if (o) {
      // The list of cores read since the end decides: the core is lost, whatever the HUD said; and once it was seen lost then given back
      // (its tumours destroyed), the outcome is over, it is not told for the rest of the minute.
      const core = r.cores && r.cores.find(c => c.id === o.core)
      if (core && core.lost) { o.kind = 'lost'; o.seen = true }
      else if (core && o.seen) { s.outcome = null; return }
      if (!o.kind) {
        if (s.type === 'NoHostileActivity') o.kind = 'secured'
        else if (s.type === 'SignalLost') o.kind = 'lost'
        else if (t - o.at >= decideMs && s.levels.has(o.core)) o.kind = s.levels.get(o.core).lost ? 'lost' : 'secured'
      }
      if (t - o.at >= outcomeMs) s.outcome = null
    }
  }
  const pending = () => !!(s.outcome && !s.outcome.kind)
  // The HUD says the core is lost, the list does not yet: it is read again until it does.
  const unsure = () => pending() || !!(s.outcome && s.outcome.kind === 'lost' && !s.outcome.seen)
  const active = () => s.target != null || s.awaiting != null || s.type !== 'None' || pending()
  function phase() {
    // A target with the HUD already on the outcome (a reading taken across the end): the attack is ending, not starting.
    if (s.target != null) return s.type === 'AlienSignaturesDetected' ? 'attack' : s.type === 'None' ? 'gathering' : 'ending'
    if (s.outcome) return s.outcome.kind || 'ending'
    if (s.awaiting != null) return 'charging'
    return 'none'
  }
  function view() {
    const ph = phase(), o = s.outcome
    const core = s.target ?? (o ? o.core : s.awaiting)
    const level = core != null && s.levels.has(core) ? s.levels.get(core).level : (o ? o.level : s.level)
    return {phase: ph, core, awaiting: s.awaiting, target: s.target, integrity: s.integrity, signature: s.signature, moving: s.moving,
      wave: ph === 'attack' ? s.wave : (o ? o.waves : 0), maxWaves: wavesFor(level), level: level ?? null,
      outcome: o ? {core: o.core, kind: o.kind, waves: o.waves} : null}
  }
  return {update, active, unsure, view, reset, target: () => s.target}
}

module.exports = {entity, handle, number, present, enumName, cores, obelisks, wavesFor, createTracker}
