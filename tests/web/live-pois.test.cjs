'use strict'
// Background reading of the points of interest with a slow fake control service (simulated delay).
const assert = require('node:assert/strict'), http = require('node:http'), fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const {createLive} = require('../../web/server/live.cjs')

const DELAY = 3
const POS = [[100, 200], [-5, -6], [3000, 4000], [7, 8], [9, 10], [11, 12]]
function fake() {
  const st = {calls: [], urls: new Set(), active: 0, maxActive: 0, states: POS.map(() => 'Hidden'), wave: {stage: 'None', substage: 'None'}, generation: 'A', dilation: 1, failing: false, positions: POS}
  const server = http.createServer((req, res) => {
    st.urls.add(req.url)
    let body = ''
    req.on('data', c => body += c)
    req.on('end', () => {
      st.active += 1; st.maxActive = Math.max(st.maxActive, st.active)
      const b = JSON.parse(body); st.calls.push(b)
      // Slow for the first start only, where the delay matters; at once afterwards (22 December 2026: 12 s of waiting less).
      ;(st.fast ? fn => setImmediate(fn) : fn => setTimeout(fn, DELAY))(() => {
        st.active -= 1
        const f = b.functionName, o = b.objectPath || '', p = b.propertyName
        const idx = Number(o.split('_').pop())
        let r = null
        if (st.failing) r = null
        else if (f === 'GetWorldSubsystem') r = {ReturnValue: 'WAVE_SUB_' + st.generation}
        else if (o.startsWith('WAVE_SUB') && f === 'GetCurrentStage') { r = {ReturnValue: st.wave.stage}; if (st.next) { st.wave = st.next; st.next = null } }
        else if (o.startsWith('WAVE_SUB') && f === 'GetCurrentStageProgress') r = {ReturnValue: st.wave.progress ?? 0.5}
        else if (o.startsWith('WAVE_SUB') && f === 'GetTimeSinceLastWaveStarted') r = {ReturnValue: 1234.5}
        else if (o.startsWith('WAVE_SUB') && f === 'GetCurrentWaveTypeName') r = {ReturnValue: 'hot'}
        else if (o.startsWith('WAVE_SUB') && f === 'IsWavePaused') r = {ReturnValue: st.wave.paused === true}
        else if (o.startsWith('WAVE_SUB') && f === 'IsWaveInProgress') r = st.noProgress ? null : {ReturnValue: st.wave.stage !== 'None'}
        else if (o.startsWith('WAVE_SUB') && p === 'CurrentFadeoutSubstage') r = {CurrentFadeoutSubstage: 'EEnviroWaveFadeoutSubstage::' + st.wave.substage}
        else if (o.startsWith('WAVE_SUB') && /^Current(PreWave|Growback)Substage$/.test(p)) r = {[p]: st.wave.substage || 'None'}
        else if (o.startsWith('BP_BaseCore_C_') && f === 'K2_GetActorLocation') r = {ReturnValue: {X: idx * 1000 + 0.4, Y: -idx * 1000, Z: 0}}
        else if (o.startsWith('BP_BaseCore_C_') && f === 'GetCurrentInfection') r = st.coreInf && idx in st.coreInf ? {ReturnValue: st.coreInf[idx]} : null
        else if (o.startsWith('BP_BaseCore_C_') && f === 'GetCurrentTemperature') r = st.coreHeat && idx in st.coreHeat ? {ReturnValue: st.coreHeat[idx]} : null
        else if (f === 'GetAllActorsOfClass' && /CrBuildingActorBase/.test(String((b.parameters || {}).ActorClass))) r = {OutActors: ['BP_Wall_C_1', ...Object.keys(st.coreInf || {}).map(k => 'BP_BaseCore_C_' + k)]}
        else if (f === 'GetAllActorsOfClass') r = {OutActors: st.positions.map((_, i) => `POI_${st.generation}_${i}`)}
        else if (f === 'K2_GetActorLocation') r = {ReturnValue: {X: st.positions[idx][0] + 0.3, Y: st.positions[idx][1], Z: 0}}
        else if (f === 'GetPointOfInterestType') r = {ReturnValue: idx % 2 ? 'Cave' : 'Base'}
        else if (f === 'GetPointOfInterestState') r = {ReturnValue: st.states[idx]}
        else if (p === 'DiscoveredPointOfInterestName') r = {DiscoveredPointOfInterestName: 'Place ' + idx}
        else if (p === 'DiscoveredPointOfInterestDetails') r = {DiscoveredPointOfInterestDetails: 'Details ' + idx}
        else if (f === 'GetGlobalTimeDilation') r = {ReturnValue: st.dilation}
        else if (f === 'GetTimeSeconds' && !st.noWorldTime) r = {ReturnValue: 67609.18}
        if (r === null) { res.statusCode = 400; return res.end('{}') }
        res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(r))
      })
    })
  })
  return new Promise(ok => server.listen(0, '127.0.0.1', () => ok({server, st, port: server.address().port})))
}
const count = (st, fn) => st.calls.filter(c => c.functionName === fn).length
const countProp = (st, pr) => st.calls.filter(c => c.propertyName === pr).length

