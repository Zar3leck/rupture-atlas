'use strict';
// Counts of what the players built, by kind, from the buildings of the save (entity config names such as DA_BaseCore) and the
// game data of the referential (web/assets/data/buildings.json: uiType and uiSubType of each BD_*, read once).
// Kinds: base cores (the "tours de base"), production machines, extractors, power generators.
const fs = require('node:fs');
const path = require('node:path');

// The kinds and the count are shared with the public site: web/public/js/save/view.js.
const { BUILT: KINDS, countBuilt } = require('../public/js/save/view.js');

function loadReferential(file = path.join(__dirname, '..', 'assets', 'data', 'buildings.json')) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const list = Array.isArray(raw) ? raw : Array.isArray(raw.buildings) ? raw.buildings : Object.values(raw);
    return new Map(list.filter(b => b && typeof b.id === 'string').map(b => [b.id, b]));
  } catch { return null; }
}

function createBuildingCounter(referential) {
  let ref = referential;
  return function count(names, buildings) {
    if (ref === undefined) ref = loadReferential();
    return countBuilt(ref, names, buildings);
  };
}

module.exports = { createBuildingCounter, loadReferential, KINDS };
