'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { createBuildingCounter, loadReferential } = require('../../web/server/buildings.cjs');

const ref = new Map([
  ['BD_BaseCore', { id: 'BD_BaseCore', uiType: 'Defensive', uiSubType: 'BaseCore' }],
  ['BD_TurretTier2', { id: 'BD_TurretTier2', uiType: 'Defensive', uiSubType: 'Turrets' }],
  ['BD_Crafter', { id: 'BD_Crafter', uiType: 'Producing', uiSubType: 'Crafting' }],
  ['BD_MechanicalDrill', { id: 'BD_MechanicalDrill', uiType: 'Harvesting', uiSubType: 'Mining' }],
  ['BD_SolarPowerGenerator', { id: 'BD_SolarPowerGenerator', uiType: 'Energy', uiSubType: 'Energy' }],
]);
const count = createBuildingCounter(ref);
const names = ['DA_BaseCore', 'DA_Crafter', 'DA_Modular_BasePlatform', 'DA_SolarPowerGenerator', 'DA_MechanicalDrill', 'DA_TurretTier2', 'DA_Foundable_RubblePile_B'];
const list = [[0, 1, 2], [0, 5, 5], [1, 0, 0], [1, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0], [4, 0, 0], [5, 0, 0], [6, 0, 0], 'bad', [9, 0, 0]];
assert.deepEqual(count(names, list), { cores: 2, producing: 3, harvesting: 1, energy: 1 });
assert.equal(count(null, list), null);
assert.equal(createBuildingCounter(null)(names, list), null);
// The real referential (web/assets/data/buildings.json): the base core is a "Defensive / BaseCore" building. The check stage of the
// image has no assets: there this part is skipped (the counter then answers null, as tested above).
const real = loadReferential();
if (real) {
  assert.ok(real.size > 100, 'referential readable');
  assert.deepEqual(createBuildingCounter(real)(['DA_BaseCore', 'DA_Crafter', 'DA_SolarPowerGenerator', 'DA_MechanicalDrill'], [[0], [1], [2], [3]]), { cores: 1, producing: 1, harvesting: 1, energy: 1 });
} else console.log('buildings.test.cjs: no referential here (check stage of the image), real data part skipped');
assert.equal(loadReferential(path.join(__dirname, 'absent.json')), null);
console.log('buildings.test.cjs: all tests passed');
