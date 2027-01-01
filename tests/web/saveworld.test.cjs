'use strict'
// Buildings removed from a save, the repair of a save and the names of the buildings (web/public/js/save/world.js and edits.js), on a
// small world written here: a base core, a foundation, a platform on it, a machine on the platform with its support, two rail poles
// and their rail, an obelisk of the level. Run: node tests/run.cjs saveworld
const assert = require('node:assert/strict')
const path = require('node:path')
const core = path.join(__dirname, '..', '..', 'web', 'public', 'js', 'save')
const Text = require(path.join(core, 'text.js')), World = require(path.join(core, 'world.js')), Edits = require(path.join(core, 'edits.js'))

const NONE = 4294967295, key = n => '(ID=' + n + ')', h = n => ({ iD: n })
const entity = (config, x, y, fragments = []) => ({ spawnData: { entityConfigDataPath: `/Game/Chimera/Buildings/${config}.${config}`, transform: { translation: { x, y, z: 0 } } }, fragmentValues: fragments })
const RAIL = (a, b) => `/Script/Chimera.AuSplineConnectionFragment(StartEntity=(ID=${a}),EndEntity=(ID=${b}),Length=1200.000000)`
const LINES = ids => '/Script/Chimera.CrLogisticsIntersectionFragment(CachedMoveSpeedPerLine=(' + ids.map(n => `(Entity=(Entity=(ID=${n})),MoveSpeed=600.000000)`).join(',') + '))'
// 1 core · 2 foundation · 3 platform on 2 · 4 machine on 3, held by the support 8 · 5, 6 poles · 7 their rail · 9 obelisk · 10 a
// second foundation that carries nothing. Power: one network 4 with the core, the machine and both poles; the poles are tied by 7.
function world() {
  const node = (id, to, lines = []) => ({ handle: h(id), subGraph: { subGraphId: 4 }, neighbourData: to.map(n => ({ neighbour: h(n), connectors: lines.filter(l => l[0] === n).map(l => h(l[1])) })) })
  return {
    timestamp: '20261224000000', gameVersion: 'test',
    itemData: {
      Mass: {
        entities: {
          [key(1)]: entity('DA_BaseCore', 0, 0), [key(2)]: entity('DA_Foundation', 1000, 0), [key(3)]: entity('DA_Platform', 1000, 0), [key(4)]: entity('DA_Smelter', 1000, 0),
          [key(5)]: entity('DA_RailPole', 5000, 0, [LINES([7])]), [key(6)]: entity('DA_RailPole', 6000, 0, [LINES([7])]), [key(7)]: entity('DA_Rail', 5500, 0, [RAIL(5, 6)]),
          [key(8)]: entity('DA_Modular_ConnectingPlatformStability', 1000, 0), [key(9)]: entity('DA_AlienObelisk', 9000, 0), [key(10)]: entity('DA_Foundation', 2000, 0),
        },
        stabilitySubsystemState: {
          graphData: {
            neighbours: { '()': { values: [1, 2, 5, 6, 9, 10].map(h) }, [key(1)]: { values: [h(0)] }, [key(2)]: { values: [h(0), h(3)] }, [key(3)]: { values: [h(2), h(8)] }, [key(8)]: { values: [h(3), h(4)] },
              [key(4)]: { values: [h(8)] }, [key(5)]: { values: [h(0)] }, [key(6)]: { values: [h(0)] }, [key(9)]: { values: [h(0)] }, [key(10)]: { values: [h(0)] } },
            nodeDatas: Object.fromEntries([1, 2, 3, 4, 5, 6, 8, 9, 10].map(n => [key(n), { stability: 1 }])),
          },
          customConnectionData: { [key(8)]: { ramps: [], buildings: [h(4)], socketConnections: { a: { values: [h(3)] } } } },
          rampConnectionData: {},
          buildingFoundationData: { [key(4)]: { values: [h(8)] } },
        },
        electricitySubsystemState: {
          nodeData: { '(UId=(ID=1))': node(1, [4, 5]), '(UId=(ID=4))': node(4, [1]), '(UId=(ID=5))': node(5, [1, 6], [[6, 7]]), '(UId=(ID=6))': node(6, [5], [[5, 7]]) },
          subgraphData: { '(SubGraphId=4)': { subGraph: { subGraphId: 4 }, nodes: [1, 4, 5, 6].map(h), connectors: [h(7)] } },
          connectorData: { [key(7)]: { node1: h(5), node2: h(6) } },
        },
        logisticsRequestSubsystemState: { requestData: { '(ID=70)': { requesterEntity: h(4) }, '(ID=71)': { requesterEntity: h(1) } } },
        buildingSpawnPointsSaveData: { spawnPointOwnerships: {} },
        foundableEntitiesSpawnData: {},
      },
      CrBuildingCustomNameSubsystem: { customNames: { [key(4)]: 'Fonderie nord' } },
      BaseCoreReplicationHelperSaveData: { baseCoreSaveData: [{ baseCore: h(1), level: 2 }], baseCoreAwaitingForBaseAttackAfterUpgradeSaved: h(NONE), currentBaseCoreBaseAttackTargetSaved: h(1) },
      BaseSiteAttackData: { attackedBaseCoreHandlePersistent: h(1), initialTargetEntity: h(NONE), spawnerEntity: h(NONE) },
      GameStateData: { allCharactersBaseSaveData: { allPlayersSaveData: {} } },
    },
  }
}
const bytes = o => new TextEncoder().encode(JSON.stringify(o))
const ids = o => Object.keys(o.itemData.Mass.entities).map(World.idOf).sort((a, b) => a - b)
const sound = o => { const r = World.inspect(o); return !Object.keys(r.missing).length && !r.unknown.length && !r.oneWay }

