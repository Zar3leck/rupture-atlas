'use strict'
// Shared core of the saves (web/public/js/save): the text of a save and its changes, the map discovery, and the kinds of change the
// public site adds to those of the container (a player, the discovery painted by hand, plain values). Synthetic data only.
const assert = require('node:assert/strict')
const Text = require('../../web/public/js/save/text.js'), Fog = require('../../web/public/js/save/fog.js')
const Model = require('../../web/public/js/save/model.js'), Edits = require('../../web/public/js/save/edits.js')

const bytes = t => new TextEncoder().encode(t), read = b => new TextDecoder().decode(b)

// ---- Text: only what is asked moves, whatever surrounds it.
const doc = '{"a": {"big":18446744073709551615, "list":[ 1 , {"k":"]} é"} , 3 ],"t":"x"}, "n" : 12.500 ,"e":{},"l":[],\n "last":true }'
const change = (...changes) => read(Text.rewrite(bytes(doc), changes))
assert.equal(change({ path: ['n'], value: 7 }), doc.replace('12.500', '7'))
assert.equal(change({ path: ['a', 'list', 1, 'k'], value: 'é"\n' }), doc.replace('"]} é"', '"é\\"\\n"'))
assert.equal(change({ path: ['a', 'list', 0], value: 2 }, { path: ['last'], value: false }), doc.replace('[ 1 ,', '[ 2 ,').replace('true', 'false'))
assert.equal(Text.raw(bytes(doc), ['a', 'big']), '18446744073709551615', 'a number too large for the language keeps its digits')
assert.equal(Text.raw(bytes(doc), ['n']), '12.500')
// Written as given: a large number is not rounded.
assert.equal(change({ path: ['a', 'big'], raw: '18446744073709551614' }), doc.replace('551615', '551614'))
for (const raw of ['[1]', '{}', ' 1', 'nope', '']) assert.throws(() => change({ path: ['n'], raw }), /not written as the save writes it/)
// An entry removed: first, middle, last, alone.
assert.equal(change({ path: ['a', 'list', 0], remove: true }), doc.replace('[ 1 , {', '[  {'))
assert.equal(change({ path: ['a', 'list', 2], remove: true }), doc.replace('} , 3 ]', '}  ]'))
assert.equal(change({ path: ['a', 't'], remove: true }), doc.replace(',"t":"x"}', '}'))
assert.equal(change({ path: ['a', 'big'], remove: true }), doc.replace('"big":18446744073709551615,', ''))
assert.equal(JSON.parse(change({ path: ['a', 'list', 1, 'k'], remove: true })).a.list[1].k, undefined)
// An entry added at the end of a list or of an object, empty or not.
assert.deepEqual(JSON.parse(change({ path: ['l'], append: { x: 1 } }, { path: ['l'], append: 2 })).l, [{ x: 1 }, 2])
assert.deepEqual(JSON.parse(change({ path: ['e'], append: [1], key: 'new' }, { path: ['a', 'list'], append: 'z' })), { ...JSON.parse(doc.replace('18446744073709551615', '0')), a: { ...JSON.parse(doc.replace('18446744073709551615', '0')).a, big: 18446744073709551615, list: [1, { k: ']} é' }, 3, 'z'] }, e: { new: [1] } })
assert.ok(change({ path: ['e'], append: 1, key: 'k' }).includes('"e":{"k":1}'))
// In order: what is removed first moves what follows.
assert.deepEqual(JSON.parse(change({ path: ['a', 'list', 0], remove: true }, { path: ['a', 'list', 0, 'k'], value: 'v' })).a.list, [{ k: 'v' }, 3])
// Refused: a path that does not exist, two changes of the same place, a name already there, a list with a number that would be rounded.
for (const path of [['z'], ['a', 'list', 3], ['a', 'list', 'k'], ['n', 'x']]) assert.throws(() => change({ path, value: 1 }), /unexpected structure/)
assert.throws(() => change({ path: ['a'], value: {} }, { path: ['a', 't'], value: 'y' }), /overlap|unexpected structure/)
assert.throws(() => change({ path: ['a'], append: 1, key: 't' }), /unexpected structure/)
assert.throws(() => change({ path: ['a'], value: { big: 1 } }), /too large to be written again/)
assert.throws(() => Text.parse(bytes('{"a":')), /damaged/)

