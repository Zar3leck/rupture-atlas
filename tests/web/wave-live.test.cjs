'use strict'
// The actions on the wave (wave-live.cjs). PauseCurrentWave outside a wave crashes the real server: every doubt sends nothing.
// Run: node tests/run.cjs wave-live
const assert = require('node:assert/strict')
const {createWaveLive, WaveLiveError, ALLOWED, isRequest} = require('../../web/server/wave-live.cjs')
const WORLD = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain', LIB = '/Script/Engine.Default__SubsystemBlueprintLibrary', SUB = WORLD + ':CrEnviroWaveSubsystem_1'

assert.ok(ALLOWED(LIB, 'GetWorldSubsystem', {ContextObject: WORLD, Class: '/Script/Chimera.CrEnviroWaveSubsystem'}))
assert.ok(!ALLOWED(LIB, 'GetWorldSubsystem', {ContextObject: WORLD, Class: '/Script/Chimera.CrSaveSubsystem'}))
for (const fn of ['PauseCurrentWave', 'ResumeCurrentWave', 'IsWaveInProgress']) { assert.ok(ALLOWED(SUB, fn, {}, SUB)); assert.ok(!ALLOWED(SUB, fn, {})); assert.ok(!ALLOWED(SUB, fn, {}, 'Other')); assert.ok(!ALLOWED(SUB, fn, {a: 1}, SUB)) }
for (const fn of ['CancelCurrentWave', 'StartWave', 'StartWaveCustom', 'OverrideStage', 'ForceWaveStageProgress', 'toString']) assert.ok(!ALLOWED(SUB, fn, {}, SUB), fn)

for (const v of ['Heat', 'Cold']) assert.ok(ALLOWED(SUB, 'StartWave', {WaveType: v}, SUB))
for (const v of [0.96, 0.97, 0.08, 0.26, 0.31, 0.63, 0.82, 0.84, 0.05, 0.5, 0.95]) assert.ok(ALLOWED(SUB, 'ForceWaveStageProgress', {InWaveProgress: v}, SUB), String(v))
// The two speeds send nothing else than these values, whatever the stage.
assert.deepEqual(Array.from({length: 101}, (_, i) => i / 100).filter(v => ALLOWED(SUB, 'ForceWaveStageProgress', {InWaveProgress: v}, SUB)), [...new Set([...Array.from({length: 19}, (_, i) => (i + 1) * 5), 8, 26, 31, 63, 82, 84, 96, 97])].sort((a, b) => a - b).map(v => v / 100))
// A speed: for the two actions that shorten a stage, and only these two words.
for (const action of ['next-stage', 'to-calm']) { for (const speed of [undefined, 'smooth', 'fast']) assert.ok(isRequest({action, speed})); for (const speed of ['', 'instant', 'Fast', 'toString', null, 1, true, ['fast'], {}]) assert.ok(!isRequest({action, speed}), String(speed)) }
for (const action of ['pause', 'resume', 'start-heat', 'start-cold']) { assert.ok(isRequest({action})); for (const speed of ['smooth', 'fast', null]) assert.ok(!isRequest({action, speed})) }
// The game's own timer: only a pause then a resume of the wave, on the wave itself, at the two delays, never looping.
{ const K = '/Script/Engine.Default__KismetSystemLibrary', ok = {Object: SUB, FunctionName: 'PauseCurrentWave', Time: 0.3, bLooping: false}
  assert.ok(ALLOWED(K, 'K2_SetTimer', ok, SUB)); assert.ok(ALLOWED(K, 'K2_SetTimer', {...ok, FunctionName: 'ResumeCurrentWave', Time: 1}, SUB))
  assert.ok(ALLOWED(K, 'K2_SetTimer', {...ok, Time: 0.15}, SUB)); assert.ok(ALLOWED(K, 'K2_SetTimer', {...ok, FunctionName: 'ResumeCurrentWave', Time: 0.4}, SUB))
  for (const bad of [{...ok, FunctionName: 'CancelCurrentWave'}, {...ok, FunctionName: 'StartWave'}, {...ok, Time: 5}, {...ok, bLooping: true}, {...ok, Object: '/Game/Other.Thing'}, {...ok, more: 1}, {...ok, FunctionName: 'ResumeCurrentWave'}]) assert.ok(!ALLOWED(K, 'K2_SetTimer', bad, SUB), JSON.stringify(bad))
  assert.ok(!ALLOWED(K, 'K2_SetTimer', ok, null)); assert.ok(!ALLOWED(K, 'ExecuteConsoleCommand', ok, SUB)) }
