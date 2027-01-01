'use strict';
// The map of the save as a player limited to their own discovery may receive it: what lies under their fog never leaves the server.
// The rules are shared with the public site: web/public/js/save/view.js and fog.js.
const { discoveredPart } = require('../public/js/save/view.js');
const { seen } = require('../public/js/save/fog.js');

module.exports = { discoveredPart, seen };
