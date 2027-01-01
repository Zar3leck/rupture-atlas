'use strict'
// Inventory of a player in a save: amount of a stack, item removed, item placed in a cell. The save is changed while
// the game is stopped (prepare.cjs). The rules are in web/public/js/save/edits.js (inventory).
const {kind, REF} = require('./saveedit.cjs')
const rules = kind('inventory')

module.exports = {...rules, validCells: cells => rules.validCells(cells, REF)}
