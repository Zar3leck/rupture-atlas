'use strict'
// Markers of the map of the game (buildings, things found) and level of the radiation, as the game sends them to every player.
const {mapMarkers, MAP_HELPER, MAP_FIELDS} = require('../character-map-live.cjs')

// ctx: control, now, every, game; scope: the running world, or null.
function createMap({control, now, every, game, scope}) {
  const {soft, getall} = control
  let mapData = null, mapAt = 0
  async function maybeMap() {
    if (!scope() || !control.log || !(game().players > 0) || now() < mapAt) return
    mapAt = now() + every(30000)
    const [buildingField, foundableField, radiationField] = MAP_FIELDS
    const field = async name => (await soft(() => getall(MAP_HELPER, name)))?.[0]
    const buildings = mapMarkers(await field(buildingField), 'buildings')
    const foundables = mapMarkers(await field(foundableField), 'foundables')
    const level = await field(radiationField)
    const radiation = level && Number.isFinite(Number(level)) ? Number(level) : null
    mapData = {buildings, foundables, radiation}
  }
  return {
    tick: maybeMap,
    reset() { mapData = null; mapAt = 0 },
    again() { mapAt = 0 },
    view: () => (now() <= mapAt + every(30000) ? mapData : null),
  }
}

module.exports = {createMap}
