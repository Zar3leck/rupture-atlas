'use strict'
// Players of every world may sign in, read from the saves on disk, game stopped or not.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), zlib = require('node:zlib')
const {buildSave} = require('../../web/server/main.cjs')
const saveMod = require('../../web/server/save.cjs')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-known-'))
const write = (world, file, ids) => {
  const players = Object.fromEntries(ids.map(id => [id, {profession: 'Engineer', playerProgressionState: {skills: []}, discoveredBuildings: [], mapMenuState: {playerFootstepPositionsArray: [], encodedFogOfWar: [], mapMenuMarkerFiltersOnOffStatus: []}}]))
  const json = {gameVersion: {}, timestamp: '20261214100000', itemData: {GameStateData: {allCharactersBaseSaveData: {allPlayersSaveData: players}}}}
  const d = path.join(dir, 'StarRupture/Saved/SaveGames', world); fs.mkdirSync(d, {recursive: true})
  fs.writeFileSync(path.join(d, file), Buffer.concat([Buffer.alloc(4), zlib.deflateSync(Buffer.from(JSON.stringify(json)))]))
}
;(async () => {
  write('First', 'AutoSave0.sav', ['76561198000000001'])
  write('Second', 'AutoSave0.sav', ['76561198000000001', '76561198000000002'])
  fs.mkdirSync(path.join(dir, 'StarRupture/Saved/SaveGames/Empty'))
  const save = buildSave(dir, {}, saveMod)
  assert.deepEqual((await save.knownIds()).sort(), ['76561198000000001', '76561198000000002'])
  write('Third', 'AutoSave0.sav', ['76561198000000003'])
  assert.equal((await save.knownIds()).length, 3)
  fs.rmSync(dir, {recursive: true, force: true})
  console.log('known.test.cjs: all tests passed')
})().catch(e => { console.error(e); process.exit(1) })
