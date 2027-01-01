'use strict'
const assert = require('node:assert/strict'), http = require('node:http')
const {createLive} = require('../../web/server/live.cjs')

// Fake control service. `behaviour` decides each answer; null means a game error.
function fake(handler) {
  const calls = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', c => body += c)
    req.on('end', () => {
      const b = JSON.parse(body); calls.push({url: req.url, ...b})
      const r = handler(req.url, b)
      if (r === 'hang') return
      if (r === null || r === undefined) { res.statusCode = 400; return res.end('{}') }
      if (r === 'garbage') return res.end('<html>')
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(r))
    })
  })
  return new Promise(ok => server.listen(0, '127.0.0.1', () => ok({server, calls, port: server.address().port})))
}
const loc = (x, y, z = 0) => ({ReturnValue: {X: x, Y: y, Z: z}})

let dilation = 1
const game = (url, b) => {
  const f = b.functionName, o = b.objectPath, p = b.propertyName
  if (f === 'GetGameState') return {ReturnValue: 'GS_1'}
  if (p === 'PlayerArray') return {PlayerArray: ['PS_1', 'PS_2', 'PS_3']}
  if (f === 'GetAllActorsOfClass') return {OutActors: ['POI_1', 'POI_2']}
  if (f === 'K2_GetActorLocation') return o === 'POI_1' ? loc(100.4, 200.6) : o === 'PAWN_1' ? loc(1.2, 2.2, 3.7) : o === 'POI_2' ? loc(-5, -6) : null
  if (f === 'K2_GetActorRotation') return o === 'PAWN_1' ? {ReturnValue: {Pitch: 1, Yaw: 90, Roll: 0}} : null
  if (f === 'GetPointOfInterestType') return {ReturnValue: o === 'POI_1' ? 'Base' : 'Cave'}
  if (f === 'GetPointOfInterestState') return {ReturnValue: 'Discovered'}
  if (p === 'DiscoveredPointOfInterestName') return {DiscoveredPointOfInterestName: 'Name of ' + o}
  if (p === 'DiscoveredPointOfInterestDetails') return {DiscoveredPointOfInterestDetails: 'Details'}
  if (f === 'GetPawn') return o === 'PS_1' ? {ReturnValue: 'PAWN_1'} : o === 'PS_2' ? {ReturnValue: 'PAWN_2'} : {ReturnValue: 'None'}
  if (f === 'GetProfession') return o === 'PAWN_1' ? {ReturnValue: 'Profession::Builder'} : null
  // As on build 27247824: the name comes from GetPlayerName, PlayerNamePrivate is only a fallback.
  if (f === 'GetPlayerName') return o === 'PS_1' ? {ReturnValue: 'Alpha'} : null
  if (p === 'PlayerNamePrivate') return o === 'PS_2' ? {PlayerNamePrivate: 'Beta'} : null
  if (f === 'GetUniqueNetIdAsString') return o === 'PS_1' ? {ReturnValue: '76561198000000001'} : o === 'PS_2' ? {ReturnValue: 'not-an-id'} : null
  if (f === 'GetGlobalTimeDilation') return {ReturnValue: dilation}
  return null
}

;(async () => {
  const f = await fake(game)
  const live = createLive({port: () => f.port})

  const c = await live.playerCount()
  assert.deepEqual(c, {available: true, count: 3})

  const pl = await live.players()
  assert.equal(pl.available, true)
  assert.deepEqual(pl.players[0], {name: 'Alpha', id: '76561198000000001', position: {x: 1, y: 2, z: 4}, rotation: {pitch: 1, yaw: 90, roll: 0}, pawn: 'PAWN_1', profession: 'Builder', state: 'PS_1'})
  // PAWN_2 answers nothing for the position, and its identifier is not 17 digits: unreadable fields are null
  assert.deepEqual(pl.players[1], {name: 'Beta', id: null, position: null, rotation: null, pawn: 'PAWN_2', profession: null, state: 'PS_2'})
  assert.deepEqual(pl.players[2], {name: null, id: null, position: null, rotation: null, pawn: null, profession: null, state: 'PS_3'})

  assert.deepEqual(await live.time(), {available: true, paused: false, dilation: 1})
  dilation = 0.0001
  assert.deepEqual(await live.time(), {available: true, paused: true, dilation: 0.0001})

  // The snapshot never reads the game: without a cycle the places are "loading".
  const n = f.calls.length
  assert.deepEqual(await live.pointsOfInterest(), {available: false, loading: true, pois: []})
  assert.equal(f.calls.length, n, 'pointsOfInterest() makes no call')

  const w = await live.wave()
  assert.equal(w.available, false); assert.equal(w.wave, null)
  f.server.close()

  // game errors, garbage, no game, timeout: always "unavailable", never an exception
  const f3 = await fake(() => null)
  const bad = createLive({port: f3.port})
  for (const r of [await bad.playerCount(), await bad.players()]) { assert.equal(r.available, false); assert.equal(typeof r.error, 'string') }
  f3.server.close()
  const f4 = await fake(() => 'garbage')
  const g4 = await createLive({port: f4.port}).playerCount()
  assert.deepEqual(g4, {available: false, error: 'The game sent an unreadable answer'})
  f4.server.close()
  const f5 = await fake(() => 'hang')
  const slow = await createLive({port: f5.port, timeout: 200}).playerCount()
  assert.equal(slow.available, false)
  f5.server.close(); f5.server.closeAllConnections()
  const closed = await createLive({port: f5.port}).players()
  assert.equal(closed.available, false)
  console.log('live.test.cjs: all tests passed')
})().catch(e => { console.error(e); process.exit(1) })
