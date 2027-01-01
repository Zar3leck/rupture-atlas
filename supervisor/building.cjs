'use strict'
// Buildings removed from a save, the repair of a save and the name of a building, while the game is stopped
// (prepare.cjs). The rules are in web/public/js/save/world.js and edits.js, shared with the public site. Tried on the real game on
// 24 and 26 December 2026: a storage, a rail pole with its rails and a base core removed, the power cut as the game cuts it.
const {kind} = require('./saveedit.cjs')

// The request travels in the environment of the preparation: 5,000 chosen buildings at most (what goes with them is not counted).
module.exports = {building: kind('building', request => request.entities.length <= 5000), repair: kind('repair'), name: kind('name')}
