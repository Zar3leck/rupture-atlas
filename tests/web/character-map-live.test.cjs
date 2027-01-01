'use strict'

const assert = require('node:assert/strict')
const {character, currentAttribute, deathSpot, hotbar, mapMarkers} = require('../../web/server/character-map-live.cjs')

const empty = () => ({SlotType: 'Empty', Object: 'None'})
const bars = [{SlotsArray: Array.from({length: 10}, empty)}, {SlotsArray: [
  {SlotType: 'Weapon', WeaponSlot: {SlotNumber: 8}}, {SlotType: 'Object', Object: '/Game/Test/BD_Box.BD_Box'},
  ...Array.from({length: 8}, empty),
]}]
assert.deepEqual(hotbar(bars, 1).slice(0, 3), [{weapon: 8}, {object: 'BD_Box'}, null])
assert.equal(hotbar(bars, 2), undefined)
assert.equal(hotbar([{SlotsArray: [...bars[0].SlotsArray.slice(1), {}]}], 0), undefined)
assert.equal(deathSpot('(Rotation=(X=0,Y=0),Translation=(X=0,Y=0,Z=0))'), null)
assert.deepEqual(deathSpot('(Translation=(X=-20.8,Y=7.6,Z=-1))'), {x: -21, y: 8})
assert.equal(deathSpot('None'), undefined)
assert.equal(currentAttribute('(BaseValue=5.0,CurrentValue=0.25)'), 0.25)
assert.equal(currentAttribute('(BaseValue=5.0,CurrentValue=0.0)'), 0)
assert.equal(currentAttribute('(BaseValue=5.0)'), null)

assert.deepEqual(mapMarkers('(BuildingsMarkerData=((BuildingHandle=(Index=1,SerialNumber=1),Location=(X=-200.0,Y=30.0),BuildingUniqueName="BaseCore",ReplicationID=1)))', 'buildings'),
  [{x: -200, y: 30, type: 'BaseCore', handle: '1:1'}])
assert.deepEqual(mapMarkers('(FoundableMarkerData=((FoundableHandle=(Index=7),Location=(X=40,Y=0),FoundableType=Drone),(FoundableHandle=(Index=8),Location=(X=0,Y=10),FoundableType=Container)))', 'foundables'),
  [{x: 40, y: 0, type: 'Drone'}])
assert.deepEqual(mapMarkers('(FoundableMarkerData=,Owner="Test")', 'foundables'), [])
// A real line: a localized name between the place and the type. Only a base core keeps its handle.
assert.deepEqual(mapMarkers('(BuildingsMarkerData=((BuildingHandle=(Index=9648,SerialNumber=1),Location=(X=-230900.000000,Y=-9900.000000),BuildingName=LOCTABLE("/Game/Chimera/Localization/StringTables/Buildings.Buildings", "BaseCore_name"),BuildingUniqueName="BaseCore",BuildingType=Habitat,ReplicationID=18,ReplicationKey=0),(BuildingHandle=(Index=7,SerialNumber=2),Location=(X=1,Y=2),BuildingUniqueName="Habitat",ReplicationID=19)))', 'buildings'),
  [{x: -230900, y: -9900, type: 'BaseCore', handle: '9648:1'}, {x: 1, y: 2, type: 'Habitat'}])
assert.equal(mapMarkers('(FoundableMarkerData=((FoundableHandle=(Index=7),Location=(X=40),FoundableType=Drone)))', 'foundables'), null)

;(async () => {
  const methods = {GetHealthValue: 0, GetMaxHealthValue: 125, GetCurrentEnergy: 80, GetHeat: 0, GetController: 'controller',
    GetEquippedWeaponItemDataBase: '/ChimeraUnarmed/I_UnarmedDataItem.Default__I_UnarmedDataItem_C', GetEquippedWeaponItemSlot: {SlotNumber: 8}}
  const data = await character('pawn', {
    call: async (target, method) => {
      assert.equal(target, 'pawn')
      if (!(method in methods)) throw Error('unavailable')
      return {ReturnValue: methods[method]}
    },
    read: async (target, property) => {
      assert.equal(target, 'controller')
      return {[property]: property === 'Hotbars' ? bars : 1}
    },
    getall: async (cls, field, target) => {
      assert.deepEqual([cls, field, target], ['CrCharacterPlayerBase', 'LastDeathTransform', 'pawn'])
      return ['(Translation=(X=0,Y=0,Z=0))']
    },
    soft: async fn => { try { return await fn() } catch { return null } },
  })
  assert.deepEqual(data, {vitals: {health: [0, 125], energy: [80], heat: [0]}, activeWeapon: {id: 'I_UnarmedDataItem', slot: 8}, hotbar: hotbar(bars, 1), death: null})
})().catch(err => { console.error(err); process.exitCode = 1 })
