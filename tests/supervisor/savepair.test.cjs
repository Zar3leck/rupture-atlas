'use strict'
// Save pair checks of the upload and import of a world.
const assert = require('node:assert/strict')
const zlib = require('node:zlib')
const {checkPair} = require('../../supervisor/savepair.cjs')

const settings = {difficulty: 1, bDisableBuildingCosts: false}
const world = (over = {}) => ({
  itemData: {GameStateData: {playtimeDuration: 3600.4, allCharactersBaseSaveData: {allPlayersSaveData: {a: {}, b: {}}}},
    CrCorporationsOwner: {dataPoints: 55810}},
  level: 'ChimeraMain', worldTimeSeconds: 66709.11902652992, timestamp: '20261212220910',
  gameVersion: {major: 0, minor: 4, pATCH: 1}, customGameSettings: settings, ...over})
const sav = json => { const text = Buffer.from(JSON.stringify(json)); const head = Buffer.alloc(4); head.writeUInt32LE(text.length); return Buffer.concat([head, zlib.deflateSync(text)]) }
const met = (over = {}) => Buffer.from(JSON.stringify({timestamp: '20261212220910', bIsPlaceholder: false, worldTimeSeconds: 66709.11902652992,
  gameVersion: {major: 0, minor: 4, pATCH: 1}, bCustomGame: false, customGameSettings: settings, onlineSessionMode: 'SinglePlayer', ...over}))
const code = c => e => e.code === c

// A sound pair gives the sheet of the world.
assert.deepEqual(checkPair(sav(world()), met()), {savedAt: '2026-12-12T22:09:10', gameVersion: '0.4.1', worldTimeSeconds: 66709,
  playtimeSeconds: 3600, players: 2, dataPoints: 55810, customGame: false})
// Two files from different saves are refused with both dates.
assert.throws(() => checkPair(sav(world()), met({timestamp: '20261210080000'})), e => e.code === 'pair-mismatch' && e.metSavedAt === '2026-12-10T08:00:00')
assert.throws(() => checkPair(sav(world()), met({worldTimeSeconds: 12})), code('pair-mismatch'))
assert.throws(() => checkPair(sav(world()), met({customGameSettings: {...settings, bDisableBuildingCosts: true}})), code('pair-mismatch'))
// Files swapped, damaged or of another kind: a precise code, never a crash.
assert.throws(() => checkPair(met(), sav(world())), code('sav-invalid'))
assert.throws(() => checkPair(sav(world()).subarray(0, 40), met()), code('sav-invalid'))
const wrongSize = sav(world()); wrongSize.writeUInt32LE(10, 0)
assert.throws(() => checkPair(wrongSize, met()), code('sav-invalid'))
assert.throws(() => checkPair(sav({hello: 1}), met()), code('sav-invalid'))
assert.throws(() => checkPair(sav(world()), Buffer.from('not json')), code('met-invalid'))
assert.throws(() => checkPair(sav(world()), Buffer.alloc(0)), code('met-invalid'))
assert.throws(() => checkPair(Buffer.alloc(65 * 1024 * 1024), met()), code('sav-too-large'))
console.log('PASS: save pair, sheet of the world, refusals with their reason')