// ---- The test world is sound, and the list of what a player may remove leaves out the level and the parts.
const start = world()
assert.ok(sound(start), 'the test world is sound')
assert.equal(World.inspect(start).floating, 0)
assert.deepEqual(World.built(start).map(b => b.id).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 10], 'obelisk and support are not offered')

// ---- A plan: what goes with a building, and why.
assert.deepEqual(World.plan(start, [10]).ids, [10], 'a foundation that carries nothing goes alone')
const machine = World.plan(start, [4])
assert.deepEqual(machine.ids.sort((a, b) => a - b), [4, 8], 'a machine goes with its support')
assert.equal(machine.why[8], 'part')
const pole = World.plan(start, [5])
assert.deepEqual(pole.ids.sort((a, b) => a - b), [5, 7], 'a pole goes with the rail that ends on it')
assert.equal(pole.why[7], 'rail')
const ground = World.plan(start, [2])
assert.deepEqual(ground.ids.sort((a, b) => a - b), [2, 3, 4, 8], 'what stood on a foundation goes with it')
assert.equal(ground.why[3], 'support'); assert.equal(ground.floating, 0)
const kept = World.plan(start, [2], { dependents: false })
assert.deepEqual(kept.ids, [2], 'or stays in the air when asked'); assert.equal(kept.floating, 3)
assert.equal(World.plan(start, [1]).cores, 1)
assert.throws(() => World.plan(start, [9]), /cannot be removed/, 'the level stays')
assert.throws(() => World.plan(start, [8]), /cannot be removed/, 'a support is never removed alone')
assert.throws(() => World.plan(start, [99]), /not in this save/)

