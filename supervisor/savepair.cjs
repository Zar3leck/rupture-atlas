'use strict'
// Checks that a .sav and a .met are a sound game save of StarRupture and belong together.
// Used by the web interface (upload of a save) and by prepare.cjs (import of that save).
//
// .sav: 4 bytes, little-endian size of the JSON, then a zlib stream of that JSON.
// .met: the small plain JSON sheet the game menus read without loading the world.
// Both carry the same timestamp, world time, game version and game settings: on the real
// save checked on 15 December 2026 (build 27247824) the four fields are identical.
const zlib = require('node:zlib')

const MAX_FILE = 64 * 1024 * 1024
const MAX_JSON = 512 * 1024 * 1024

function fail(code, message) { return Object.assign(new Error(message), {code}) }

function readSav(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) throw fail('sav-invalid', 'The .sav file is empty or too small.')
  if (buf.length > MAX_FILE) throw fail('sav-too-large', 'The .sav file is larger than 64 MiB.')
  const declared = buf.readUInt32LE(0)
  if (!declared || declared > MAX_JSON) throw fail('sav-invalid', 'The .sav file does not start like a StarRupture save.')
  let text
  try { text = zlib.inflateSync(buf.subarray(4), {maxOutputLength: MAX_JSON}) }
  catch { throw fail('sav-invalid', 'The .sav file is not a StarRupture save (its content cannot be read).') }
  if (text.length !== declared) throw fail('sav-invalid', 'The .sav file is incomplete or damaged (its size does not match).')
  let json
  try { json = JSON.parse(text.toString('utf8')) } catch { throw fail('sav-invalid', 'The .sav file is damaged (its content cannot be read).') }
  if (!json || typeof json !== 'object' || !json.itemData || typeof json.timestamp !== 'string' || !json.gameVersion)
    throw fail('sav-invalid', 'The .sav file is not a StarRupture world save.')
  return json
}

function readMet(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) throw fail('met-invalid', 'The .met file is empty.')
  if (buf.length > 1024 * 1024) throw fail('met-invalid', 'The .met file is too large to be a save sheet.')
  let json
  try { json = JSON.parse(buf.toString('utf8')) } catch { throw fail('met-invalid', 'The .met file is not a StarRupture save sheet.') }
  if (!json || typeof json !== 'object' || typeof json.timestamp !== 'string' || !json.gameVersion || typeof json.worldTimeSeconds !== 'number')
    throw fail('met-invalid', 'The .met file is not a StarRupture save sheet.')
  return json
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

function versionText(v) {
  if (!v || typeof v !== 'object') return ''
  return [v.major, v.minor, v.pATCH ?? v.patch].filter(n => n !== undefined).join('.')
}

// "20261212220910" -> "2026-12-12T22:09:10", the local time of the computer that saved.
function savedAt(stamp) {
  const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(stamp || '')
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}` : null
}

function summary(sav, met) {
  const state = (sav.itemData && sav.itemData.GameStateData) || {}
  const players = ((state.allCharactersBaseSaveData || {}).allPlayersSaveData) || {}
  return {
    savedAt: savedAt(sav.timestamp),
    gameVersion: versionText(sav.gameVersion),
    worldTimeSeconds: Math.round(Number(sav.worldTimeSeconds) || 0),
    playtimeSeconds: Math.round(Number(state.playtimeDuration) || 0) || null,
    players: Object.keys(players).length,
    dataPoints: Number((sav.itemData.CrCorporationsOwner || {}).dataPoints) || 0,
    customGame: !!met.bCustomGame,
  }
}

// Throws an error with a code: sav-invalid, sav-too-large, met-invalid, pair-mismatch.
function checkPair(savBuf, metBuf) {
  const sav = readSav(savBuf)
  const met = readMet(metBuf)
  const differs = ['timestamp', 'worldTimeSeconds', 'gameVersion', 'customGameSettings'].filter(k => !same(sav[k], met[k]))
  if (differs.length) {
    const err = fail('pair-mismatch', 'These two files are not from the same save: the .met was written on '
      + (savedAt(met.timestamp) || 'an unknown date') + ', the .sav on ' + (savedAt(sav.timestamp) || 'an unknown date') + '.')
    err.metSavedAt = savedAt(met.timestamp); err.savSavedAt = savedAt(sav.timestamp)
    throw err
  }
  return summary(sav, met)
}

module.exports = {checkPair, readSav, readMet, versionText, savedAt, MAX_FILE}
