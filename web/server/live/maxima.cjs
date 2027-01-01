'use strict'
// Highest value of the shield, calories and hydration of the players looked at (31 December 2026, build 27247824). The game has no function
// for them: the console read getall gives the attribute of every character at once, so one command serves everybody. CurrentValue is
// the maximum now, L.E.M. modules, food and settings of the interface included; BaseValue is the one without them. The maximum of the
// health comes with the gauges (GetMaxHealthValue): its getall also lists every monster.
const {MAXIMA, currentAttribute} = require('../character-map-live.cjs')
const EVERY = 8000, RETRY = 60000, ASKED = 20000, KEPT = 40000

/** Maximum of one character in the lines of a getall, or null. */
function maximumOf(text, name, pawn) {
  const mark = '.Max' + name + ' =', own = String(text).split('\n').filter(l => l.includes(' ' + pawn + '.') && l.includes(mark))
  const value = own.length === 1 ? currentAttribute(own[0].slice(own[0].indexOf(mark) + mark.length).trim()) : null
  return value !== null && value >= 0 ? Math.round(value * 100) / 100 : null
}

// ctx: control, now, every, game; scope: the running world, or null.
function createMaxima({control, now, every, game, scope}) {
  const people = new Map()  // id -> {pawn, askedAt, max: {gauge: {value, at}}, asked: gauges read since they were looked at}
  const due = {}            // gauge -> hour of its next reading
  const text = name => control.getallText('Cr' + name + 'AttributeSet', 'Max' + name)
  // One attribute a turn.
  async function tick() {
    for (const [id, p] of people) if (now() - p.askedAt > ASKED) people.delete(id)
    if (!scope() || !control.log || !(game().players > 0) || !people.size) return
    // A gauge not read yet for somebody comes first, whatever its hour, but not before the end of the wait after a failure.
    const asked = k => [...people.values()].every(p => p.asked.has(k))
    const next = Object.keys(MAXIMA).filter(k => now() >= (due[k]?.at ?? 0) || (!asked(k) && !due[k].failed))
      .sort((a, b) => asked(a) - asked(b) || (due[a]?.at ?? 0) - (due[b]?.at ?? 0))[0]
    if (!next) return
    try {
      const answer = await text(MAXIMA[next])
      for (const p of people.values()) {
        const value = maximumOf(answer, MAXIMA[next], p.pawn)
        p.asked.add(next)
        if (value === null) delete p.max[next]; else p.max[next] = {value, at: now()}
      }
      due[next] = {at: now() + every(EVERY)}
    } catch { due[next] = {at: now() + RETRY, failed: true} }
  }
  /** {gauge: maximum} of what was read lately: nothing for the others (console commands off, not read yet). */
  function view(player, world, since) {
    if (!player?.id || !player.pawn || !scope() || scope() !== JSON.stringify([world, since])) return {}
    let p = people.get(player.id)
    if (!p || p.pawn !== player.pawn) { p = {pawn: player.pawn, max: {}, asked: new Set()}; people.set(player.id, p) }
    p.askedAt = now()
    return Object.fromEntries(Object.entries(p.max).filter(([, m]) => now() - m.at <= every(KEPT)).map(([k, m]) => [k, m.value]))
  }
  // Something changed the maximum of these gauges: what was read is no longer true, it is read again at once. value: read just now, if it was.
  function again(id, keys, value = null) {
    const p = people.get(id)
    for (const k of p ? keys : []) { if (value === null || !Object.hasOwn(MAXIMA, k)) delete p.max[k]; else p.max[k] = {value, at: now()}; p.asked.delete(k) }
  }
  /** One maximum of a player ({pawn}), now: null when it cannot be read. */
  async function one(player, key) {
    if (!control.log || !Object.hasOwn(MAXIMA, key)) return null
    return control.soft(async () => maximumOf(await text(MAXIMA[key]), MAXIMA[key], player.pawn))
  }
  return {tick, reset: () => { people.clear(); for (const k of Object.keys(due)) delete due[k] }, view, again, one}
}

module.exports = {createMaxima, maximumOf}
