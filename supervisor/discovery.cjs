'use strict'
// Map discovery of the players in a save: reveal the whole map, or give several players everything they discovered between them
//. The game offers no function for it, so the save is changed while the game is stopped (prepare.cjs).
// The rules are in web/public/js/save/edits.js (discovery), the tiles in web/public/js/save/fog.js.
const Fog = require('../web/public/js/save/fog.js')
const {kind} = require('./saveedit.cjs')

// On a server a cell is only ever added, never hidden again: revealing and sharing were tried on the real game, the rest was not.
module.exports = {...kind('discovery', request => ['reveal', 'share'].includes(request.mode)), pack: cells => Buffer.from(Fog.pack(cells))}
