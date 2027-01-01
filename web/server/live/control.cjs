'use strict'
// The control service of the game (127.0.0.1 only): single calls, one at a time, and the fixed console reads.
//
// FORBIDDEN: never use the /remote/batch route of the control service, in this code or in the
// tests of the real code. A grouped request of 1,205 calls froze the game for 73 s and then
// crashed it (assertion Pair != nullptr in FWebRemoteControlModule::HandleBatchRequest,
// 14 December 2026). Only single calls (/remote/object/call and /remote/object/property),
// one at a time, never in parallel, are safe; each takes about 60 ms. put() below refuses
// every other path.
const fs = require('node:fs')
const {HAZARDS, MAXIMA, MAP_HELPER, MAP_FIELDS, DEATH_CLASS, DEATH_FIELD} = require('../character-map-live.cjs')
const WORLD = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain'
const ALLOWED_PATHS = new Set(['/remote/object/call', '/remote/object/property'])
// The only console commands ever sent (getall, read-only): written here, never built from a text that comes from outside.
const HELPER = 'CrBaseCoreReplicationHelper'
const CORPORATIONS = 'CrCorporationsOwner'
// State of every place in one command: one call of about 70 ms instead of 241.
const POI_CLASS = 'CrPointOfInterestMarkerActor', POI_STATE = 'PointOfInterestState'
// Geo Scanners: state, place, charge and groups of enemies of all of them in one command.
const ANTENNAS = 'CrAntennasOwner', ANTENNA_FIELD = 'AntennaContainer'
// Abandoned bases, what was searched in each; gatherables depleted for good, by their place (found.cjs).
const BASES = 'CrAbandonBaseInfoReplicator', BASES_FIELD = 'AbandonBaseDataContainer'
const DEPLETED = 'CrGatherableSpawnersRepActor', DEPLETED_FIELD = 'RepPermanentDepletedGatherables'
// Recipes of the game (recipes.cjs): time, product, ingredients, machine.
const RECIPE_READS = ['CrItemRecipeData BuildTime', 'CrItemRecipeData OutputItem', 'CrItemRecipeData NeededResources', 'CrCraftingReverseLookupAsset RecipeToBuildingData']
const GETALL = new Set([...RECIPE_READS, ANTENNAS + ' ' + ANTENNA_FIELD, BASES + ' ' + BASES_FIELD, DEPLETED + ' ' + DEPLETED_FIELD, HELPER + ' BaseCoreAwaitingForBaseAttackAfterUpgrade', HELPER + ' CurrentBaseCoreBaseAttackTarget',
  HELPER + ' HUDAlienActivityType', HELPER + ' HUDAlienActivityCoreIntegrity', HELPER + ' HUDAlienActivityAlienSignature',
  HELPER + ' BaseCoreDataContainer', 'BaseSiteAttackSubsystem MovingTowardsBaseActor',
  'CrMassAlienObeliskClientBubbleInfo AlienObeliskSerializer', // the monoliths near the players, during an attack (base-attack.cjs)
  CORPORATIONS + ' DataPoints', CORPORATIONS + ' CorporationsContainer', DEATH_CLASS + ' ' + DEATH_FIELD,
  ...MAP_FIELDS.map(field => MAP_HELPER + ' ' + field),
  POI_CLASS + ' ' + POI_STATE,
  ...Object.values(HAZARDS).map(name => 'Cr' + name + 'AttributeSet Current' + name),
  ...Object.values(MAXIMA).map(name => 'Cr' + name + 'AttributeSet Max' + name)])
const r1 = v => Math.round(v)
const none = v => v === undefined || v === null || v === 'None' || v === ''
const sleep = ms => new Promise(r => setTimeout(r, ms))
const stripEnum = v => (typeof v === 'string' && v && v !== 'None' ? v.replace(/^.*::/, '') : null)

