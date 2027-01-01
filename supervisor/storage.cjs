'use strict'
// Content of a personal storage (small, large, massive) in a save: same requests and same rules as the inventory of a player,
// 23 December 2026. The save is changed while the game is stopped (prepare.cjs). The rules are in web/public/js/save/edits.js (storage),
// the reading of the content in web/public/js/save/model.js.
const {kind} = require('./saveedit.cjs')

module.exports = kind('storage')
