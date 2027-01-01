'use strict'
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), zlib = require('node:zlib')
const {readSave, savePath, fogGrid, fogShare} = require('../../web/server/save.cjs')

// Literal-only LZ4 block of 16384 bytes.
function lz4Literal(raw) {
  let n = raw.length - 15
  const ext = []; while (n >= 255) { ext.push(255); n -= 255 }; ext.push(n)
  return Buffer.concat([Buffer.from([0xF0, ...ext]), Buffer.from(raw)])
}
const tile = fill => lz4Literal(new Uint8Array(16384).fill(fill)).toString('base64')
// Same tile, but with a back-reference: 1 literal then a long match (offset 1).
const runTile = fill => { const t = Buffer.from([0x1F, fill, 1, 0]); let n = 16384 - 1 - 4 - 15; const ext = []; while (n >= 255) { ext.push(255); n -= 255 }; ext.push(n); return Buffer.concat([t, Buffer.from(ext)]).toString('base64') }

const ID1 = '76561198000000001', ID2 = '76561198000000002'
const fog = fill => Array.from({length: 36}, (_, i) => i === 0 ? tile(fill) : runTile(0))
const sample = {
  gameVersion: {major: 1}, timestamp: '2026-01-01T00:00:00Z', worldTimeSeconds: 12.5,
  itemData: {
    GameStateData: {
      allCharactersBaseSaveData: {allPlayersSaveData: {
        [ID1]: {profession: 'Engineer', playerProgressionState: {skills: [{skill: 'Movement', level: 2, experience: 1}]}, discoveredBuildings: [1, 2, 3],
          gemsStoreState: {itemsArray: [{handle: {handle: 'A'}, amount: 1, itemData: '/Game/Chimera/PlayerProgression/Gems/I_DodgeCostGemT3.I_DodgeCostGemT3_C'}, {handle: {handle: 'B'}, amount: 1, itemData: '/Game/Chimera/PlayerProgression/Gems/I_MaxShieldGem.I_MaxShieldGem_C'}]},
          gemsInventoryState: {gridColumns: 3, gridRows: 3, slots: [{itemId: {handle: 'B'}, column: 0, row: 1}, {itemId: {handle: '0'}, column: 1, row: 0}, {itemId: {handle: 'A'}, column: 0, row: 0}]},
          slottedItemInWeaponComponent: {'(ItemType="Weapon",SlotTags=())': "/Script/Engine.BlueprintGeneratedClass'/Game/Chimera/Weapons/MiningTool/BP_MiningTool.BP_MiningTool_C'", '(ItemType="Weapon",SlotTags=(),SlotNumber=2)': "/Script/Engine.BlueprintGeneratedClass'/ChimeraRifle/Rifle/Data/I_RifleDataItem.I_RifleDataItem_C'"},
          itemsStoreState: {slotedItemsInstancesSaveData: {'(ItemType="Weapon",SlotTags=(),SlotNumber=2)': {currentAmmo: 4, appliedMods: {'(TagName="Item.Weapon.Mods.Slot.Front")': '/Game/Chimera/Weapons/Mods/Rifle/Front/Front_Light/Rifle_Mod_FrontLight_DA.Rifle_Mod_FrontLight_DA'}}}},
          hotbars: [{slotsArray: [{slotType: 'Empty', weaponSlot: {slotNumber: 0}, object: 'None'}, {slotType: 'Weapon', weaponSlot: {slotNumber: 2}, object: 'None'}, {slotType: 'Item', weaponSlot: {slotNumber: 0}, object: '/Game/Chimera/Items/I_Battery.I_Battery_C'}]}],
          survivalData: {deathTransform: {translation: {x: -213465.6, y: -55618.3, z: 4580.4}}, health: {current: 55, min: 0, max: 100}, shield: {current: 70, min: 0, max: 50}, activeGEWithDuration: [{gameplayEffectClass: "/Script/Engine.BlueprintGeneratedClass'/Game/Chimera/GameplayEffects/Food/GE_SerpentSticks.GE_SerpentSticks_C'", timeLeft: 357.01}, {gameplayEffectClass: "/Script/Engine.BlueprintGeneratedClass'/Game/X/GE_ClampValue.GE_ClampValue_C'", timeLeft: 1}]},
          worldTransform: {translation: {x: 10.4, y: -20.6, z: 5}}, mapMenuState: {playerFootstepPositionsArray: [{x: 1.2, y: 2.7}], encodedFogOfWar: fog(1), mapMenuMarkerFiltersOnOffStatus: [true, false]}},
        [ID2]: {profession: 'Scout', discoveredBuildings: [], mapMenuState: {}},
      }},
      customGameSettings: {a: 1}, pointOfInterestMarkerActors: {p: {pointOfInterestState: 'Discovered'}},
    },
    Mass: {entities: {e1: {spawnData: {entityConfigDataPath: '/Game/X/Wall.Wall', transform: {translation: {x: 1.4, y: 2.4}}}}, e2: {},
      // A lost core, as in the save of 14 December 2026 (fragments shortened).
      '(ID=9)': {spawnData: {entityConfigDataPath: '/Game/Chimera/Buildings/BaseCore/DA_BaseCore.DA_BaseCore', transform: {translation: {x: -218100, y: -57500}}},
        fragmentValues: ['/Script/Chimera.CrMassBuildingBaseCoreFragment(InfectedBaseCoreLocalSpawners=((SpawnerID=4D62,SpawnerLocation=(X=1,Y=2,Z=3)),(SpawnerID=5FD7,SpawnerLocation=(X=4,Y=5,Z=6))))',
          '/Script/Chimera.CrBuildingInfectionFragment(CurrentInfectionLevel=3.000000,bInfectionAutoDecreaseDisabled=True,bInfectionActive=True)']},
      // A rail of tier 1 (save of 14 December 2026, fragment shortened): two points with their tangents, 5.64 m long.
      '(ID=52096)': {spawnData: {entityConfigDataPath: '/Game/Chimera/Buildings/DroneConnections/DroneRail/DA_DroneRailT1.DA_DroneRailT1', transform: {translation: {x: -224746, y: -56200}}},
        fragmentValues: ['/Script/AuActorPlacement.AuSplineConnectionFragment(Data=(SplineData=((Position=(X=-224746.000000,Y=-56200.000000,Z=4186.000000),Tangent=(X=530.730164,Y=0.000000,Z=0.000000)),(Index=1,Position=(X=-224400.000000,Y=-55815.000000,Z=4185.000000),Tangent=(X=-0.000000,Y=530.730164,Z=0.000000))),SplineLocationWS=(X=-224746.000000,Y=-56200.000000,Z=4186.000000),SplineRealLength=564.461487),StartEntity=(ID=52090),EndEntity=(ID=52094))']},
      // An ore excavator on an impure tungsten deposit, its output full (save of 14 December 2026, fragment shortened).
      '(ID=51121)': {spawnData: {entityConfigDataPath: '/Game/Chimera/Buildings/MechanicalDrill/DA_MechanicalDrill.DA_MechanicalDrill', transform: {translation: {x: 50, y: 60}}},
        fragmentValues: ['/Script/Chimera.CrCraftingFragment(SelectedRecipe="/Script/Chimera.CrItemRecipeData\'/Game/Chimera/Crafting/MechanicalDrill/CR_WolframOreImpure_MechanicalDrill.CR_WolframOreImpure_MechanicalDrill\'",CurrentRecipe="/Script/Chimera.CrItemRecipeData\'/Game/Chimera/Crafting/MechanicalDrill/CR_WolframOreImpure_MechanicalDrill.CR_WolframOreImpure_MechanicalDrill\'",bOutputFull=True,LastStartTime=56055.695550)']},
      // A blueprint chest of base B1 (one new blueprint, one copy of a blueprint already known) and a dead body outside any base
      // (save of 14 December 2026, fragments shortened; empty slots have no Item).
      '(ID=177)': {spawnData: {entityConfigDataPath: '/Game/Chimera/Items/Foundable/DA_Foundable_RewardLootbox.DA_Foundable_RewardLootbox', transform: {translation: {x: 10, y: 20}}},
        fragmentValues: ['/Script/Chimera.CrInventoryFragment(MainInventoryContainer=(Items=((SlotID=(ID=369),Item=(ItemId=(Handle=A1),ItemDataBase="/Game/Chimera/Items/I_ArmoryToken.I_ArmoryToken_C\'/Game/Chimera/Items/I_ArmoryToken.Default__I_ArmoryToken_C\'",Count=45),ReplicationID=1,ReplicationKey=1),(SlotID=(ID=370),Item=(ItemId=(Handle=A2),ItemDataBase="/Game/Chimera/Items/I_PlasticDustBlueprint.I_PlasticDustBlueprint_C\'/Game/Chimera/Items/I_PlasticDustBlueprint.Default__I_PlasticDustBlueprint_C\'",Count=1),Column=1,ReplicationID=2,ReplicationKey=1),(SlotID=(ID=371),Item=(ItemId=(Handle=A3),ItemDataBase="/Game/Chimera/Items/I_DataItemDuplicateBlueprint.I_DataItemDuplicateBlueprint_C\'/Game/Chimera/Items/I_DataItemDuplicateBlueprint.Default__I_DataItemDuplicateBlueprint_C\'",Count=1),Column=2,ReplicationID=3,ReplicationKey=1),(SlotID=(ID=372),Row=1,)),ArrayReplicationKey=10))',
          '/Script/Chimera.CrMassFoundableFragment(OwningSpawnerGuid=C1)']},
      '(ID=103)': {spawnData: {entityConfigDataPath: '/Game/Chimera/Items/Foundable/DeadBody/DA_Foundable_OutsDeadBody_3.DA_Foundable_OutsDeadBody_3', transform: {translation: {x: 30, y: 40}}},
        fragmentValues: ['/Script/Chimera.CrInventoryFragment(MainInventoryContainer=(Items=((SlotID=(ID=149),Item=(ItemId=(Handle=B1),ItemDataBase="/Game/Chimera/Weapons/AmmoTypes/I_PistolAmmoItem.I_PistolAmmoItem_C\'/Game/Chimera/Weapons/AmmoTypes/I_PistolAmmoItem.Default__I_PistolAmmoItem_C\'",Count=177),Column=1,ReplicationID=2,ReplicationKey=1)),ArrayReplicationKey=6))',
          '/Script/Chimera.CrMassFoundableFragment(OwningSpawnerGuid=D9)']}},
      foundableEntitiesSpawnData: {f: {updatedTransform: {translation: {x: 5.5, y: 6.5}}}},
      electricitySubsystemState: {nodeData: {'(UId=(ID=51121))': {handle: {iD: 51121}, subGraph: {subGraphId: 448}}}},
      electricitySubsystemCustomState: {highestProducedElectricity: 2140, highestConsumedElectricity: 795}},
    CrCraftingRecipeOwner: {unlockedRecipes: ["/Script/Chimera.CrItemRecipeData'/Game/Chimera/Crafting/CR_Tube.CR_Tube'"],
      lockedRecipes: {"/Script/Chimera.CrItemRecipeData'/Game/Chimera/Crafting/CR_Valve.CR_Valve'": {items: [{item: "/Script/Engine.BlueprintGeneratedClass'/Game/Chimera/Items/I_ValveBlueprint.I_ValveBlueprint_C'", count: 1}, {item: "/Script/Engine.BlueprintGeneratedClass'/Game/Chimera/Items/I_TitaniumRod.I_TitaniumRod_C'", count: 3}]},
        "/Script/Chimera.CrItemRecipeData'/Game/Chimera/Crafting/CR_PlasticDust.CR_PlasticDust'": {items: [{item: "/Script/Engine.BlueprintGeneratedClass'/Game/Chimera/Items/I_PlasticDustBlueprint.I_PlasticDustBlueprint_C'", count: 0}]}}},
    MegamachinesSubsystem: {megamachineDatas: {engine: 'Inactive'}}, RadiationBorders: {level: 0},
    AntennasData: {antennas: {a: {state: 'Activated', uncoverSizeMultiplier: 1.3, chargingDuration: 75}}},
    AbandonBaseReplicationSaveData: {abandonBasesSaveData: [{abandonBasePOIId: 'B1', foundablesCollectedStatus: [{status: true}, {status: false}],
      blueprintChestsCollectedStatus: [{item: 'C1', status: false}], storyItemsCollectedStatus: [], infectionCystsDestroyedStatus: [{status: true}]}]},
    EnviroWave: 'Calm', EnviroWaveTimer: 3, CrCorporationsOwner: {corporations: [{name: 'Corp', level: 2, bHidden: false}], bStartingCorporationMaxedOut: true, dataPoints: 56210, unlockedInventorySlotsNumber: 8},
    CrBuildingCustomNameSubsystem: {customNames: {'(ID=9)': '  Nord  ', '(ID=50696)': 'Bouffe'}},
    BaseCoreReplicationHelperSaveData: {baseCoreSaveData: [{baseCore: {iD: 7}, upgradeLevel: 2, infectionSphere: false, selectedLevelToUpgrade: -1}, {baseCore: {iD: 9}, upgradeLevel: 1, infectionSphere: true, selectedLevelToUpgrade: 1}], highestBaseCoreLevelEverBeenSaved: 2},
    BaseSiteAttackData: {baseAttackState: 'Attack', currentAttackWave: 1, currentAttackMaxWaves: 3, attackStartTimestamp: 100, attackedBaseCoreHandlePersistent: {iD: 7}, alienObeliskPosition: {x: 10, y: 20, z: 0}, attackSimulatedPosition: {x: 0, y: 0, z: 0}, lastAttackedCoreLevel: 2},
    CrWaveTimerActor: {nextTime: 67745.7578125, nextPhase: 3, bPause: false, extra: 1},
    GatherableSpawnersSubsystem: {permanentDepletedGatherables: [
      {locationRef: {location: {x: -311185.28, y: -78183.86, z: -812.96}, bounds: {sphereRadius: 172.77}}}, {locationRef: {}}, {}, {locationRef: {location: {x: 5.5, y: 6.4}}}]},
  },
}
const pack = o => Buffer.concat([Buffer.from([1, 0, 0, 0]), zlib.deflateSync(Buffer.from(JSON.stringify(o)))])