// ---- A removal through the shared rules: the bytes are rewritten, and nothing points at what is gone.
const remove = (list, extra = {}) => { const out = Edits.apply(bytes(world()), { kind: 'building', entities: list, ...extra }); return { ...out, o: Text.parse(out.bytes) } }
{ // A pole: its rail, its place in the support graph and in the power network, the line of the other pole.
  const { o, changed } = remove([5]), M = o.itemData.Mass
  assert.equal(changed, 2); assert.deepEqual(ids(o), [1, 2, 3, 4, 6, 8, 9, 10]); assert.ok(sound(o))
  assert.equal(M.entities[key(6)].fragmentValues[0], '/Script/Chimera.CrLogisticsIntersectionFragment()', 'the line of the removed rail leaves the other pole')
  assert.deepEqual(Object.keys(M.electricitySubsystemState.connectorData), [])
  // The pole 6 was tied to the rest only through the pole 5: left alone, it belongs to no network, as the game writes it (-1).
  const nets = M.electricitySubsystemState.subgraphData
  assert.deepEqual(Object.keys(nets), ['(SubGraphId=4)'])
  assert.deepEqual(nets['(SubGraphId=4)'].nodes, [h(1), h(4)])
  assert.equal(M.electricitySubsystemState.nodeData['(UId=(ID=6))'].subGraph.subGraphId, -1)
  assert.deepEqual(M.electricitySubsystemState.nodeData['(UId=(ID=1))'].neighbourData.map(x => x.neighbour.iD), [4])
  assert.ok(!M.stabilitySubsystemState.graphData.neighbours['()'].values.some(x => x.iD === 5))
}
{ // A machine: its support, its request to the drones, its name; the base core keeps its own.
  const { o, changed } = remove([4]), M = o.itemData.Mass
  assert.equal(changed, 2); assert.ok(sound(o))
  assert.deepEqual(Object.keys(M.logisticsRequestSubsystemState.requestData), ['(ID=71)'])
  assert.deepEqual(o.itemData.CrBuildingCustomNameSubsystem.customNames, {})
  assert.deepEqual(M.stabilitySubsystemState.customConnectionData, {}); assert.deepEqual(M.stabilitySubsystemState.buildingFoundationData, {})
  assert.deepEqual(M.stabilitySubsystemState.graphData.neighbours[key(3)].values, [h(2)])
}
{ // A base core: its record, and the attack that aimed at it.
  const { o } = remove([1]), it = o.itemData
  assert.ok(sound(o)); assert.deepEqual(it.BaseCoreReplicationHelperSaveData.baseCoreSaveData, [])
  assert.equal(it.BaseCoreReplicationHelperSaveData.currentBaseCoreBaseAttackTargetSaved.iD, NONE); assert.equal(it.BaseSiteAttackData.attackedBaseCoreHandlePersistent.iD, NONE)
  assert.deepEqual(Object.keys(it.Mass.logisticsRequestSubsystemState.requestData), ['(ID=70)'])
}
{ // A foundation with what stood on it, then alone: the platform then touches nothing but its support.
  assert.deepEqual(ids(remove([2]).o), [1, 5, 6, 7, 9, 10])
  const { o, changed } = remove([2], { dependents: false })
  assert.equal(changed, 1); assert.ok(sound(o)); assert.equal(World.inspect(o).floating, 3)
}
{ // Several at once, and everything a player built.
  assert.deepEqual(ids(remove([5, 6]).o), [1, 2, 3, 4, 8, 9, 10])
  const { o } = remove([1, 2, 3, 4, 5, 6, 7, 10])
  assert.deepEqual(ids(o), [9], 'only the level is left'); assert.ok(sound(o))
  assert.deepEqual(o.itemData.Mass.electricitySubsystemState.subgraphData, {})
}
// What is refused: the level, a part, an unknown number, twice the same, and a request of another shape. The bytes are then untouched.
for (const request of [{ entities: [9] }, { entities: [8] }, { entities: [99] }, { entities: [4, 4] }, { entities: [] }, { entities: [4], dependents: 'no' }, { entities: [1.5] }])
  assert.throws(() => Edits.apply(bytes(world()), { kind: 'building', ...request }), Error, JSON.stringify(request))
// A tie this tool does not know stops everything: better no change than a save the game cannot read.
{
  const o = world(); o.itemData.Mass.entities[key(10)].fragmentValues.push('/Script/Chimera.CrSomethingNewFragment(Target=(ID=4))')
  assert.throws(() => Edits.apply(bytes(o), { kind: 'building', entities: [4] }), /does not know/)
}

