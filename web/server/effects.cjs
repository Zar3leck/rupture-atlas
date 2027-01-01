'use strict';
// Effects of the game that Rupture Atlas shows and offers on a connected player, and what they do to the highest value of a gauge
// (31 December 2026, build 27247824). Used by the reading (live/effects.cjs), the actions (effects-live.cjs) and the answers (api.cjs).
// A character carries about fifty effects, nearly all internal to the game: only those of this list are ever named.

// The list, shared with the page. id: class of the effect; folder: where the game keeps it; group: heading in the list of the page; seconds:
// whole duration, null without end; raises: gauges whose maximum it changes; icon: picture of web/assets/effects/, null when the
// game has none; item: what the player eats, for its names and what it does (textOf: another item that does the same), or name and text:
// words of the page. tried: true when it was applied on the running
// game and seen working; false: read in the game files, not tried live (the game applies it itself when the player eats).
const { effects } = require('../assets/data/effects.json');

const EFFECTS = Object.fromEntries(effects.map((e) => [e.id, { cls: `/Game/Chimera/GameplayEffects/${e.folder}/${e.id}.${e.id}_C`, seconds: e.seconds, raises: e.raises }]));
// Effects of the L.E.M. modules on a maximum. The player carries their own ones: never removed by class, never listed on the page.
const gem = (name) => `/Game/Chimera/PlayerProgression/Gems/${name}.${name}_C`;
const GEMS = { health: gem('GE_MaxHealthGem'), shield: gem('GE_MaxShieldGem') };
const GEM_GAUGE = { GE_MaxHealthGem: 'health', GE_MaxShieldGem: 'shield' };

/** Name of the class in what the game says of an effect: "Default__GE_Sulbon_C - (Level: 1.00. Stacks: 1)". '' for an old handle. */
const nameOf = (text) => /^Default__(\w+)_C(?=\s|$)/.exec(typeof text === 'string' ? text : '')?.[1] || '';
const known = (name) => typeof name === 'string' && Object.hasOwn(EFFECTS, name);

/**
 * Gauges read live, each with the highest value that can honestly be said: {gauge: [value, max | null]}.
 * The maximum of the health comes with the gauges, those of the shield, calories and hydration from the console reads (live/maxima.cjs):
 * what the game says is shown. Only when it says nothing (console commands off, not read yet, other gauges), the maximum of the last
 * save is kept, as long as nothing contradicts it:
 *   - an active effect changes it (food, L.E.M. module), or a setting of this interface does: no maximum is said (null);
 *   - the value read now is above it: the value is the maximum.
 * vitals: {gauge: [value, max?]} of the live reader; saved: the same of the save; maxima: {gauge: max} read in the game; active: view()
 * of live/effects.cjs, or null when it was not read yet; set: maxima() of effects-live.cjs, {gauge: {handle, value}}.
 */
function honestMaxima(vitals, saved, maxima = {}, active = null, set = {}) {
  const changed = new Set(active?.raises || []);
  // The module of our own setting, once cancelled, stays on the player with 0: it changes nothing.
  for (const { gauge, handle } of active?.gems || []) if (handle !== set[gauge]?.handle) changed.add(gauge);
  for (const [gauge, s] of Object.entries(set)) if (s.value) changed.add(gauge);
  const out = {};
  for (const [k, [value, given]] of Object.entries(vitals || {})) {
    const read = given ?? maxima[k];
    const max = read ?? (changed.has(k) ? null : saved?.[k]?.[1] ?? null);
    // Half a point of tolerance: the page rounds.
    out[k] = [value, read == null && max !== null && value > max + 0.5 ? Math.round(value) : max];
  }
  return out;
}

module.exports = { EFFECTS, GEMS, GEM_GAUGE, nameOf, known, honestMaxima };