for (const p of [{WaveType: 'None'}, {WaveType: 'heat'}, {WaveType: ['Heat']}, {WaveType: 'Heat', Stage: 'Growback'}, {}]) assert.ok(!ALLOWED(SUB, 'StartWave', p, SUB), JSON.stringify(p))
for (const p of [{InWaveProgress: 1}, {InWaveProgress: 0.52}, {InWaveProgress: 0.81}, {InWaveProgress: 0.98}, {InWaveProgress: 0}, {InWaveProgress: '0.97'}, {InWaveProgress: 0.97, a: 1}, {}]) assert.ok(!ALLOWED(SUB, 'ForceWaveStageProgress', p, SUB), JSON.stringify(p))
for (const p of [{}, {WaveType: 'Heat'}, {InWaveProgress: 0.97}]) for (const fn of ['SkipToNextWaveStage', 'SkipToPreviousWaveStage', 'CancelCurrentWave', 'CancelWave', 'StartWaveCustom', 'OverrideStage', 'SetEnviroWaveProgress', 'StartResumeDefaultHeatWave', 'PauseCurrentWave']) assert.equal(ALLOWED(SUB, fn, p, SUB), fn === 'PauseCurrentWave' && !Object.keys(p).length, fn)

;(async () => {
  const CHANGES = ['PauseCurrentWave', 'ResumeCurrentWave'], fresh = () => ({GetWorldSubsystem: SUB, GetCurrentStage: 'EEnviroWaveStage::PreWave', IsWavePaused: false, IsWaveInProgress: true})
  let game = fresh(), broken = null, online = true, again = null
  const calls = [], logs = [], changes = () => calls.filter(c => CHANGES.includes(c))
  const live = createWaveLive({
    call: async (o, fn) => {
      calls.push(fn); if (fn === broken) throw Error('timeout')
      if (fn === 'PauseCurrentWave') game.IsWavePaused = true; if (fn === 'ResumeCurrentWave') game.IsWavePaused = false
      return CHANGES.includes(fn) ? {} : {ReturnValue: game[fn]}
    }, again: async () => (again ? again() : {available: true, wave: {stage: 'PreWave', progress: 0.2325, paused: game.IsWavePaused}}), gate: async () => { if (online === null) throw Error('no answer'); return {online} }, log: l => logs.push(l)})
  const code = async action => { calls.length = 0; try { await live.apply({action}) } catch (e) { assert.ok(e instanceof WaveLiveError, e.stack); return e.code } return null }
  const refused = async (action, want, why) => { assert.equal(await code(action), want, why); assert.deepEqual(changes(), [], why + ': nothing sent') }

  // Accepted: the state is read by calls made just before, whether a wave is in progress last of all.
  assert.deepEqual(await live.apply({action: 'pause'}), {action: 'pause', wave: {stage: 'PreWave', progress: 0.2325, paused: true}})
  assert.deepEqual(calls, ['GetWorldSubsystem', 'GetCurrentStage', 'IsWavePaused', 'IsWaveInProgress', 'PauseCurrentWave'])
  assert.equal(logs[0], 'Fire wave paused in the running game (PreWave, 23 % of this stage)')
  await refused('pause', 'already_paused', 'paused already')
  assert.equal(await code('resume'), null); assert.deepEqual(changes(), ['ResumeCurrentWave']); assert.match(logs[1], /^Fire wave resumed/)
  await refused('resume', 'not_paused', 'nothing to resume')
  // Read again each time: a wave over since the last action.
  game.IsWaveInProgress = false; game.GetCurrentStage = 'None'; await refused('pause', 'no_wave', 'no wave'); await refused('resume', 'no_wave', 'no wave to resume')
  game.IsWavePaused = true; await refused('resume', 'no_wave', 'paused, but no wave')
  // The stage where the server crashed, and unknown ones, whatever IsWaveInProgress says.
  for (const stage of ['None', 'EEnviroWaveStage::None', 'Other']) { game = {...fresh(), GetCurrentStage: stage}; await refused('pause', 'no_wave', stage) }
  for (const stage of ['PreWave', 'Moving', 'Fadeout', 'Growback', 'EEnviroWaveStage::Growback']) { game = {...fresh(), GetCurrentStage: stage}; assert.equal(await code('pause'), null, stage) }
  // An answer that is not a clear yes or no, or no answer.
  for (const fn of ['IsWaveInProgress', 'IsWavePaused']) for (const v of [undefined, null, 1, 'true', 'false', {}]) for (const action of ['pause', 'resume']) { game = {...fresh(), IsWavePaused: action === 'resume', [fn]: v}; await refused(action, 'game_error', fn + ' ' + v) }
  for (const v of [undefined, null, '', 'None', 5]) { game = {...fresh(), GetWorldSubsystem: v}; await refused('pause', 'game_error', 'subsystem ' + v) }
  for (const fn of ['GetWorldSubsystem', 'GetCurrentStage', 'IsWavePaused', 'IsWaveInProgress']) for (const action of ['pause', 'resume']) { game = {...fresh(), IsWavePaused: action === 'resume'}; broken = fn; await refused(action, 'game_error', fn + ' failed') }
  broken = 'PauseCurrentWave'; game = fresh(); assert.equal(await code('pause'), 'game_error'); assert.equal(changes().length, 1, 'never sent twice'); broken = null
  // Offline, unknown action: the game is not even asked.
  for (const o of [false, null]) { online = o; await refused('pause', 'game_offline', 'offline'); assert.equal(calls.length, 0) } online = true
  for (const a of [undefined, 'cancel', 'toString', ['pause']]) { await refused(a, 'not_allowed', String(a)); assert.equal(calls.length, 0) }
  // The game does not say what became of the wave.
  for (const f of [() => null, () => ({available: false, wave: null}), () => { throw Error('x') }]) { game = fresh(); again = f; assert.deepEqual(await live.apply({action: 'pause'}), {action: 'pause', wave: null}) } again = null
  assert.match(logs.at(-1), /did not say its state/)
  // One at a time.
  game = fresh(); calls.length = 0
  const two = [live.apply({action: 'pause'}), live.apply({action: 'pause'}).catch(e => e.code)]; assert.equal(await two[1], 'busy'); await two[0]; assert.equal(changes().length, 1)

  // ---- Start, next stage, return to calm: a game whose stages follow each other as measured ----
  const STAGES = ['PreWave', 'Moving', 'Fadeout', 'Growback']
  // The last step of each stage: the announcement stops before its last substage, which the game reaches by itself.
  const LAST = {PreWave: 0.96, Moving: 0.97, Fadeout: 0.97, Growback: 0.97}
  /** auto: seconds a stage takes to change once at 97 %; hook(fn, w): something else happens at that call. */
  function play({stage = 'None', progress = 0, paused = false, auto = 5, hook = () => {}, frozen = async () => false, gate = async () => ({online: true})} = {}) {
    const w = {stage, progress, paused, type: 'None', left: null}, sent = [], steps = [], timers = [], reads = [], log = [], touched = []
    let clock = 0
    const pass = s => { clock += s * 1000; if (w.left === null) return; w.left -= s; if (w.left > 0) return; const n = STAGES[STAGES.indexOf(w.stage) + 1]; Object.assign(w, {stage: n || 'None', progress: 0, left: null}) }
    const m = createWaveLive({
      call: async (o, fn, p) => {
        reads.push(fn); const forced = hook(fn, w, sent); if (forced !== undefined) return forced
        if (fn === 'GetWorldSubsystem') return {ReturnValue: SUB}
        if (fn === 'StartWave') { sent.push(p.WaveType); Object.assign(w, {stage: 'PreWave', progress: 0, type: p.WaveType}); return {} }
        if (fn === 'ForceWaveStageProgress') { steps.push(p.InWaveProgress); w.progress = p.InWaveProgress; if (p.InWaveProgress === LAST[w.stage]) { sent.push(w.stage); w.left = auto } return {} }
        if (fn === 'K2_SetTimer') { timers.push([p.FunctionName, p.Time, p.Object, p.bLooping]); return {ReturnValue: {Handle: 1}} }
        if (fn === 'PauseCurrentWave') { sent.push('pause'); w.paused = true; return {} }
        return {ReturnValue: {GetCurrentStage: w.stage === 'None' ? 'None' : 'EEnviroWaveStage::' + w.stage, GetCurrentStageProgress: w.progress, IsWavePaused: w.paused, IsWaveInProgress: w.stage !== 'None'}[fn]}
      },
      again: async how => { touched.push(how.touched); return {available: true, wave: {stage: w.stage, progress: w.progress, paused: w.paused}} },
      gate, frozen, log: l => log.push(l), now: () => clock, sleep: async ms => { pass(ms / 1000); await new Promise(setImmediate) }})
    const go = async (action, speed) => { try { return await m.apply({action, speed}) } catch (e) { assert.ok(e instanceof WaveLiveError, e.stack); return e.code } }
    const end = async () => { for (let i = 0; m.calming()?.running; i++) { assert.ok(i < 2000, 'never ends'); await new Promise(setImmediate) } return m.calming() }
    return {w, m, sent, steps, timers, reads, log, touched, go, end, pass}
  }
  const none = async (g, action, want, why, speed) => { assert.equal(await g.go(action, speed), want, why || want); assert.deepEqual(g.sent, [], (why || want) + ': nothing sent') }

  // Start: in the calm only, whether a wave is in progress read last.
  for (const [action, type, line] of [['start-heat', 'Heat', /^Fire wave started .*PreWave/], ['start-cold', 'Cold', /^Cold wave \(experimental\) started/]]) {
    const g = play(), r = await g.go(action); assert.deepEqual([r.action, r.wave.stage, g.sent], [action, 'PreWave', [type]]); { const i = g.reads.indexOf('StartWave'); assert.equal(g.reads[i - 1], 'IsWaveInProgress') }
    // The players are told: the game pauses and resumes the wave by itself, a moment later, and only those two functions are asked.
    assert.deepEqual(g.timers, [['PauseCurrentWave', 0.3, SUB, false], ['ResumeCurrentWave', 1, SUB, false]]); assert.doesNotMatch(g.log[0], /not told/)
    assert.match(g.log[0], line); assert.deepEqual(g.touched, [true])
    assert.equal(await g.go(action), 'wave_running', 'the wave it has just started'); assert.equal(g.sent.length, 1)
    // The second timer never came: the wave is still paused, so it is resumed here, and the log says the players were not told.
    { const h = play({hook: (fn, w) => { if (fn === 'K2_SetTimer') w.paused = true }}); await h.go(action); assert.ok(h.reads.includes('ResumeCurrentWave')); assert.match(h.log[0], /players were not told/) }
    for (const stage of STAGES) await none(play({stage, progress: 0.5}), action, 'wave_running', stage)
    await none(play({hook: fn => (fn === 'IsWaveInProgress' ? {ReturnValue: true} : undefined)}), action, 'wave_running', 'a wave without a stage')
    await none(play({stage: 'PreWave', hook: fn => (fn === 'IsWaveInProgress' ? {ReturnValue: false} : undefined)}), action, 'wave_running', 'a stage without a wave')
    await none(play({paused: true}), action, 'paused')
  }
  // Next stage: one request, never when the stage is about to end by itself.
  for (const stage of STAGES) { const g = play({stage, progress: 0.4}), r = await g.go('next-stage'); assert.deepEqual([g.sent, r.wave.progress], [[stage], LAST[stage]]); { const i = g.reads.indexOf('ForceWaveStageProgress'); assert.equal(g.reads[i - 1], 'IsWaveInProgress') } assert.match(g.log[0], /from 40 %/) }
  for (const p of [0.97, 0.99, 1]) await none(play({stage: 'Fadeout', progress: p}), 'next-stage', 'stage_ending')
  await none(play({stage: 'PreWave', progress: 0.96}), 'next-stage', 'stage_ending')
  // A stage is shortened by small steps of 5 %, and one just after the start of each substage still ahead: the game only tells the
  // substage it lands in. After each step the game is asked to pause and resume by itself, which tells the players the real progress.
  const fine = (from, ...marks) => [...new Set([...Array.from({length: 19}, (_, i) => Math.round((i + 1) * 5) / 100), ...marks, 0.97])].filter(v => v > from && v <= 0.97).sort((x, y) => x - y)
  for (const [stage, progress, want] of [['Fadeout', 0, fine(0, 0.08, 0.26, 0.31, 0.63)], ['Fadeout', 0.3, fine(0.3, 0.31, 0.63)], ['Growback', 0.4, fine(0.4, 0.82, 0.84)], ['Growback', 0.83, [0.84, 0.85, 0.9, 0.95, 0.97]], ['Growback', 0.96, [0.97]], ['PreWave', 0.1, [0.96]], ['Moving', 0.1, [0.97]]]) {
    const g = play({stage, progress}); await g.go('next-stage'); assert.deepEqual(g.steps, want, `${stage} from ${progress}`)
    assert.deepEqual(g.timers, want.flatMap(() => [['PauseCurrentWave', 0.15, SUB, false], ['ResumeCurrentWave', 0.4, SUB, false]]), `${stage}: the players told after each step`)
  }
  // Fast: only the steps just after each substage, then the end, and the players told after each one too. Smooth is what is done without a speed.
  const FAST = {PreWave: [0.96], Moving: [0.97], Fadeout: [0.08, 0.26, 0.31, 0.63, 0.97], Growback: [0.82, 0.84, 0.97]}
  const told = steps => steps.flatMap(() => [['PauseCurrentWave', 0.15, SUB, false], ['ResumeCurrentWave', 0.4, SUB, false]])
  for (const stage of STAGES) for (const from of [0, 0.3, 0.83]) {
    const g = play({stage, progress: from}), want = FAST[stage].filter(v => v > from); await g.go('next-stage', 'fast'); assert.deepEqual([g.steps, g.timers], [want, told(want)], `${stage} from ${from}, fast`); assert.match(g.log[0], /, fast mode\)/)
    const [a, b] = [play({stage, progress: from}), play({stage, progress: from})]; await a.go('next-stage'); await b.go('next-stage', 'smooth'); assert.deepEqual(a.steps, b.steps); assert.deepEqual(a.log, b.log); assert.match(a.log[0], /, smooth mode\)/)
  }
  // The whole return to calm keeps its speed from one stage to the next.
  { const run = async speed => { const g = play({stage: 'PreWave', progress: 0.1}); await g.go('to-calm', speed); assert.deepEqual(await g.end(), {running: false, stage: 'Growback', error: null}); assert.deepEqual([g.w.stage, g.timers], ['None', told(g.steps)]); return g }
    const quick = await run('fast'), slow = await run('smooth'), usual = await run(undefined)
    assert.deepEqual(quick.steps, STAGES.flatMap(s => FAST[s])); assert.deepEqual(slow.steps, [0.96, 0.97, ...fine(0, 0.08, 0.26, 0.31, 0.63), ...fine(0, 0.82, 0.84)]); assert.deepEqual(usual.steps, slow.steps)
    assert.match(quick.log[0], /^Return to calm started .*, fast mode\)$/); assert.match(usual.log[0], /, smooth mode\)$/) }
  // Any other speed, or a speed for another action: refused before the game is asked anything.
  for (const [action, speed] of [['next-stage', 'instant'], ['to-calm', ['fast']], ['to-calm', null], ['pause', 'fast'], ['resume', 'smooth'], ['start-heat', 'fast']]) { const g = play({stage: 'Fadeout', progress: 0.1}); await none(g, action, 'not_allowed', action + ' ' + speed, speed); assert.deepEqual(g.reads, []) }
  assert.deepEqual(fine(0, 0.82, 0.84).slice(-6), [0.82, 0.84, 0.85, 0.9, 0.95, 0.97])
  // Still paused after a step (its resume did not come): resumed here; and nothing more is sent when that does not help.
  { const g = play({stage: 'Growback', progress: 0.1, hook: (fn, w) => { if (fn === 'K2_SetTimer') w.paused = true }}); await g.go('next-stage'); assert.deepEqual(g.steps, [0.15]); assert.ok(g.reads.includes('ResumeCurrentWave')) }
  for (const action of ['next-stage', 'to-calm']) {
    await none(play(), action, 'no_wave'); await none(play({stage: 'Fadeout', paused: true}), action, 'paused'); await none(play({stage: 'Other', progress: 0.2}), action, 'no_wave', 'unknown stage')
    for (const v of [undefined, null, '0.4', NaN]) await none(play({stage: 'PreWave', hook: fn => (fn === 'GetCurrentStageProgress' ? {ReturnValue: v} : undefined)}), action, 'game_error', 'progress ' + v)
  }
  // Every new action: a failed or unclear reading, a world that stands still or does not say, a game offline.
  for (const action of ['start-heat', 'start-cold', 'next-stage', 'to-calm']) {
    const at = action.startsWith('start') ? {} : {stage: 'PreWave', progress: 0.2}
    for (const fn of ['GetWorldSubsystem', 'GetCurrentStage', 'IsWavePaused', 'IsWaveInProgress']) {
      await none(play({...at, hook: f => { if (f === fn) throw Error('timeout') }}), action, 'game_error', fn + ' failed')
      for (const v of [undefined, null, 0]) await none(play({...at, hook: f => (f === fn ? {ReturnValue: v} : undefined)}), action, 'game_error', fn + ' ' + v)
    }
    await none(play({...at, frozen: async () => true}), action, 'world_paused')
    for (const f of [async () => undefined, async () => null, async () => { throw Error('x') }]) await none(play({...at, frozen: f}), action, 'game_error', 'world unknown')
    await none(play({...at, gate: async () => ({online: false})}), action, 'game_offline')
  }

  // Return to calm: one request a stage, each after the change, and the module takes nothing else meanwhile.
  for (const [i, stage] of STAGES.entries()) {
    const g = play({stage, progress: 0.3}), r = await g.go('to-calm'); assert.deepEqual([r.action, g.m.calming()], ['to-calm', {running: true, stage, error: null}])
    for (const a of ['pause', 'start-heat', 'next-stage', 'to-calm']) assert.equal(await g.go(a), 'busy')
    assert.deepEqual([await g.end(), g.sent, g.w.stage], [{running: false, stage: 'Growback', error: null}, STAGES.slice(i), 'None'], stage)
    assert.match(g.log.at(-1), /the wave is over/); assert.ok(g.touched.every(Boolean)); assert.equal(typeof await g.go('start-heat'), 'object', 'free again'); assert.equal(g.m.calming(), null)
  }
  // Already at the end of its stage: waited for, not asked. Slow last stage (21 s): not asked twice.
  { const g = play({stage: 'Fadeout', progress: 0.98, auto: 21}); g.w.left = 4; await g.go('to-calm'); assert.deepEqual(g.sent, []); await g.end(); assert.deepEqual(g.sent, ['Growback']) }
  // The stage does not change: stopped after a minute, one request only.
  { const g = play({stage: 'PreWave', auto: 1e9}); await g.go('to-calm'); assert.deepEqual([await g.end(), g.sent], [{running: false, stage: 'PreWave', error: 'stage_stuck'}, ['PreWave']]); assert.match(g.log.at(-1), /stopped during PreWave \(stage_stuck\)/); assert.equal(await g.go('next-stage'), 'stage_ending', 'free again')
    g.pass(400); assert.equal(g.m.calming(), null, 'told for a few minutes only') }
  // Something goes wrong on the way, after the first stage: nothing more is sent.
  for (const [error, hook] of [
    ['game_error', (fn, w, sent) => { if (sent.length && fn === 'GetCurrentStage') throw Error('timeout') }], ['game_error', (fn, w, sent) => (sent.length && fn === 'IsWaveInProgress' ? {ReturnValue: null} : undefined)],
    ['game_error', (fn, w, sent) => (sent.length && fn === 'GetCurrentStageProgress' ? {} : undefined)], ['paused', (fn, w, sent) => { if (sent.length) w.paused = true }],
    ['stage_stuck', (fn, w, sent) => { if (sent.length) w.stage = 'PreWave' }]]) {
    const g = play({stage: 'Moving', hook}); await g.go('to-calm'); assert.deepEqual([(await g.end()).error, g.sent], [error, ['Moving']])
  }
  // Nobody connected any more: the world stands still for 10 minutes, which are not a stage that is stuck. It ends when a player is back.
  { let n = 0, polls = 0; const g = play({stage: 'Moving', frozen: async () => n > 0 && ++polls < 60, hook: fn => { if (fn === 'ForceWaveStageProgress') n++ }})
    await g.go('to-calm'); const e = await g.end(); assert.deepEqual([e.error, g.w.stage, g.sent], [null, 'None', STAGES.slice(1)]); assert.ok(polls >= 60)
    assert.equal(g.log.filter(l => /waiting during/.test(l)).length, 1, 'said once'); assert.ok(g.log.some(l => /goes on/.test(l))) }
  for (const [error, o] of [['game_offline', n => ({gate: async () => ({online: n.sent === 0})})]]) {
    const n = {sent: 0}, g = play({stage: 'Moving', ...o(n), hook: fn => { if (fn === 'ForceWaveStageProgress') n.sent++ }}); await g.go('to-calm'); assert.deepEqual([(await g.end()).error, g.sent], [error, ['Moving']])
  }
  console.log('PASS: a fire wave is paused, resumed, started, moved on and brought back to calm only when the game has just said it can be')
})().catch(e => { console.error(e); process.exit(1) })
