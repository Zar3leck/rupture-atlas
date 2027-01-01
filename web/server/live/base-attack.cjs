'use strict'
// Base attack, live: what is read, and when. The meaning of the values is in ../attack.cjs.
// The engine command getall reads the state the game sends to every player; its answer is written in the game log only (never in
// the container log). It needs the console commands of the control service (SR_CONTROL_CONSOLE=On); without them nothing is read
// and the page shows the attack from the saves. While a player is connected and the world runs: the target and the waiting core
// every attackIdleMs, everything every attackActiveMs during an attack, the list of cores at each start and end, every attackCoresMs,
// at every turn while a core is lost, and as soon as the infection of a core near a player (cores.cjs) says one was just lost or given
// back. One call at a time, as everything here.
const attackLib = require('../attack.cjs')
const {HELPER} = require('./control.cjs')

// ctx: control (control.cjs), now, every (interval at the pace of the settings), game (last state of the game, from the supervisor),
// stopped, lostNear: () => the cores near a player whose infection is at its highest, as a text that changes with them, null when not read.
function createBaseAttack({control, now, every, game, stopped, lostNear = () => null}, {attackIdleMs = 10000, attackActiveMs = 2500,
  attackCoresMs = 30000, attackLostMs = 5000, attackOutcomeMs = 60000, attackRetryMs = 60000} = {}) {
  const {getall, pausedNow} = control
  const tracker = attackLib.createTracker({outcomeMs: attackOutcomeMs})
  let attackAt = 0, attackOff = 0, attackRead = 0, attackErr = null, inAttack = false, coresList = null, nearSeen = null, obelisks = null
  async function readAttack() {
    const one = async (cls, prop) => (await getall(cls, prop))[0] ?? null
    const before = tracker.target(), waiting = tracker.view().awaiting
    const r = {awaiting: attackLib.entity(await one(HELPER, 'BaseCoreAwaitingForBaseAttackAfterUpgrade')),
      target: attackLib.entity(await one(HELPER, 'CurrentBaseCoreBaseAttackTarget'))}
    if (r.target != null || r.awaiting != null || tracker.active()) {
      r.type = attackLib.enumName(await one(HELPER, 'HUDAlienActivityType'))
      r.integrity = attackLib.number(await one(HELPER, 'HUDAlienActivityCoreIntegrity'))
      r.signature = attackLib.number(await one(HELPER, 'HUDAlienActivityAlienSignature'))
      r.moving = attackLib.present(await one('BaseSiteAttackSubsystem', 'MovingTowardsBaseActor'))
      // Which monolith attacks: the game says it for the monoliths near a connected player (one list a player). No answer keeps the
      // last list for a short while; an attack whose monolith is far from everybody has none in the list.
      // This read never costs the attack its other values: a failure only leaves the monolith unknown.
      try {
        const lists = await getall('CrMassAlienObeliskClientBubbleInfo', 'AlienObeliskSerializer')
        if (Array.isArray(lists) && lists.length) obelisks = {at: now(), list: lists.flatMap(t => attackLib.obelisks(t))}
      } catch { /* unknown monolith */ }
    } else { r.type = 'None'; obelisks = null }
    // The list again when an attack starts or ends, or a core waits for its attack (its new level gives the number of waves).
    const turned = r.target !== before || r.awaiting !== waiting
    // Every attackLostMs while a core is lost, which is every turn: destroying its tumours gives it back, shown within ten seconds.
    const listMs = every(coresList && coresList.list.some(c => c.lost) ? attackLostMs : attackCoresMs)
    const near = lostNear(), changed = near !== null && nearSeen !== null && near !== nearSeen
    if (!coresList || turned || changed || (tracker.unsure() && now() - coresList.at >= 5000) || now() - coresList.at >= listMs) {
      const text = await one(HELPER, 'BaseCoreDataContainer')
      // No answer is not an empty list: the last one stays, and it is asked again at the next turn.
      if (text !== null) { r.cores = attackLib.cores(text); coresList = {at: now(), list: r.cores}; nearSeen = near }
    } else if (nearSeen === null) nearSeen = near
    tracker.update(r, now())
    attackRead = now()
  }
  async function maybeAttack() {
    const g = game()
    if (inAttack || stopped() || !control.log || !g || !g.online || now() < attackOff) return
    if (!((Number(g.players) || 0) > 0)) return
    if (now() - attackAt < every(tracker.active() ? attackActiveMs : attackIdleMs)) return
    inAttack = true
    try {
      attackAt = now()
      if (await pausedNow()) return
      await readAttack()
      attackErr = null
    } catch (e) {
      attackErr = (e && e.message) || 'The attack could not be read'
      // Console commands off (setting of the interface, applied at a game start): asking every minute only fills the game log
      // with refusals. The next start of the game (resetAttack) tries again.
      attackOff = /refused the request \(400\)/.test(attackErr) ? Infinity : now() + attackRetryMs
    } finally { inAttack = false }
  }
  function resetAttack() { tracker.reset(); coresList = null; nearSeen = null; obelisks = null; attackRead = 0; attackOff = 0 }

  return {
    tick: maybeAttack,
    reset: resetAttack,
    busy: () => tracker.active(),
    // Instant: phase none, charging, gathering, attack, ending, secured or lost, with the core, the wave, the integrity, the alien
    // signatures, and the list of cores (level, lost, cooling capacity).
    view() {
      if (!attackRead) return {available: false, error: attackErr || (control.log ? 'The attack has not been read yet' : 'No game log')}
      return {available: true, ageSec: Math.max(0, Math.round((now() - attackRead) / 100) / 10), ...tracker.view(),
        cores: coresList ? coresList.list : null, coresAgeSec: coresList ? Math.max(0, Math.round((now() - coresList.at) / 1000)) : null,
        // The monoliths read near the players during this attack: null when not read (no list, or too old).
        obelisks: obelisks && now() - obelisks.at <= 30000 ? obelisks.list : null}
    },
  }
}

module.exports = {createBaseAttack}
