'use strict'
// Data points and corporation levels of a save. The game offers no function to set them, so the save is changed
// while the game is stopped (prepare.cjs). The rules are in web/public/js/save/edits.js (progress).
const {kind} = require('./saveedit.cjs')

module.exports = kind('progress')
