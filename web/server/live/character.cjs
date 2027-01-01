'use strict'
// Own character of a signed-in player (gauges, effects, equipment; read in ../character-map-live.cjs). Only the player's own
// stream asks for it, and it is read as long as it is asked for. The other people get the gauges alone, while they look at that player
//: a lighter reading, less often. The passing states (toxicity...) come from hazards.cjs, for both.
const {character} = require('../character-map-live.cjs')

// Light readings in one turn, besides the one that waited the most: everybody who is online has a card on the server page.
const LIGHT_PER_TURN = 3
// A reading a little old is still nearer the truth than the last save.
const KEPT = 60000

// ctx: control, now, every, game; scope: the running world, or null; hazards: the passing states of the players.
function createCharacter({control, now, every, game, scope, hazards}) {
  const {call, read, soft, getall} = control
  const profiles = new Map()
  async function maybeCharacter() {
    if (!scope() || !(game().players > 0)) { profiles.clear(); return }
    let next = null
    const due = []
    for (const [id, p] of profiles) {
      if (now() - p.requestedAt > 20000) { profiles.delete(id); continue }
      p.full = p.fullAt !== null && now() - p.fullAt <= 20000
      // Every 3 s (8 s before 16 December 2026: the gauges looked slow in the game).
      if (p.at == null || now() - p.at >= every(p.full ? 3000 : 5000) || (p.full && p.light)) { due.push(p); if (!next || (p.at ?? -1) < (next.at ?? -1)) next = p }
    }
    const readers = {call, read, soft, getall: control.log ? getall : async () => []}
    if (!next) return
    const others = due.filter(p => p !== next && !p.full).sort((a, b) => (a.at ?? -1) - (b.at ?? -1)).slice(0, LIGHT_PER_TURN)
    for (const p of [next, ...others]) {
      p.at = now()
      const light = !p.full
      p.data = await character(p.pawn, readers, light)
      p.light = light
    }
  }
  function view(player, world, since, light = false) {
    if (!player?.id || !player.pawn || !scope() || scope() !== JSON.stringify([world, since])) return null
    let p = profiles.get(player.id)
    if (!p || p.pawn !== player.pawn) {
      p = {pawn: player.pawn, state: player.state, at: null, data: null, requestedAt: now(), fullAt: null, full: false, light: false}
      profiles.set(player.id, p)
    }
    p.requestedAt = now()
    if (!light) p.fullAt = now()
    const base = p.at != null && p.data && now() - p.at <= every(KEPT) ? p.data : null
    const danger = hazards.view(player, world, since, !light)
    if (light) return base?.vitals ? {vitals: {...base.vitals, ...danger}} : null
    if (!base && !Object.keys(danger).length) return null
    return {...base, vitals: {...base?.vitals, ...danger}}
  }
  // A gauge read again after a change made from the interface (vitals-live.cjs): shown without waiting for the next reading.
  function told(id, key, value) {
    const vitals = profiles.get(id)?.data?.vitals
    if (vitals?.[key]) vitals[key] = [value, ...vitals[key].slice(1)]
    hazards.told(id, key, value)
  }
  return {tick: maybeCharacter, reset: () => profiles.clear(), view, told}
}

module.exports = {createCharacter}
