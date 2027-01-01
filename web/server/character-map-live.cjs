'use strict'

const VITALS = {
  health: 'GetHealthValue', shield: 'GetShield', energy: 'GetCurrentEnergy',
  hydration: 'GetHydration', calories: 'GetCalories', heat: 'GetHeat',
}
// Attribute sets of the character, read as CurrentX (BaseValue/CurrentValue): infection added on 16 December 2026 (it stayed at the save).
const HAZARDS = {toxicity: 'Toxicity', radiation: 'Radiation', corrosion: 'Corrosion', infection: 'Infection'}
// Attribute sets whose MaxX is read the same way (live/maxima.cjs).
const MAXIMA = {shield: 'Shield', calories: 'Calories', hydration: 'Hydration'}
const MAP_HELPER = 'CrMapMenuDataReplicationHelper'
const MAP_FIELDS = ['BuildingsMarkerDataContainer', 'FoundableMarkerDataContainer', 'CurrentRadiationLevelReplicated']
const DEATH_CLASS = 'CrCharacterPlayerBase'
const DEATH_FIELD = 'LastDeathTransform'

function asset(value) {
  if (typeof value !== 'string') return null
  const m = /(?:^|\.)(?:Default__)?((?:I_|BD_|BP_)[\w]+?)(?:_C)?$/.exec(value.replace(/['"]$/, ''))
  return m ? m[1] : null
}
const finite = value => typeof value === 'number' && Number.isFinite(value)
const roundVital = value => Math.round(value * 100) / 100
const slot = n => Number.isInteger(n) && n >= 0 && n <= 255
function hotbar(bars, index) {
  const cells = Number.isInteger(index) && index >= 0 && Array.isArray(bars) ? bars[index]?.SlotsArray : null
  if (!Array.isArray(cells) || cells.length !== 10) return undefined
  const bar = cells.map(cell => {
    const type = typeof cell?.SlotType === 'string' ? cell.SlotType.split('::').pop() : ''
    if (type === 'Empty') return null
    if (type === 'Weapon') return slot(cell.WeaponSlot?.SlotNumber) ? {weapon: cell.WeaponSlot.SlotNumber} : undefined
    const id = type && asset(cell.Object)
    return id ? {object: id} : undefined
  })
  return bar.includes(undefined) ? undefined : bar
}

const number = '([-+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][-+]?\\d+)?)'
function xy(text, field) {
  const m = new RegExp('(?:^|[,(])' + field + '=\\(X=' + number + ',Y=' + number + '(?=[,)])').exec(text || '')
  if (!m) return undefined
  const x = Number(m[1]), y = Number(m[2])
  if (!finite(x) || !finite(y)) return undefined
  return {x: Math.round(x), y: Math.round(y)}
}
function deathSpot(line) {
  const point = xy(line, 'Translation')
  if (point) return point.x || point.y ? point : null
  return undefined
}
function currentAttribute(line) {
  const m = new RegExp('(?:^|[,(])CurrentValue=' + number + '(?=[,)]|$)').exec(line || '')
  return m && finite(Number(m[1])) ? Number(m[1]) : null
}

async function hazard(key, pawn, playerState, {getall, soft}) {
  const name = HAZARDS[key]
  const lines = await soft(() => getall('Cr' + name + 'AttributeSet', 'Current' + name, [pawn, playerState]))
  return lines?.length === 1 ? currentAttribute(lines[0]) : null
}
// One gauge now, by the same reading as the cycle below: null when the game does not give it (vitals-live.cjs).
async function gauge(key, pawn, playerState, readers) {
  const value = Object.hasOwn(HAZARDS, key) ? await hazard(key, pawn, playerState, readers)
    : Object.hasOwn(VITALS, key) ? await readers.soft(async () => (await readers.call(pawn, VITALS[key])).ReturnValue) : null
  return finite(value) ? roundVital(value) : null
}
async function character(pawn, {call, read, getall, soft}, light = false) {
  const data = {}
  const get = name => soft(async () => (await call(pawn, name)).ReturnValue)
  const vitals = {}
  for (const [key, name] of Object.entries(VITALS)) {
    const value = await get(name)
    if (finite(value)) vitals[key] = [roundVital(value)]
  }
  if (vitals.health) {
    const max = await get('GetMaxHealthValue')
    if (finite(max) && max > 0) vitals.health.push(max)
  }
  if (Object.keys(vitals).length) data.vitals = vitals
  if (light) return data  // gauges alone: what the other players may see
  const equipped = await get('GetEquippedWeaponItemDataBase')
  const id = asset(equipped)
  if (id || equipped === 'None') {
    const equippedSlot = id ? await get('GetEquippedWeaponItemSlot') : null
    data.activeWeapon = id ? {id, slot: slot(equippedSlot?.SlotNumber) ? equippedSlot.SlotNumber : null} : null
  }
  const controller = await get('GetController')
  if (typeof controller === 'string' && controller !== 'None') {
    const bars = await soft(async () => (await read(controller, 'Hotbars')).Hotbars)
    if (Array.isArray(bars)) {
      const current = await soft(async () => (await read(controller, 'CurrentHotbarIndex')).CurrentHotbarIndex)
      const bar = hotbar(bars, current)
      if (bar) data.hotbar = bar
    }
  }
  const lines = await soft(() => getall(DEATH_CLASS, DEATH_FIELD, pawn))
  const death = deathSpot(lines?.[0])
  if (death !== undefined) data.death = death
  return data
}

// These are the game's map markers. They describe a location and a type, not loot or machine state.
function mapMarkers(line, kind) {
  if (typeof line !== 'string') return null
  const isBuilding = kind === 'buildings'
  const handle = isBuilding ? 'BuildingHandle' : 'FoundableHandle'
  if (!line.includes(handle + '=')) return /^\((?:Buildings|Foundable)MarkerData=(?:\(\))?,Owner=/.test(line) ? [] : null
  const list = []
  for (const row of line.split(new RegExp('(?=\\(' + handle + '=)')).filter(field => field.startsWith('(' + handle + '='))) {
    const point = xy(row, 'Location')
    const type = (isBuilding ? /,BuildingUniqueName="([\w]+)"/ : /,FoundableType=([\w]+)(?=[,)])/).exec(row)?.[1]
    if (!point || !type) return null
    if (!isBuilding && !['Drone', 'DeadBody'].includes(type)) continue
    // The base cores keep their handle: it links the marker (place) to the list of cores (level, loss).
    const h = type === 'BaseCore' ? /BuildingHandle=\(Index=(\d+),SerialNumber=(\d+)\)/.exec(row) : null
    list.push({...point, type, ...(h ? {handle: h[1] + ':' + h[2]} : {})})
  }
  return list
}

module.exports = {character, gauge, currentAttribute, deathSpot, hotbar, mapMarkers, HAZARDS, MAXIMA, MAP_HELPER, MAP_FIELDS, DEATH_CLASS, DEATH_FIELD}
