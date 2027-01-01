'use strict'
// What the players found, counted in the running game (31 December 2026, build 27247824): the page only knew it from the last save.
//   Abandoned bases  CrAbandonBaseInfoReplicator.AbandonBaseDataContainer, about 46 KiB of game log: for each base, its number and its
//                    lists of things, (Item=<guid>) or (Item=<guid>,Status=True) once searched. The same data as
//                    AbandonBaseReplicationSaveData of the save (web/public/js/save/model.js).
//   Caves            CrGatherableSpawnersRepActor.RepPermanentDepletedGatherables, about 11 KiB: the place of each gatherable depleted
//                    for good, as permanentDepletedGatherables of the save. Those depleted for a time only (RepDepletedGatherables) are
//                    another list: the save does not count them, they are not read.
// Long answers, for things that change slowly: once every foundMs, never during an attack or the charge of a Geo Scanner.
const {BASES, BASES_FIELD, DEPLETED, DEPLETED_FIELD} = require('./control.cjs')

const LISTS = {foundables: 'FoundablesCollectedStatus', chests: 'BlueprintChestsCollectedStatus', story: 'StoryItemsCollectedStatus', cysts: 'InfectionCystsDestroyedStatus'}
const LIST = Object.fromEntries(Object.entries(LISTS).map(([k, name]) => [k, new RegExp('\\b' + name + '=\\(((?:\\([^()]*\\),?)*)\\)', 'i')]))
/** The number of a base, written the same way whether it comes from the save or from the game. */
const baseKey = id => String(id || '').replace(/[^0-9a-f]/gi, '').toUpperCase()

/** Text of AbandonBaseDataContainer -> [{id, foundables, chests, story, cysts}], each [searched, total] or null when the game does not
 * write that list. null when the text is not understood. */
function parseBases(text) {
  const parts = String(text || '').split(/\bAbandonBasePOIId=/i).slice(1)
  const out = []
  for (const part of parts) {
    const id = /^"?([0-9a-f-]{32,36})\b/i.exec(part)?.[1]
    if (!id) continue
    const base = {id: baseKey(id)}
    for (const [k, re] of Object.entries(LIST)) {
      const items = re.exec(part)?.[1].match(/\([^()]*\)/g)
      base[k] = items ? [items.filter(i => /\bStatus=True\b/i.test(i)).length, items.length] : null
    }
    out.push(base)
  }
  return out.length ? out : null
}

/** Text of RepPermanentDepletedGatherables -> [[x, y, z], ...], as the model of the save. null when the text is not understood. */
function parseDepleted(text) {
  const s = String(text || '')
  if (!s.trim()) return null
  // Location= alone: the bounds of each one hold other points (Origin, BoxExtent).
  const out = [...s.matchAll(/\bLocation=\(X=(-?[\d.]+),Y=(-?[\d.]+)(?:,Z=(-?[\d.]+))?\)/g)].map(m => [m[1], m[2], m[3] ?? 0].map(v => Math.round(Number(v)))).filter(p => p.every(Number.isFinite))
  // None at all is an answer (a new world); entries that cannot be read are not.
  return out.length || !/Location/i.test(s) ? out : null
}

// ctx: control, now, every, game; scope: the running world, or null; hot: () => whether other reads must come first.
function createFound({control, now, every, game, scope, hot = () => false}, {foundMs = 60000} = {}) {
  let nextAt = 0
  const kept = {bases: null, depleted: null}  // {list, readAt, changedAt, key}
  async function readOne(name, cls, field, parse) {
    const list = parse((await control.getall(cls, field))[0])
    if (!list) return
    const key = JSON.stringify(list), was = kept[name], at = now()
    kept[name] = {list, key, readAt: at, changedAt: was && was.key === key ? was.changedAt : at}
  }
  async function tick() {
    if (!scope() || !control.log || !(game().players > 0) || now() < nextAt || hot()) return
    nextAt = now() + every(foundMs)
    // A paused world does not change.
    if (kept.bases && kept.depleted && await control.pausedNow()) return
    for (const args of [['bases', BASES, BASES_FIELD, parseBases], ['depleted', DEPLETED, DEPLETED_FIELD, parseDepleted]]) {
      try { await readOne(...args) } catch (e) {
        // Console commands off: not asked again before the next start of the game (see base-attack.cjs).
        if (/refused the request \(400\)/.test(e.message)) { nextAt = Infinity; return }
      }
    }
  }
  return {
    tick,
    // {bases, depleted}: {list, readAt, changedAt} each, or null when it was not read.
    view: () => ({bases: kept.bases, depleted: kept.depleted}),
    reset() { kept.bases = null; kept.depleted = null; nextAt = 0 },
  }
}

module.exports = {createFound, parseBases, parseDepleted, baseKey}