;(async () => {
  const f = await fake(), st = f.st
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-live-'))
  const cacheFile = path.join(dir, 'Web', 'cache', 'pois.json')
  const game = {online: true, players: 1, since: 'S1', build: '100'}
  let clock = 1000000
  const opts = {port: f.port, cacheFile, gate: async () => game, now: () => clock, gapMs: 0, waveIntervalMs: 1e12, coresIntervalMs: 1e12, stateIntervalMs: 180000, retryMs: 30000}

  // First start: nothing cached, everything is read in the background, the snapshot answers at once.
  const a = createLive(opts)
  const events = []
  a.onPoisChange(e => events.push(e))
  const cycle = a.tick()
  const t0 = Date.now()
  assert.deepEqual(await a.pointsOfInterest(), {available: false, loading: true, pois: []})
  assert.ok(Date.now() - t0 < 50, 'the snapshot does not wait for the slow game')
  await cycle
  const s1 = await a.pointsOfInterest()
  assert.equal(s1.available, true); assert.equal(s1.loading, false); assert.equal(s1.pois.length, POS.length)
  assert.deepEqual(s1.pois[0], {type: 'Base', name: 'Place 0', details: 'Details 0', x: 100, y: 200, state: 'Hidden'})
  assert.equal(events.length, 1); assert.equal(events[0].full, true)
  assert.equal(st.maxActive, 1, 'never two calls at the same time')
  assert.ok(![...st.urls].some(u => u.includes('batch')), 'no /remote/batch request')
  assert.ok([...st.urls].every(u => u === '/remote/object/call' || u === '/remote/object/property'))
  assert.ok(fs.existsSync(cacheFile), 'fixed fields written on disk')
  if (process.platform !== 'win32') assert.equal(fs.statSync(cacheFile).mode & 0o777, 0o600)
  assert.ok(!fs.readdirSync(path.dirname(cacheFile)).some(x => x.endsWith('.tmp')))
  const onDisk = JSON.parse(fs.readFileSync(cacheFile, 'utf8'))
  assert.equal(onDisk.count, POS.length); assert.ok(!JSON.stringify(onDisk).includes('POI_A'), 'no Unreal object name on disk')
  assert.ok(!JSON.stringify(onDisk).includes('"state"'), 'the state is not cached on disk')

  // Nothing more to read right away; before the interval, no state pass.
  const n1 = st.calls.length
  assert.equal(await a.tick(), false); assert.equal(st.calls.length, n1)
  st.states[1] = 'VisibleDiscovered'
  clock += 60000
  assert.equal(await a.tick(), false); assert.equal(st.calls.length, n1, 'too early: no call at all')

  // Interval elapsed, paused world: only the time is read.
  clock += 130000; st.dilation = 0.0001
  assert.equal(await a.tick(), false)
  assert.equal(st.calls.length, n1 + 1); assert.equal(st.calls[n1].functionName, 'GetGlobalTimeDilation')
  // No player: nothing is read.
  st.dilation = 1; game.players = 0
  const n2 = st.calls.length
  assert.equal(await a.tick(), false); assert.equal(st.calls.length, n2)
  // Players back, running world: one state pass (one call per place), the change is published.
  game.players = 2
  assert.equal(await a.tick(), true)
  assert.equal(count(st, 'GetPointOfInterestState') - POS.length, POS.length)
  assert.equal(events.length, 2); assert.equal(events[1].full, false)
  assert.deepEqual(events[1].changes, [{type: 'Cave', name: 'Place 1', details: 'Details 1', x: -5, y: -6, state: 'VisibleDiscovered'}])
  assert.equal((await a.pointsOfInterest()).pois[1].state, 'VisibleDiscovered')
  // Same states: a pass, but no event.
  clock += 200000
  assert.equal(await a.tick(), true); assert.equal(events.length, 2)

  // Game stopped: nothing is read, the last snapshot stays. A new start remaps the objects (new names)
  // without reading the fixed fields again.
  game.online = false
  const n3 = st.calls.length
  assert.equal(await a.tick(), false); assert.equal(st.calls.length, n3)
  assert.equal((await a.pointsOfInterest()).available, true)
  game.online = true; game.since = 'S2'; st.generation = 'B'; st.states[2] = 'VisibleUnknown'
  const types = count(st, 'GetPointOfInterestType'), names = countProp(st, 'DiscoveredPointOfInterestName')
  assert.equal(await a.tick(), true)
  assert.equal(count(st, 'GetPointOfInterestType'), types); assert.equal(countProp(st, 'DiscoveredPointOfInterestName'), names)
  assert.equal((await a.pointsOfInterest()).pois[2].state, 'VisibleUnknown')
  a.stop()

  // Next process start: the disk cache is reused, the fixed fields are not read again.
  st.calls.length = 0
  st.fast = true
  const b = createLive(opts)
  assert.equal(await b.tick(), true)
  assert.equal(count(st, 'GetPointOfInterestType'), 0); assert.equal(countProp(st, 'DiscoveredPointOfInterestName'), 0)
  assert.equal(count(st, 'K2_GetActorLocation'), POS.length); assert.equal(count(st, 'GetPointOfInterestState'), POS.length)
  assert.equal((await b.pointsOfInterest()).pois[1].state, 'VisibleDiscovered')
  b.stop()

  // Another build: the key changes, everything is read again.
  st.calls.length = 0
  const c = createLive({...opts, gate: async () => ({...game, build: '101'})})
  assert.equal(await c.tick(), true)
  assert.equal(count(st, 'GetPointOfInterestType'), POS.length)
  // Moved places: the key changes too.
  st.calls.length = 0
  st.positions = POS.map(([x, y], i) => (i === 0 ? [x + 50, y] : [x, y]))
  const d = createLive({...opts, gate: async () => ({...game, build: '101'})})
  assert.equal(await d.tick(), true)
  assert.equal(count(st, 'GetPointOfInterestType'), POS.length)
  assert.equal((await d.pointsOfInterest()).pois[0].x, 150)
  // A corrupted cache is ignored.
  fs.writeFileSync(cacheFile, '{not json')
  st.calls.length = 0
  const e = createLive({...opts, gate: async () => ({...game, build: '101'})})
  assert.equal(await e.tick(), true); assert.equal(count(st, 'GetPointOfInterestType'), POS.length)

  // Failing game: no exception, still loading, retried after the delay only.
  const f2 = createLive({...opts, cacheFile: null})
  st.failing = true
  assert.equal(await f2.tick(), false)
  assert.equal((await f2.pointsOfInterest()).loading, true)
  const n4 = st.calls.length
  assert.equal(await f2.tick(), false); assert.equal(st.calls.length, n4, 'backoff after a failure')
  st.failing = false; clock += 31000
  assert.equal(await f2.tick(), true)
  assert.equal((await f2.pointsOfInterest()).available, true)

  // Two cycles never overlap.
  const g2 = createLive({...opts, cacheFile: null, gate: async () => ({...game, since: 'S9'})})
  st.maxActive = 0
  await Promise.all([g2.tick(), g2.tick(), g2.tick()])
  assert.equal(st.maxActive, 1)

  // Fire wave: read-only, a few values, never at the same time as another call, never when frozen or stopped.
  st.wave = {stage: 'Fadeout', substage: 'Burning'}; st.calls.length = 0
  const wgame = {online: true, players: 0, since: 'W1', build: '100'}
  const w = createLive({...opts, cacheFile: null, waveIntervalMs: 10000, gate: async () => wgame})
  assert.deepEqual(await w.wave(), {available: false, error: 'The wave has not been read yet', wave: null})
  await w.tick()
  const w1 = await w.wave()
  assert.equal(w1.available, true)
  assert.deepEqual(w1.wave, {stage: 'Fadeout', substage: 'Burning', progress: 0.5, sinceLast: 1234.5, type: 'hot', paused: false, inProgress: true, pausedOnce: false, pausedWave: null, calmSince: null, worldTime: 67609.18, ageSec: 0})
  assert.equal(count(st, 'GetTimeSeconds'), 1, 'one world time reading per wave reading, no other new call')
  assert.deepEqual(st.calls.find(c => c.functionName === 'GetTimeSeconds').parameters, {WorldContextObject: '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain'})
  assert.equal(count(st, 'IsWavePaused'), 1, 'one reading at the start of the game, with nobody connected')
  clock += 11000
  await w.tick(); assert.equal(count(st, 'IsWavePaused'), 1, 'nobody connected: world frozen, no reading')
  wgame.players = 2
  await w.tick(); assert.equal(count(st, 'IsWavePaused'), 2, 'a player is connected: read every 10 s')
  clock += 5000; await w.tick(); assert.equal(count(st, 'IsWavePaused'), 2, 'not before the interval')
  clock += 6000; st.dilation = 0.0001
  await w.tick(); assert.equal(count(st, 'IsWavePaused'), 2, 'paused world: no wave reading'); st.dilation = 1
  assert.equal((await w.wave()).wave.ageSec, 11)
  const FORBIDDEN = ['StartWave', 'StartWaveCustom', 'ForceWaveStageProgress', 'CancelCurrentWave', 'PauseCurrentWave', 'ResumeCurrentWave']
  assert.ok(!st.calls.some(c => FORBIDDEN.includes(c.functionName)), 'no command that changes the wave is ever called')
  assert.equal(st.maxActive, 1)
  wgame.online = false; await w.tick()
  assert.equal((await w.wave()).available, false, 'game stopped: no wave')
  // The reading is dated between the progress and the world time, not after all the calls: each call takes 100 ms here.
  let tclock = 5000000, measuredAt = 0
  const tw = createLive({...opts, fetchImpl: (u, o) => { if (/GetTimeSeconds/.test(o.body)) measuredAt = tclock; return fetch(u, o) }, cacheFile: null, waveIntervalMs: 10000, now: () => (tclock += 100), gate: async () => ({online: true, players: 0, since: 'TW', build: '100'})})
  await tw.tick()
  const twv = (await tw.wave()).wave
  assert.ok(twv.ageSec > 0 && Math.abs(tclock - twv.ageSec * 1000 - measuredAt) <= 200, `age counted from the measure, to the tenth of a second: ${twv.ageSec} (measured ${(tclock - measuredAt) / 1000} s ago)`)
  assert.equal(Math.round(twv.ageSec * 10), twv.ageSec * 10)
  // Without world time (the call fails) the rest of the reading still works
  st.noWorldTime = true
  const nt = createLive({...opts, cacheFile: null, waveIntervalMs: 10000, gate: async () => ({online: true, players: 0, since: 'NT', build: '100'})})
  await nt.tick()
  const ntw = (await nt.wave()).wave
  assert.equal(ntw.stage, 'Fadeout'); assert.equal(ntw.worldTime, null)
  st.noWorldTime = false

  // A paused wave is read more often, and until its explosion; the fact that it was paused is kept until the next one.
  {
    const pg = {online: true, players: 1, since: 'P1', build: '100'}
    st.wave = {stage: 'PreWave', substage: null, progress: 0.2}
    const pw = createLive({...opts, cacheFile: null, waveIntervalMs: 10000, gate: async () => pg})
    const seen = async ms => { clock += ms; const n = count(st, 'IsWavePaused'); await pw.tick(); return count(st, 'IsWavePaused') - n }
    const now = async () => { const {paused, pausedOnce, pausedWave, inProgress} = (await pw.wave()).wave; return [paused, pausedOnce, pausedWave && pausedWave.stage, inProgress] }
    assert.equal(await pw.waveAgain(), null, 'nothing is read before the state of the game is known')
    await seen(0); assert.equal(await seen(5000), 0); assert.deepEqual(await now(), [false, false, null, true])
    st.wave.paused = true; assert.equal((await pw.waveAgain()).wave.paused, true, 'read at once'); assert.equal(await seen(5000), 1)
    st.wave.paused = false; assert.equal(await seen(5000), 1); assert.deepEqual(await now(), [false, true, null, true]); assert.equal(await seen(5000), 1, 'until the explosion')
    st.wave = {stage: 'Growback', substage: null, progress: 0.9}; assert.equal(await seen(5000), 1); assert.equal(await seen(5000), 0, 'then at the usual pace')
    st.noProgress = true; st.wave = {stage: 'None'}; await seen(11000); assert.deepEqual(await now(), [false, false, 'Growback', null], 'where the paused wave was last seen; an unread answer is not a no'); assert.equal((await pw.wave()).wave.calmSince, 67609.18, 'the calm was seen to begin'); st.noProgress = false
    await seen(11000); assert.equal((await now())[2], 'Growback'); assert.equal((await pw.wave()).wave.calmSince, 67609.18, 'kept'); st.wave = {stage: 'PreWave', progress: 0.1}; await seen(11000); assert.deepEqual(await now(), [false, false, null, true], 'another wave'); assert.equal((await pw.wave()).wave.calmSince, null)
    st.wave = {stage: 'None'}; await seen(11000); assert.equal((await now())[2], null)
    // Started or moved on by an administrator: its times are not those of a natural wave, until its end and the wait after it.
    st.wave = {stage: 'PreWave', substage: null, progress: 0}; assert.equal((await pw.waveAgain({touched: true})).wave.pausedOnce, true); await seen(5000); assert.deepEqual(await now(), [false, true, null, true])
    st.wave = {stage: 'None'}; await seen(11000); assert.deepEqual(await now(), [false, false, 'PreWave', false]); assert.equal((await pw.wave()).wave.pausedWave.type, 'hot')
    st.wave = {stage: 'PreWave', progress: 0.1}; await seen(11000); assert.equal((await now())[1], false, 'the next one is a natural one'); st.wave = {stage: 'None'}; await seen(11000)
    // The stage changes just after it was read: never the old stage with the progress of the new one.
    st.wave = {stage: 'PreWave', progress: 0.99}; st.next = {stage: 'Moving', progress: 0.02}; { const {stage, progress} = (await pw.waveAgain()).wave; assert.deepEqual([stage, progress], ['Moving', 0.02]) }
    st.wave = {stage: 'None'}; await seen(11000)
    pg.online = false; await pw.tick(); assert.equal(await pw.waveAgain(), null)
    assert.ok(!st.calls.some(c => FORBIDDEN.includes(c.functionName)))
  }

  // Wave record: one line at each game start and at each change of stage or substage, nothing else.
  const logFile = path.join(dir, 'wave-log.jsonl')
  st.wave = {stage: 'None', substage: null}
  const rgame = {online: true, players: 1, since: 'R1', build: '100'}
  const rw = createLive({...opts, cacheFile: null, waveLogFile: logFile, waveIntervalMs: 10000, gate: async () => rgame})
  await rw.tick(); clock += 11000; await rw.tick()
  st.wave = {stage: 'Fadeout', substage: 'FireWave'}; clock += 11000; await rw.tick()
  clock += 11000; await rw.tick()
  st.wave = {stage: 'Fadeout', substage: 'Burning'}; clock += 11000; await rw.tick()
  const lines = fs.readFileSync(logFile, 'utf8').trim().split('\n').map(l => JSON.parse(l))
  assert.deepEqual(lines.map(l => l.stage + '/' + (l.substage || '')), ['None/', 'Fadeout/FireWave', 'Fadeout/Burning'])
  assert.equal(lines[0].start, true); assert.equal(lines[1].start, false)
  assert.ok(lines.every(l => typeof l.at === 'string' && 'sinceLast' in l && !('id' in l)), 'time and wave values only')

  // Base cores near a player: infection read live (attack of 14 December 2026), the list once a minute, nothing without a player.
  st.coreInf = {7: 0, 9: 3}
  const cg = {online: true, players: 1, since: 'CG', build: '100'}
  const co = createLive({...opts, cacheFile: null, coresIntervalMs: 10000, gate: async () => cg})
  const lists = () => st.calls.filter(c => c.functionName === 'GetAllActorsOfClass' && /CrBuildingActorBase/.test(String((c.parameters || {}).ActorClass))).length
  const l0 = lists()
  clock += 11000; await co.tick()
  assert.deepEqual((await co.cores()).cores, [{x: 7000, y: -7000, infection: 0}, {x: 9000, y: -9000, infection: 3}])
  st.coreInf[7] = 1.333; clock += 11000; await co.tick()
  assert.deepEqual((await co.cores()).cores[0], {x: 7000, y: -7000, infection: 1.33}, 'the infection rises live')
  assert.equal(lists() - l0, 1, 'the list of cores is read once a minute')
  st.coreHeat = {7: 432.4, 9: 0.2}; clock += 11000; await co.tick()
  assert.deepEqual((await co.cores()).cores.map(c => [c.heat, c.heatAt]), [[432, clock], [undefined, undefined]], 'the heat left by the fire, told while there is some')
  delete st.coreHeat
  delete st.coreInf[9]; clock += 11000; await co.tick()
  assert.deepEqual((await co.cores()).cores.map(c => c.x), [7000], 'a vanished core is left out')
  clock += 11000; await co.tick()
  assert.equal(lists() - l0, 2, 'and the list is read again')
  cg.players = 0; clock += 11000; await co.tick()
  assert.equal((await co.cores()).available, false, 'nothing without a player')

  assert.ok(![...st.urls].some(u => u.includes('batch')), 'no /remote/batch request, whatever the path')
  f.server.close(); f.server.closeAllConnections()
  fs.rmSync(dir, {recursive: true, force: true})
  console.log('live-pois.test.cjs: all tests passed')
})().catch(e => { console.error(e); process.exit(1) })
