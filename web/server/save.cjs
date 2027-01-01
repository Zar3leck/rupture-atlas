'use strict'
// Reads the game save (read only, never writes). The game may rewrite the file
// at any time, so a read counts only when size and date did not move around it.
const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib')
// What the interface shows of a save, and the map discovery of a player: shared with the public site (web/public/js/save).
const Model = require('../public/js/save/model.js'), Fog = require('../public/js/save/fog.js')

async function stableRead(file, tries = 3, pause = 150) {
  for (let n = 0; n < tries; n++) {
    let before, data, after
    try {
      before = await fs.promises.stat(file)
      data = await fs.promises.readFile(file)
      after = await fs.promises.stat(file)
    } catch (e) { throw Error('Cannot read the save file (' + (e.code || e.message) + ')') }
    if (before.size === after.size && before.mtimeMs === after.mtimeMs && data.length === after.size) return data
    await new Promise(done => setTimeout(done, pause))
  }
  throw Error('The save file kept changing, try again later')
}

function parse(data) {
  if (data.length <= 4) throw Error('The save file is too short')
  let o
  try { o = JSON.parse(zlib.inflateSync(data.subarray(4)).toString('utf8')) }
  catch { throw Error('The save file is not readable (bad compression or JSON)') }
  if (!o || !o.itemData) throw Error('The save file has an unexpected structure')
  return o
}

async function readSave(file) {
  return Model.model(parse(await stableRead(file)))
}

/** The JSON of a save as bytes, for the rules that work on its text (web/public/js/save/edits.js). */
async function readBytes(file) {
  const data = await stableRead(file)
  if (data.length <= 4) throw Error('The save file is too short')
  try { return new Uint8Array(zlib.inflateSync(data.subarray(4))) } catch { throw Error('The save file is not readable (bad compression)') }
}

// Path of the active save, from DSSettings.txt in the server directory.
function savePath(dir = '.') {
  let s
  try { s = JSON.parse(fs.readFileSync(path.join(dir, 'DSSettings.txt'), 'utf8')) }
  catch { throw Error('DSSettings.txt is missing or unreadable') }
  if (!s.SessionName || !s.SaveGameName) throw Error('DSSettings.txt has no SessionName or SaveGameName')
  return path.join(dir, 'StarRupture/Saved/SaveGames', s.SessionName, s.SaveGameName)
}

// 768 x 768 grid of a player, one byte per cell, 0 = hidden, built from the 36 base64 tiles; share of revealed cells, 0 to 1.
const {fogGrid} = Model, fogShare = Fog.share, lz4 = Fog.lz4

module.exports = {readSave, readBytes, savePath, fogGrid, fogShare, lz4}
