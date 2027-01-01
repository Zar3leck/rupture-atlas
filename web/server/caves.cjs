'use strict';
// Caves visited by the players, from the gatherables the game depleted for good. The rules are shared with the public site:
// web/public/js/save/view.js.
const { CAVE_RADIUS: RADIUS, depletedPerCave, withVisitedCaves } = require('../public/js/save/view.js');

module.exports = { RADIUS, depletedPerCave, withVisitedCaves };