{ // A network cut in two pieces of several nodes: the largest keeps its number, the other takes a new one.
  const o = world(), el = o.itemData.Mass.electricitySubsystemState, node = (id, to) => ({ handle: h(id), subGraph: { subGraphId: 4 }, neighbourData: to.map(n => ({ neighbour: h(n), connectors: [] })) })
  // 1 - 4 - 5 - 6 in a line, and 2 tied to 6: without 5, the pieces are {1, 4} and {6, 2}.
  el.nodeData = { '(UId=(ID=1))': node(1, [4]), '(UId=(ID=4))': node(4, [1, 5]), '(UId=(ID=5))': node(5, [4, 6]), '(UId=(ID=6))': node(6, [5, 2]), '(UId=(ID=2))': node(2, [6]) }
  el.subgraphData = { '(SubGraphId=4)': { subGraph: { subGraphId: 4 }, nodes: [1, 4, 5, 6, 2].map(h), connectors: [] } }; el.connectorData = {}
  const out = Text.parse(Edits.apply(bytes(o), { kind: 'building', entities: [5], dependents: false }).bytes).itemData.Mass.electricitySubsystemState
  assert.deepEqual(Object.keys(out.subgraphData).sort(), ['(SubGraphId=4)', '(SubGraphId=5)'])
  assert.deepEqual([out.subgraphData['(SubGraphId=4)'].nodes, out.subgraphData['(SubGraphId=5)'].nodes], [[h(1), h(4)], [h(6), h(2)]])
  assert.equal(out.nodeData['(UId=(ID=2))'].subGraph.subGraphId, 5)
}
{ // A network of a single node, as an earlier version of this tool wrote one: the repair puts it the way the game does.
  const o = world(), el = o.itemData.Mass.electricitySubsystemState
  el.nodeData['(UId=(ID=10))'] = { handle: h(10), subGraph: { subGraphId: 9 }, neighbourData: [] }; el.subgraphData['(SubGraphId=9)'] = { subGraph: { subGraphId: 9 }, nodes: [h(10)], connectors: [] }
  assert.ok(World.inspect(o).missing.networks, 'found by the check')
  const out = Text.parse(Edits.apply(bytes(o), { kind: 'repair' }).bytes), el2 = out.itemData.Mass.electricitySubsystemState
  assert.deepEqual(Object.keys(el2.subgraphData), ['(SubGraphId=4)']); assert.equal(el2.nodeData['(UId=(ID=10))'].subGraph.subGraphId, -1); assert.ok(sound(out))
}

// ---- Repair: a sound save is left as it is; leftovers of a building that is not there are taken away.
{
  const same = bytes(world()), out = Edits.apply(same, { kind: 'repair' })
  assert.equal(out.changed, 0); assert.equal(out.bytes, same, 'a sound save is returned untouched')
  const o = world(); delete o.itemData.Mass.entities[key(5)]
  const report = World.inspect(o)
  assert.ok(Object.keys(report.missing).length, 'the leftovers are found'); assert.ok(!sound(o))
  const fixed = Edits.apply(bytes(o), { kind: 'repair' }), after = Text.parse(fixed.bytes)
  assert.ok(fixed.changed > 0); assert.ok(sound(after)); assert.deepEqual(ids(after), [1, 2, 3, 4, 6, 8, 9, 10], 'the rail left with a missing end goes too')
  assert.equal(Edits.apply(fixed.bytes, { kind: 'repair' }).changed, 0, 'a repaired save needs no second repair')
  assert.throws(() => Edits.apply(same, { kind: 'repair', entities: [4] }), Error, 'a repair takes no argument')
}