// ---- Map discovery: a grid goes to its tiles and back.
const grid = new Uint8Array(Fog.SIDE * Fog.SIDE)
for (let i = 0; i < grid.length; i += 7) grid[i] = 255
grid.fill(255, 300 * Fog.SIDE, 420 * Fog.SIDE)
const tiles = Array.from({ length: Fog.TILES }, (_, n) => Fog.close(Fog.cellsOf(grid, n)))
assert.deepEqual(Fog.grid(tiles), grid)
assert.ok(Math.abs(Fog.share(grid) - (grid.filter(Boolean).length / grid.length)) < 1e-12)
assert.equal(Fog.cellAt(Fog.X0, Fog.Y0), 0); assert.equal(Fog.cellAt(Fog.X0 - 1, Fog.Y0), -1); assert.equal(Fog.cellAt(119999, 219999), grid.length - 1)
assert.throws(() => Fog.lz4(Uint8Array.from([0xf0, 255, 255, 1, 2, 3]), 64), /corrupt/, 'a tile that says more than it holds')

// ---- A save for the kinds of change.
const hidden = Fog.close(new Uint8Array(Fog.CELLS)), allTiles = Array.from({ length: Fog.TILES }, () => hidden)
const gauge = (current, max) => ({ current, min: 0, max })
const person = () => ({
  survivalData: { transform: { translation: { x: 1, y: 2, z: 3 } }, bDead: false, health: gauge(55, 100), hydration: gauge(43, 120), radiation: gauge(4, 10), heat: gauge(0, 1000), odd: { current: 'x' } },
  worldTransform: { rotation: { x: 0, y: 0, z: 0, w: 1 }, translation: { x: 1, y: 2, z: 3 }, scale3D: { x: 1, y: 1, z: 1 } },
  floorHitLocation: { x: 1, y: 2, z: -95 }, floorPersistentEntityId: { iD: 77 }, profession: 'Engineer',
  playerProgressionState: { skills: [{ skill: 'Movement', level: 20, experience: 1386 }, { skill: 'Combat', level: 3, experience: 10 }] },
  mapMenuState: { encodedFogOfWar: allTiles, antennasUncoveredFogOfWar: [] },
})
const world = { timestamp: '20261223010000', gameVersion: { major: 1 }, worldTimeSeconds: 12345.678912345678, itemData: { big: 18446744073709551615, GameStateData: { playtimeDuration: 3600.5, allCharactersBaseSaveData: { allPlayersSaveData: { A: person(), B: person(), C: {} } } }, CrCorporationsOwner: { dataPoints: 10, corporations: [] } } }
const source = bytes(JSON.stringify(world).replace('18446744073709552000', '18446744073709551615'))
const players = b => Text.parse(b).itemData.GameStateData.allCharactersBaseSaveData.allPlayersSaveData
const others = b => read(b).replace(/"A":\{.*?\},"B":/, '"A":{},"B":')

