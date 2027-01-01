'use strict'
// Active effects of a player, with their time left (31 December 2026, build 27247824). Read only while somebody looks at that player.
// GetActiveEffects gives about fifty handles, nearly all internal to the game. A handle never changes its class: the class of each one is
// asked once, a few at a time, then a reading costs one or two calls. Only the effects of ../effects.cjs are told; their time left is
// asked when they appear, then worked out here. It is asked again from time to time: eating the same thing starts the time again under
// the same handle, and the time of the world stops with the pause of the game.
const {WORLD} = require('./control.cjs')
const {EFFECTS, GEM_GAUGE, nameOf, known} = require('../effects.cjs')
const LIB = '/Script/GameplayAbilities.Default__AbilitySystemBlueprintLibrary'
const SLICE = 18       // handles named in a turn (about 60 ms each): the other reads keep their pace
const EVERY = 5000, TIME_AGAIN = 30000, ASKED = 20000

// ctx: control, now, every, game; scope: the running world, or null.
function createEffects({control, now, every, game, scope}) {
  const {call, soft, pausedNow} = control
  const people = new Map()
  const value = async (path, name, parameters) => (await call(path, name, parameters)).ReturnValue
  const left = (p, e) => (e.left === null ? null : Math.max(0, e.left - (p.paused ? 0 : (now() - e.at) / 1000)))

  async function time(p, handle, id) {
    const ActiveHandle = p.handles.get(handle)
    const seconds = await soft(() => value(LIB, 'GetActiveGameplayEffectRemainingDuration', {WorldContextObject: WORLD, ActiveHandle}))
    if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return false
    // 0: the effect ended between two calls. Below 0: no end.
    if (seconds === 0) p.active.delete(handle)
    else p.active.set(handle, {id, left: seconds < 0 ? null : seconds, at: now(), readAt: now()})
    return true
  }
  async function tick() {
    if (!scope() || !(game().players > 0)) { people.clear(); return }
    for (const [id, p] of people) if (now() - p.askedAt > ASKED) people.delete(id)
    const p = [...people.values()].filter(x => x.queue.length || x.at === null || now() - x.at >= every(EVERY)).sort((a, b) => (a.turn ?? -1) - (b.turn ?? -1))[0]
    if (!p) return
    p.turn = now()
    if (!p.queue.length) {
      p.at = now()
      p.asc ||= await soft(() => value(p.pawn, 'GetAbilitySystemComponent', {}))
      if (typeof p.asc !== 'string' || !p.asc.endsWith('.AbilitySystem')) { p.asc = null; return }
      const list = await soft(() => value(p.asc, 'GetActiveEffects', {}))
      if (!Array.isArray(list)) return
      p.handles = new Map(list.filter(h => Number.isInteger(h?.Handle) && h.Handle > 0).map(h => [h.Handle, h]))
      for (const m of [p.names, p.active]) for (const h of m.keys()) if (!p.handles.has(h)) m.delete(h)
      if (p.active.size) {
        const paused = await pausedNow()
        if (paused !== p.paused) { for (const e of p.active.values()) { e.left = left(p, e); e.at = now() } p.paused = paused }
      }
      p.queue = [...p.handles.keys()].filter(h => !p.names.has(h))
      for (const [h, e] of p.active) if (e.left !== null && (now() - e.readAt >= every(TIME_AGAIN) || left(p, e) === 0)) await time(p, h, e.id)
    }
    for (const h of p.queue.splice(0, SLICE)) {
      const text = await soft(() => value(LIB, 'GetActiveGameplayEffectDebugString', {ActiveHandle: p.handles.get(h)}))
      // No answer: asked again at the next reading.
      if (typeof text !== 'string') continue
      const name = nameOf(text)
      if (known(name) && !await time(p, h, name)) continue
      p.names.set(h, name)
    }
    if (!p.queue.length) p.ready = true
  }

  /** {list: [{id, left}], raises: [gauge], gems: [{gauge, handle}]}, or null until every handle was named once. left: seconds, null without end. */
  function view(player, world, since) {
    if (!player?.id || !player.pawn || !scope() || scope() !== JSON.stringify([world, since])) return null
    let p = people.get(player.id)
    if (!p || p.pawn !== player.pawn) {
      p = {pawn: player.pawn, asc: null, at: null, turn: null, queue: [], handles: new Map(), names: new Map(), active: new Map(), paused: false, ready: false}
      people.set(player.id, p)
    }
    p.askedAt = now()
    if (!p.ready) return null
    const by = new Map()
    for (const e of p.active.values()) {
      const l = left(p, e), old = by.get(e.id)
      if (old === undefined || (old !== null && (l === null || l > old))) by.set(e.id, l)
    }
    return {
      list: [...by].map(([id, l]) => ({id, left: l === null ? null : Math.round(l)})),
      raises: [...new Set([...by.keys()].flatMap(id => EFFECTS[id].raises))],
      gems: [...p.names].filter(([, name]) => Object.hasOwn(GEM_GAUGE, name)).map(([handle, name]) => ({gauge: GEM_GAUGE[name], handle})),
    }
  }
  // An effect was added or removed from the interface (effects-live.cjs): shown at once, then the list is read again.
  function told(id, effect, handle) {
    const p = people.get(id)
    if (!p) return
    if (effect && handle) {
      p.handles.set(handle.Handle, handle); p.names.set(handle.Handle, effect)
      p.active.set(handle.Handle, {id: effect, left: EFFECTS[effect].seconds, at: now(), readAt: -Infinity})
    } else if (effect) for (const [h, e] of p.active) if (e.id === effect) p.active.delete(h)
    p.at = null
  }
  return {tick, reset: () => people.clear(), view, told}
}

module.exports = {createEffects}