/** options: port (a number, or a function: it follows the port of the game), fetchImpl, timeout, gameLogFile (answers of the console reads), getallStepMs, getallTries. */
function createControl({port = 7777, fetchImpl, timeout = 8000, gameLogFile = null, getallStepMs = 100, getallTries = 25} = {}) {
  const doFetch = fetchImpl || fetch
  const base = () => 'http://127.0.0.1:' + (typeof port === 'function' ? port() : port)

  async function put(p, body) {
    if (!ALLOWED_PATHS.has(p)) throw Error('Refused: only single control calls are allowed')
    const answer = await doFetch(base() + p, {method: 'PUT', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(body), signal: AbortSignal.timeout(timeout)})
    const text = await answer.text()
    if (!answer.ok) throw Error('The game refused the request (' + answer.status + ')')
    try { return text ? JSON.parse(text) : {} } catch { throw Error('The game sent an unreadable answer') }
  }
  let pending = Promise.resolve()
  function single(route, body) {
    const request = pending.then(() => put(route, body))
    pending = request.catch(() => {})
    return request
  }
  const call = (objectPath, functionName, parameters = {}) => single('/remote/object/call', {objectPath, functionName, parameters})
  const read = (objectPath, propertyName) => single('/remote/object/property', {objectPath, access: 'READ_ACCESS', propertyName})
  // Optional reads: any failure gives null.
  const soft = async fn => { try { return await fn() } catch { return null } }

  function logFrom(from) {
    const size = fs.statSync(gameLogFile).size
    const start = size < from ? 0 : from, len = Math.min(size - start, 1 << 20)
    if (len <= 0) return ''
    const b = Buffer.alloc(len), fd = fs.openSync(gameLogFile, 'r')
    try { fs.readSync(fd, b, 0, len, start) } finally { fs.closeSync(fd) }
    return b.toString('utf8')
  }
  // The same command sent twice at once (the cycle, and a gauge read again after a change) writes the same lines twice, and nothing tells
  // the two answers apart: the second one waits for the first. It is not given the first answer, which may be older than the change it
  // was asked for. Different commands never wait for each other: a queue for all of them slowed the cycle down too much.
  const asked = new Map() // command -> end of its last reading asked for
  function alone(command, fn) {
    const run = (asked.get(command) || Promise.resolve()).then(fn), end = run.catch(() => {}).then(() => { if (asked.get(command) === end) asked.delete(command) })
    asked.set(command, end)
    return run
  }
  // The engine command getall reads the state the game sends to every player; its answer is written in the game log only (never in
  // the container log). It needs the console commands of the control service (SR_CONTROL_CONSOLE=On).
  // getall Class Property: the values of the objects found, as the engine writes them ([] when there is none).
  const getall = (cls, prop, objectPath) => alone(cls + ' ' + prop, () => readLines(cls, prop, objectPath))
  async function readLines(cls, prop, objectPath) {
    const command = cls + ' ' + prop
    if (!GETALL.has(command)) throw Error('Refused: this console command is not one of the fixed reads')
    const from = fs.statSync(gameLogFile).size
    await call('/Script/Engine.Default__KismetSystemLibrary', 'ExecuteConsoleCommand', {WorldContextObject: WORLD, Command: 'getall ' + command})
    const mark = '.' + prop + ' ='
    const tries = Array.isArray(objectPath) ? Math.min(5, getallTries) : getallTries
    for (let i = 0; i < tries; i++) {
      await sleep(getallStepMs)
      const text = logFrom(from)
      // A RegExp names the object by its own line: getall prints the class of the instance (a blueprint such as
      // BP_EngineControlStation_Sequencer_C), not the native class asked for.
      const lines = text.split('\n').slice(0, -1).filter(l => l.includes(mark) && (objectPath instanceof RegExp ? objectPath.test(l)
        : Array.isArray(objectPath) || !objectPath ? l.includes(' ' + cls + ' ') : l.includes(' ' + objectPath + mark)))
      if (lines.length) {
        const owned = Array.isArray(objectPath)
          ? lines.filter(l => objectPath.some(owner => owner && l.includes(' ' + owner + '.')))
          : lines
        return owned.map(l => l.slice(l.indexOf(mark) + mark.length).replace(/\r$/, '').trim())
      }
      if (/No objects found/i.test(text)) return []
    }
    throw Error('The game did not answer the console command (console commands off?)')
  }
  // The same command for a list of objects or an array of values: the whole text, once the game has finished writing it (the answer of
  // getall above stops at the first lines it finds).
  const getallText = (cls, prop) => alone(cls + ' ' + prop, () => readText(cls, prop))
  async function readText(cls, prop) {
    const command = cls + ' ' + prop
    if (!GETALL.has(command)) throw Error('Refused: this console command is not one of the fixed reads')
    const from = fs.statSync(gameLogFile).size
    await call('/Script/Engine.Default__KismetSystemLibrary', 'ExecuteConsoleCommand', {WorldContextObject: WORLD, Command: 'getall ' + command})
    let last = ''
    for (let i = 0; i < getallTries; i++) {
      await sleep(getallStepMs)
      const text = logFrom(from)
      if (text.includes('.' + prop + ' =') && text === last) return text
      last = text
    }
    throw Error('The game did not finish its answer to the console command')
  }
  async function pausedNow() {
    try {
      const d = (await call('/Script/Engine.Default__GameplayStatics', 'GetGlobalTimeDilation', {WorldContextObject: WORLD})).ReturnValue
      return typeof d === 'number' && d < 0.01
    } catch { return true }
  }

  return {call, read, soft, getall, getallText, logFrom, pausedNow, log: gameLogFile, stepMs: getallStepMs, tries: getallTries}
}

module.exports = {RECIPE_READS, createControl, WORLD, HELPER, CORPORATIONS, ANTENNAS, ANTENNA_FIELD, BASES, BASES_FIELD, DEPLETED, DEPLETED_FIELD, POI_CLASS, POI_STATE, r1, none, sleep, stripEnum}