// A player moved: its two places, the floor under it forgotten; the other player and the rest of the save untouched.
let r = Edits.player.edit(source, { player: 'A', position: { x: -2000.5, y: 300, z: 4500 } })
let a = players(r.bytes).A
assert.deepEqual([a.worldTransform.translation, a.survivalData.transform.translation, a.floorHitLocation, a.floorPersistentEntityId], [{ x: -2000.5, y: 300, z: 4500 }, { x: -2000.5, y: 300, z: 4500 }, { x: -2000.5, y: 300, z: 4500 - Edits.player.STANDING }, { iD: 4294967295 }])
assert.equal(others(r.bytes), others(source)); assert.ok(read(r.bytes).includes('"big":18446744073709551615'))
assert.equal(Edits.player.edit(r.bytes, { player: 'A', position: { x: -2000.5, y: 300, z: 4500 } }).changed, 0, 'done twice, nothing changes')
// Gauges refilled, passing ones emptied; a gauge of another shape is left alone.
r = Edits.player.edit(source, { player: 'B', refill: true })
a = players(r.bytes).B.survivalData
assert.deepEqual([a.health.current, a.hydration.current, a.radiation.current, a.heat.current, a.odd.current, r.changed], [100, 120, 0, 0, 'x', 3])
// A gauge the game holds above its maximum (a bonus: health 125/100 in a real save) is not brought down.
{
  const boosted = JSON.parse(JSON.stringify(world)); boosted.itemData.GameStateData.allCharactersBaseSaveData.allPlayersSaveData.B.survivalData.health.current = 125
  r = Edits.player.edit(bytes(JSON.stringify(boosted)), { player: 'B', refill: true })
  assert.deepEqual([players(r.bytes).B.survivalData.health.current, players(r.bytes).B.survivalData.hydration.current, r.changed], [125, 120, 2])
}
// Levels of the skills: the experience of the level starts again.
r = Edits.player.edit(source, { player: 'A', skills: [{ skill: 'Movement', level: 20 }, { skill: 'Combat', level: 9 }] })
assert.deepEqual(players(r.bytes).A.playerProgressionState.skills, [{ skill: 'Movement', level: 20, experience: 1386 }, { skill: 'Combat', level: 9, experience: 0 }])
assert.match(Edits.player.told({ position: {}, refill: true, skills: [1, 2] }), /moved, gauges refilled, 2 skill levels/)
for (const bad of [null, {}, { player: 'A' }, { player: 'A', refill: false }, { player: '../x', refill: true }, { player: 'A', position: { x: 1, y: 2 } }, { player: 'A', position: { x: 1e9, y: 0, z: 0 } }, { player: 'A', position: { x: '1', y: 0, z: 0 } },
  { player: 'A', skills: [] }, { player: 'A', skills: [{ skill: 'Movement', level: 0 }] }, { player: 'A', skills: [{ skill: 'Movement', level: 2 }, { skill: 'Movement', level: 3 }] }]) {
  assert.equal(Edits.player.valid(bad), false); assert.throws(() => Edits.player.edit(source, bad), /Invalid player request/)
}
assert.throws(() => Edits.player.edit(source, { player: 'Z', refill: true }), /not in this save/)
assert.throws(() => Edits.player.edit(source, { player: 'C', position: { x: 0, y: 0, z: 0 } }), /no position/)
assert.throws(() => Edits.player.edit(source, { player: 'A', skills: [{ skill: 'Flying', level: 2 }] }), /skill is not in this save/)
for (const id of ['constructor', '__proto__']) assert.throws(() => Edits.player.edit(source, { player: id, refill: true }), /not in this save/)

// The discovery painted by hand: a circle revealed, then a smaller one hidden again inside it; hide: nothing left.
const at = (x, y) => Fog.grid(players(r.bytes).A.mapMenuState.encodedFogOfWar)[Fog.cellAt(x, y)]
r = Edits.discovery.edit(source, { mode: 'paint', players: ['A'], strokes: [[0, 0, 20000, 1], [0, 0, 5000, 0]] })
assert.deepEqual([at(0, 0), at(10000, 0), at(0, -19000), at(21000, 0), at(-300000, -300000), r.changed], [0, 255, 255, 0, 0, 1])
assert.ok(Math.abs(Fog.share(Fog.grid(players(r.bytes).A.mapMenuState.encodedFogOfWar)) - Math.PI * (200 ** 2 - 50 ** 2) / (6000 ** 2)) < 2e-4, 'the painted area has the size asked')
assert.equal(players(r.bytes).B.mapMenuState.encodedFogOfWar.join(), allTiles.join(), 'the other player keeps its discovery')
assert.equal(Edits.discovery.edit(r.bytes, { mode: 'hide', players: ['A'] }).changed, 1)
assert.equal(Edits.discovery.edit(source, { mode: 'hide', players: ['A', 'B'] }).changed, 0)
r = Edits.discovery.edit(source, { mode: 'reveal', players: ['B'] })
assert.equal(Fog.share(Fog.grid(players(r.bytes).B.mapMenuState.encodedFogOfWar)), 1)
for (const bad of [{ mode: 'paint', players: ['A'] }, { mode: 'paint', players: ['A', 'B'], strokes: [[0, 0, 500, 1]] }, { mode: 'paint', players: ['A'], strokes: [] }, { mode: 'paint', players: ['A'], strokes: [[0, 0, 5, 1]] },
  { mode: 'paint', players: ['A'], strokes: [[0, 0, 500, 2]] }, { mode: 'paint', players: ['A'], strokes: [[NaN, 0, 500, 1]] }, { mode: 'reveal', players: ['A'], strokes: [[0, 0, 500, 1]] },
  { mode: 'paint', players: ['A'], strokes: Array.from({ length: 601 }, () => [0, 0, 500, 1]) }]) assert.equal(Edits.discovery.valid(bad), false)

