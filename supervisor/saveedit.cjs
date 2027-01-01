'use strict'
// Changes of a save file of the game (.sav) while the game is stopped. The rules are those of web/public/js/save (shared with the
// public site, where a visitor changes a copy in their browser); here they are applied to the file: read, checked, changed, packed.
//
// .sav: 4 bytes (size of the JSON, little-endian), then that JSON compressed by zlib. Only the chosen values of the JSON change: every
// other byte of it stays as the game wrote it.
const zlib = require('node:zlib')
const {readSav} = require('./savepair.cjs')
const Text = require('../web/public/js/save/text.js')
const Edits = require('../web/public/js/save/edits.js')
// Game data the rules need: size of the stacks and offered items, highest level of each corporation.
const REF = {...require('../web/assets/data/item-stacks.json'), corporations: require('../web/assets/data/corporations.json').corporations}

/** The JSON of a .sav, as bytes. The file is checked first (size, compression, a world save of the game). */
const unpack = buf => { readSav(buf); return zlib.inflateSync(buf.subarray(4)) }
/** A .sav from the bytes of its JSON. */
function pack(json) {
  const size = Buffer.alloc(4)
  size.writeUInt32LE(json.length)
  return Buffer.concat([size, zlib.deflateSync(json)])
}
/** changes: see SaveText.rewrite. Returns the new .sav, read again to check that only those values moved. */
const rewrite = (buf, changes) => pack(Text.rewrite(unpack(buf), changes))
/** Place of a value in a JSON text (a string, one character per byte, or bytes), by its path. */
const locate = (text, keys) => Text.locate(typeof text === 'string' ? Buffer.from(text, 'latin1') : text, keys)

/**
 * A kind of change for the supervisor: valid(request), edit(.sav, request) -> {data, changed}, label, told.
 * allowed: what the container accepts of that kind. The shared rules know more (the public site changes a copy); a server only takes
 * the changes that were tried on the real game.
 */
function kind(name, allowed = () => true) {
  const rules = Edits.kinds[name]
  // prepare.cjs hands the whole request, with the word that names the change: the rules see the rest.
  const bare = request => { if (!request || typeof request !== 'object') return request; const {kind: _, ...rest} = request; return rest }
  const valid = request => rules.valid(bare(request), REF) && allowed(bare(request))
  return {
    ...rules,
    valid,
    edit(buf, request) {
      if (!valid(request)) throw Error('Invalid ' + rules.label + ' request')
      const {bytes, changed} = rules.edit(unpack(buf), bare(request), REF)
      return changed ? {data: pack(bytes), changed} : {data: buf, changed: 0}
    },
  }
}

module.exports = {rewrite, locate, kind, pack, unpack, REF}