;(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'save-test-'))
  const file = path.join(dir, 'AutoSave0.sav')
  fs.writeFileSync(file, pack(sample))
  const before = fs.readFileSync(file)

  const m = await readSave(file)
  assert.equal(m.note, undefined)
  assert.equal(m.pois, undefined)
  assert.equal(m.players.length, 2)
  assert.equal(m.players[0].id, ID1)
  assert.equal(m.players[0].profession, 'Engineer')
  assert.equal(m.players[0].discoveredBuildings, 3)
  assert.deepEqual(m.players[0].lem, {columns: 3, rows: 3, items: [{c: 0, r: 0, id: 'I_DodgeCostGemT3', n: 1}, {c: 0, r: 1, id: 'I_MaxShieldGem', n: 1}]})
  assert.deepEqual(m.players[0].vitals, {health: [55, 100], shield: [70, 50]})
  assert.deepEqual(m.players[0].effects, [{id: 'GE_SerpentSticks', left: 357}])
  // Place of the last death (Death Spot of the game); none for a player who never died (0, 0, 0 or nothing in the save).
  assert.deepEqual(m.players[0].death, {x: -213466, y: -55618, z: 4580})
  assert.equal(m.players[1].death, null)
  assert.equal(m.players[1].lem, null)
  assert.deepEqual(m.players[0].equipment, [{slot: 0, tag: null, cls: 'BP_MiningTool', ammo: null, mods: []}, {slot: 2, tag: null, cls: 'I_RifleDataItem', ammo: 4, mods: [{slot: 'Front', folder: 'Weapons/Mods/Rifle/Front/Front_Light/'}]}])
  assert.deepEqual(m.players[0].hotbar, [null, {weapon: 2}, {object: 'I_Battery'}])
  assert.equal(m.players[1].equipment, null)
  assert.equal(m.world.dataPoints, 56210)
  assert.equal(m.world.unlockedInventorySlots, 8)
  // Core 9 renamed in the game (CrBuildingCustomNameSubsystem, spaces trimmed); 50696 is another building, not a core.
  assert.deepEqual(m.world.baseCores, [{id: 7, name: null, level: 2, infection: false, upgradingTo: null, x: null, y: null, infectionLevel: 0, foci: 0},
    {id: 9, name: 'Nord', level: 1, infection: true, upgradingTo: 1, x: -218100, y: -57500, infectionLevel: 3, foci: 2}])
  assert.equal(m.world.baseAttack.state, 'Attack'); assert.equal(m.world.baseAttack.target, 7); assert.deepEqual(m.world.baseAttack.obelisk, {x: 10, y: 20}); assert.equal(m.world.baseAttack.position, null)
  assert.equal(m.world.highestBaseCoreLevel, 2)
  assert.deepEqual(m.players[0].position, {x: 10, y: -21, z: 5})
  assert.deepEqual(m.players[0].footsteps, [[1, 3]])
  assert.deepEqual(m.players[0].markerFilters, [true, false])
  assert.equal(m.players[1].position, null)
  assert.deepEqual(m.players[1].fog, [])
  assert.deepEqual(m.buildingNames, ['Wall', 'DA_BaseCore', 'DA_DroneRailT1', 'DA_MechanicalDrill', 'DA_Foundable_RewardLootbox', 'DA_Foundable_OutsDeadBody_3'])
  // Lootable things carry the index of their content: items left (empty slots skipped), base, blueprint chest or not.
  assert.deepEqual(m.buildings, [[0, 1, 2], [1, -218100, -57500], [2, -224746, -56200], [3, 50, 60], [4, 10, 20, 0], [5, 30, 40, 1]])
  // What each machine runs, by the index of its row.
  assert.deepEqual(m.machines, {3: {recipe: 'CR_WolframOreImpure_MechanicalDrill', full: true, missing: false}})
  // Its electricity sub-network, by the index of its row, and the peaks the save keeps.
  assert.deepEqual(m.grids, {3: 448})
  // Names given by the players to buildings, by row (the core « Nord » is row 1; 50696 is not in the sample).
  assert.deepEqual(m.labels, {1: 'Nord'})
  assert.deepEqual(m.electricityPeak, {produced: 2140, consumed: 795})
  assert.deepEqual(m.loot, [{items: [['I_ArmoryToken', 45], ['I_PlasticDustBlueprint', 1], ['I_DataItemDuplicateBlueprint', 1]], base: 'B1', chest: true},
    {items: [['I_PistolAmmoItem', 177]], base: null, chest: false}])
  // Blueprints known by the world: recipes unlocked, blueprints found for recipes still locked (count 0 = not found).
  assert.deepEqual(m.rails, [{kind: 'T1', len: 564, pts: [[-224746, -56200, 531, 0], [-224400, -55815, -0, 531]]}])
  assert.deepEqual(m.recipesUnlocked, ['CR_Tube'])
  assert.deepEqual(m.blueprintsFound, ['I_ValveBlueprint'])
  assert.deepEqual(m.world.abandonedBases[0].chests, [0, 1])
  assert.deepEqual(m.foundables, [[6, 7]])
  assert.deepEqual(m.world.abandonedBases[0].foundables, [1, 2])
  assert.deepEqual(m.world.abandonedBases[0].cysts, [1, 1])
  assert.equal(m.world.geoscanners[0].state, 'Activated')
  assert.deepEqual(m.world.savedPoiStates, ['Discovered'])
  assert.equal(m.world.wave, 'Calm')
  assert.equal(m.worldTimeSeconds, 12.5)
  assert.deepEqual(m.world.waveTimerActor, {nextTime: 67745.7578125, nextPhase: 3, bPause: false})
  assert.equal(m.world.startingCorporationMaxedOut, true)
  assert.deepEqual(m.world.depletedGatherables, [[-311185, -78184, -813], [6, 6, 0]], 'positions rounded, entries without a position skipped')
  assert.deepEqual(fs.readFileSync(file), before, 'the save must never be written')

  // fog
  const g = fogGrid(m.players[0])
  assert.equal(g.length, 768 * 768)
  assert.equal(g[0], 1); assert.equal(g[127 * 768 + 127], 1); assert.equal(g[128], 0); assert.equal(g[128 * 768], 0)
  assert.equal(fogShare(g), (128 * 128) / (768 * 768))
  assert.equal(fogShare(fogGrid(m.players[1])), 0)
  assert.equal(fogShare(new Uint8Array(0)), 0)

  // Two wrecks of the same model can have different inventory slots and amounts.
  const withWrecks = structuredClone(sample)
  const wrecks = withWrecks.itemData.Mass.entities
  for (const [id,x,tier,amount] of [['drone-a',50,1,1],['drone-b',60,4,2]]) {
    wrecks[id] = {
      spawnData: {entityConfigDataPath:'/Game/Chimera/Items/Foundable/DA_Foundable_Drone_D.DA_Foundable_Drone_D',transform:{translation:{x,y:200}}},
      fragmentValues:[`CrInventoryFragment(MainInventoryContainer=(Items=((Item=(ItemDataBase="/Game/Chimera/Items/I_DataItemDrone_T${tier}.I_DataItemDrone_T${tier}_C",Count=${amount})))))`],
    }
  }
  fs.writeFileSync(file,pack(withWrecks))
  const field = await readSave(file)
  assert.deepEqual(field.buildings.slice(-2).map(([,x,y,i]) => [x,y,field.loot[i].items]),
    [[50,200,[['I_DataItemDrone_T1',1]]],[60,200,[['I_DataItemDrone_T4',2]]]])

  // Inside of the Forgotten Engine only, a row keeps its height: it tells the floor.
  assert.deepEqual(m.indoor, {})
  const within = structuredClone(sample)
  within.itemData.Mass.entities.inside = {spawnData: {entityConfigDataPath: '/Game/X/DA_Foundable_Lootbox.DA_Foundable_Lootbox', transform: {translation: {x: 9546.6, y: 437413.5, z: 4994.6}}}}
  fs.writeFileSync(file,pack(within))
  const rx = await readSave(file)
  assert.deepEqual(rx.indoor, {[rx.buildings.length - 1]: 4995})

  // savePath
  fs.writeFileSync(path.join(dir, 'DSSettings.txt'), JSON.stringify({SessionName: 'S', SaveGameName: 'AutoSave0.sav'}))
  assert.equal(savePath(dir), path.join(dir, 'StarRupture/Saved/SaveGames/S/AutoSave0.sav'))
  fs.writeFileSync(path.join(dir, 'DSSettings.txt'), '{}')
  assert.throws(() => savePath(dir), /SessionName/)
  assert.throws(() => savePath(path.join(dir, 'nope')), /DSSettings/)

  // errors
  await assert.rejects(readSave(path.join(dir, 'missing.sav')), /Cannot read the save file/)
  fs.writeFileSync(file, Buffer.from('xx'))
  await assert.rejects(readSave(file), /too short/)
  fs.writeFileSync(file, Buffer.from('abcdefghijkl'))
  await assert.rejects(readSave(file), /not readable/)
  fs.writeFileSync(file, pack({other: 1}))
  await assert.rejects(readSave(file), /unexpected structure/)
  assert.throws(() => fogGrid({fog: [Buffer.from([0x0F, 1, 0, 0]).toString('base64')]}), /corrupt/)

  // a file that keeps changing is refused
  const orig = fs.promises.stat; let k = 0
  fs.promises.stat = async f => { const s = await orig(f); k++; return k % 2 === 0 ? {size: s.size + 1, mtimeMs: s.mtimeMs} : s }
  fs.writeFileSync(file, pack(sample))
  try { await assert.rejects(readSave(file), /kept changing/) } finally { fs.promises.stat = orig }
  // a change on the first try, then stable: succeeds
  k = 0; let flip = 0
  fs.promises.stat = async f => { const s = await orig(f); flip++; return flip === 2 ? {size: s.size + 1, mtimeMs: s.mtimeMs} : s }
  try { assert.equal((await readSave(file)).players.length, 2) } finally { fs.promises.stat = orig }

  fs.rmSync(dir, {recursive: true})
  console.log('save.test.cjs: all tests passed')
})().catch(e => { console.error(e); process.exit(1) })