// Plain values by their path: a number stays a number, written as given.
r = Edits.values.edit(source, { changes: [{ path: ['itemData', 'big'], raw: '18446744073709551610' }, { path: ['itemData', 'GameStateData', 'playtimeDuration'], raw: '7200' }, { path: ['itemData', 'GameStateData', 'allCharactersBaseSaveData', 'allPlayersSaveData', 'A', 'profession'], raw: '"Medic"' }] })
assert.equal(r.changed, 3)
assert.equal(read(r.bytes), read(source).replace('551615', '551610').replace('3600.5', '7200').replace('"Engineer"', '"Medic"'))
assert.equal(Edits.values.edit(source, { changes: [{ path: ['itemData', 'CrCorporationsOwner', 'dataPoints'], raw: '10' }] }).changed, 0)
for (const [path, raw, why] of [[['itemData', 'big'], '"text"', /keep its kind/], [['itemData', 'GameStateData'], '1', /keep its kind/], [['timestamp'], '5', /keep its kind/], [['nope'], '1', /not in this save/],
  [['worldTimeSeconds'], '1e999', /keep its kind/], [['worldTimeSeconds'], 'abc', /not written/]]) assert.throws(() => Edits.values.edit(source, { changes: [{ path, raw }] }), why)
for (const bad of [null, {}, { changes: [] }, { changes: [{ path: [], raw: '1' }] }, { changes: [{ path: ['a'], raw: 1 }] }, { changes: [{ path: ['a'], raw: '1' }, { path: ['a'], raw: '2' }] }, { changes: [{ path: [-1], raw: '1' }] }]) assert.equal(Edits.values.valid(bad), false)

// Any kind by its name, and nothing else.
assert.equal(Edits.apply(source, { kind: 'player', player: 'A', refill: true }).changed, 3)
for (const kind of ['constructor', 'apply', 'other', undefined]) assert.throws(() => Edits.apply(source, { kind }), /Invalid change of the save/)

// The model of a save reads what the kinds write.
const m = Model.model(Text.parse(Edits.player.edit(source, { player: 'A', position: { x: 10.4, y: -20.6, z: 30 } }).bytes))
// Every building has its place in space (height and turn) beside its row, for the map in 3D.
assert.equal(m.places.length, m.buildings.length)
for (const p of m.places) assert.ok(p.length === 5 && p.every(Number.isFinite))
assert.deepEqual([m.players.map(p => p.id), m.players[0].position, m.players[0].vitals.health, m.world.dataPoints, m.world.playtime], [['A', 'B', 'C'], { x: 10, y: -21, z: 30 }, [55, 100], 10, 3600.5])
assert.equal(Fog.share(Model.fogGrid(m.players[0])), 0)
assert.throws(() => Model.model({}), /unexpected structure/)
console.log('PASS: text of a save changed in place, discovery painted, a player moved and refilled, plain values set, wrong requests refused')