// ---- Names of the buildings: given, changed, taken away.
{
  const name = (b, entity, text) => Edits.apply(b, { kind: 'name', entity, name: text })
  const names = b => Text.parse(b).itemData.CrBuildingCustomNameSubsystem.customNames
  const given = name(bytes(world()), 2, 'Dalle "ouest"')
  assert.equal(given.changed, 1); assert.deepEqual(names(given.bytes), { [key(4)]: 'Fonderie nord', [key(2)]: 'Dalle "ouest"' })
  assert.deepEqual(names(name(given.bytes, 4, 'Fonderie sud').bytes), { [key(4)]: 'Fonderie sud', [key(2)]: 'Dalle "ouest"' })
  assert.deepEqual(names(name(given.bytes, 4, '').bytes), { [key(2)]: 'Dalle "ouest"' })
  assert.equal(name(given.bytes, 4, 'Fonderie nord').changed, 0); assert.equal(name(bytes(world()), 2, '').changed, 0)
  for (const [entity, text] of [[99, 'x'], [4, ' x'], [4, 'a\nb'], [4, 'x'.repeat(65)], ['4', 'x']]) assert.throws(() => name(bytes(world()), entity, text), Error, JSON.stringify([entity, text]))
}

// ---- Several entries dropped in one pass (SaveText.rewrite, drop): of an object, of a list, the first, the last, all.
{
  const b = bytes({ o: { a: 1, b: [2, 3], c: 'x', d: null }, l: [10, 11, 12, 13] })
  const drop = (pathTo, keys) => JSON.parse(Text.text(Text.rewrite(b, [{ path: pathTo, drop: keys }])))
  assert.deepEqual(drop(['o'], ['a', 'd']).o, { b: [2, 3], c: 'x' }); assert.deepEqual(drop(['o'], ['a', 'b', 'c', 'd']).o, {})
  assert.deepEqual(drop(['l'], [0, 3]).l, [11, 12]); assert.deepEqual(drop(['l'], [1, 2]).l, [10, 13]); assert.deepEqual(drop(['l'], [0, 1, 2, 3]).l, [])
  assert.throws(() => Text.rewrite(b, [{ path: ['o'], drop: ['zz'] }]), Error, 'an entry that is not there')
}
// ---- The container: the same rules on a .sav file (supervisor/building.cjs), with the request as prepare.cjs hands it (its kind inside).
{
  const { building, repair, name } = require(path.join(__dirname, '..', '..', 'supervisor', 'building.cjs')), { pack, unpack } = require(path.join(__dirname, '..', '..', 'supervisor', 'saveedit.cjs'))
  const sav = pack(Buffer.from(bytes(world())))
  const out = building.edit(sav, { kind: 'building', entities: [5] })
  assert.equal(out.changed, 2); assert.deepEqual(ids(Text.parse(new Uint8Array(unpack(out.data)))), [1, 2, 3, 4, 6, 8, 9, 10])
  assert.equal(repair.edit(sav, { kind: 'repair' }).data, sav, 'a sound save is left as it is')
  assert.equal(name.edit(sav, { kind: 'name', entity: 2, name: 'Dalle' }).changed, 1)
  assert.ok(building.valid({ kind: 'building', entities: Array.from({ length: 5000 }, (_, n) => n + 1) })); assert.ok(!building.valid({ kind: 'building', entities: Array.from({ length: 5001 }, (_, n) => n + 1) }))
  assert.ok(!repair.valid({ kind: 'repair', entities: [1] })); assert.throws(() => building.edit(sav, { kind: 'building', entities: [9] }), Error)
  // What a page shows before a removal: from numbers, or from circles drawn on the map.
  const b = bytes(world())
  assert.deepEqual(Edits.building.summary(b, { entities: [5] }), { entities: [5], total: 2, kinds: { DA_RailPole: 1, DA_Rail: 1 }, why: { asked: 1, rail: 1 }, floating: 0, cores: 0 })
  assert.deepEqual(Edits.building.summary(b, { circles: [[5000, 0, 100], [6000, 0, 100]] }).entities.sort(), [5, 6])
  assert.equal(Edits.building.summary(b, { circles: [[99999, 0, 10]] }).total, 0)
  assert.throws(() => Edits.building.summary(b, { circles: [[1, 2]] }), /Invalid buildings request/)
}
console.log('saveworld.test.cjs: plans, removals, repair, names and drops, all tests passed')
