'use strict'
// Passing states of the players looked at: toxicity, radiation, corrosion, infection, drain. One console read getall gives an attribute
// for every character at once, so one command serves everybody (31 December 2026: only one's own were read, and the toxicity given to
// somebody else showed nowhere). The drain is a function of the game, asked for each player.
const {HAZARDS, currentAttribute} = require('../character-map-live.cjs')
// People who follow their own character see these states move; the cards of the others are read less often.
const OWN = 2300, OTHERS = 8000, RETRY = 20000, ASKED = 20000
// A long turn (places, recipes) must not make them vanish from the page and come back.
const KEPT = 20000

/** Value of one character in the lines of a getall: its own attribute set is under the character or under its player state. */
function hazardOf(text, name, owners) {
  const mark = '.Current' + name + ' =', own = String(text).split('\n').filter(l => l.includes(mark) && owners.some(o => o && l.includes(' ' + o + '.')))
  return own.length === 1 ? currentAttribute(own[0].slice(own[0].indexOf(mark) + mark.length).trim()) : null
}

// ctx: control, now, every, game; scope: the running world, or null.
function createHazards({control, now, every, game, scope}) {
  const people = new Map()  // id -> {pawn, state, askedAt, ownAt, values: {state: {value, at}}}
  const failed = {}         // attribute -> hour before which it is not asked again
  let at = null
  const put = (p, key, value, since) => {
    // Changed from the interface while this reading was on its way: the change is newer.
    if (p.values[key]?.told >= since) return
    if (typeof value === 'number' && Number.isFinite(value)) p.values[key] = {value, at: now()}; else delete p.values[key]
  }
  async function tick() {
    for (const [id, p] of people) if (now() - p.askedAt > ASKED) people.delete(id)
    if (!scope() || !(game().players > 0) || !people.size) return
    const own = [...people.values()].some(p => p.ownAt !== null && now() - p.ownAt <= ASKED), fresh = [...people.values()].some(p => !p.read)
    if (at !== null && !fresh && now() - at < every(own ? OWN : OTHERS)) return
    at = now()
    const list = [...people.values()]
    for (const p of list) {
      p.read = true
      const since = now()
      put(p, 'drain', await control.soft(async () => (await control.call(p.pawn, 'GetDrain')).ReturnValue), since)
    }
    if (!control.log) return
    for (const [key, name] of Object.entries(HAZARDS)) {
      if (now() < (failed[key] ?? 0)) continue
      const since = now()
      try {
        const text = await control.getallText('Cr' + name + 'AttributeSet', 'Current' + name)
        for (const p of list) put(p, key, hazardOf(text, name, [p.pawn, p.state]), since)
      } catch { failed[key] = now() + RETRY }
    }
  }
  /** {state: [value]} of what was read lately. own: the player themselves follows their character. */
  function view(player, world, since, own = false) {
    if (!player?.id || !player.pawn || !scope() || scope() !== JSON.stringify([world, since])) return {}
    let p = people.get(player.id)
    if (!p || p.pawn !== player.pawn) { p = {pawn: player.pawn, state: player.state, ownAt: null, values: {}, read: false}; people.set(player.id, p) }
    p.askedAt = now()
    if (own) p.ownAt = now()
    return Object.fromEntries(Object.entries(p.values).filter(([, v]) => now() - v.at <= every(KEPT)).map(([k, v]) => [k, [v.value]]))
  }
  // Read again after a change made from the interface (vitals-live.cjs): shown without waiting for the next reading.
  function told(id, key, value) {
    const p = people.get(id)
    if (p && Object.hasOwn(HAZARDS, key)) p.values[key] = {value, at: now(), told: now()}
  }
  return {tick, reset: () => { people.clear(); at = null; for (const k of Object.keys(failed)) delete failed[k] }, view, told}
}

module.exports = {createHazards, hazardOf}
