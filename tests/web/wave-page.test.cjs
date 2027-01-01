'use strict'
// What the page shows of a wave that is paused, then resumed (waveModel, waveSection of app.js), taken from the page as it is.
// Run: node tests/run.cjs wave-page
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const js = f => path.join(__dirname, '../../web/public/js', f), src = fs.readFileSync(js('app.js'), 'utf8')
const cut = (a, b) => { const i = src.indexOf(a), k = src.indexOf(b, i); assert.ok(i > 0 && k > i, a); return src.slice(i, k) }
let clock = 1e6
const p = {
  WaveClock: require(js('waveclock.js')), WaveTimes: require(js('wavetimes.js')), Date: {now: () => clock}, S: {ui: {}}, SITE: false, admin: true, paused: false, online: true, locked: false,
  t: k => '[' + k + ']', tt: k => '[' + k + ']', esc: String, G: k => k, settingValue: String, ApiError: class { constructor(code) { this.code = code } }, errorText: e => e.code, setHtml() {}, tipShow() {}, tipHide() {}, $: () => null,
  I18n: {pct: String, duration: String, unit: String, nb: String, tRaw: k => k}, mmss: ms => String(Math.ceil(ms / 1000)),
}
vm.createContext(p)
vm.runInContext(`const isAdmin = () => admin, gameOnline = () => online, isPaused = () => paused, pauseKind = () => 'alone', settingsLocked = () => locked\n`
  + cut('const tipAttrs =', '\n') + '\n' + cut('const waveChipText', '// "3 min ago"') + cut('const WAVE_STAGES', '// The band is painted again only') + cut('const ALERT_WINDOW', 'const alertFired')
  + '\nthis.api = {waveModel, waveSection, waveActions, waveConfirm, askWave, wavePhaseTimer, collectAlertTimes, toFront}', p)
const {waveModel, waveSection, waveActions, wavePhaseTimer, collectAlertTimes} = p.api

// A natural wave of the game, second by second: read every 10 s (4 s after a pause), told to the page every 5 s (2.5 s).
const status = wave => ({waveLive: true, wave, savedWave: {timer: {}, timerActor: {nextTime: 1000, nextPhase: 0}, worldTime: 500}, gameSettings: {fireWaveFrequency: 'Normal'}})
function play({pauseAt, pauseFor, late = 0}) {
  // Seconds of the announcement done at the second s; the explosion comes \`late\` seconds after the progress says it.
  const done = s => (s <= pauseAt ? s : s <= pauseAt + pauseFor ? pauseAt : s - pauseFor), out = []
  let reading = null, once = false
  for (let s = 5; done(s) < 118 + late; s += 0.5) {
    clock += 500
    const e = done(s), paused = s > pauseAt && s < pauseAt + pauseFor
    if (!reading || s - reading.s >= (reading.paused || once ? 4 : 10)) { once ||= paused; reading = {s, paused, once, progress: Math.min(1, e / 120), world: 880 + s} }
    if (s % (once ? 2.5 : 5)) continue
    p.S.status = status({stage: 'PreWave', substage: 'BeforeExplosion', progress: reading.progress, sinceLast: s, worldTime: reading.world, paused: reading.paused, inProgress: true, pausedOnce: reading.once, pausedWave: null, ageSec: s - reading.s})
    const m = waveModel(p.S.status); collectAlertTimes(m)
    out.push({s, real: 118.1 - e, shown: wavePhaseTimer(m).sec, id: m.step.id, paused, known: reading.paused, model: m, alert: p.S.alertTimes.arrival})
  }
  return out
}
for (const pauseAt of [20, 28, 33.5, 60, 90]) for (const pauseFor of [15, 47]) {
  const list = play({pauseAt, pauseFor}), what = `pause of ${pauseFor} s at ${pauseAt} s`
  const held = list.filter(x => x.paused && x.known); assert.ok(held.length > 2, what)
  for (const x of held) assert.ok(Math.abs(x.shown - x.real) < 0.01, `${what}: stopped where the game is, ${x.shown} for ${x.real}`)
  for (const x of list.filter(x => x.s > pauseAt + pauseFor + 7)) assert.ok(Math.abs(x.shown - x.real) < 0.6, `${what}: then right again, at ${x.s} s ${x.shown} for ${x.real}`)
}
// The explosion later than the progress says, as seen after a pause: the page waits for the game, and so does the sound.
{
  const list = play({pauseAt: 28, pauseFor: 15, late: 12}), end = list.at(-1)
  assert.deepEqual([end.id, end.shown < 0.01, end.model.held], ['announce', true, true]); assert.ok(list.every(x => x.id === 'announce')); assert.ok(list.filter(x => x.model.pausedOnce).every(x => x.alert === undefined), 'no sound by the count')
  clock += 1000; const m = waveModel(status({...p.S.status.wave, stage: 'Moving', substage: null, progress: 0.1, worldTime: 1100, ageSec: 0})); assert.equal(m.step.id, 'moving')
  collectAlertTimes(m); assert.equal(p.S.alertTimes.arrival, clock, 'told once the game says so')
}
// The bar of the calm and its countdown agree, whatever the length of the wave before. nextTime is the arrival given by the save.
const calm = (o, front) => { clock += 60000; const s = status({stage: 'None', substage: null, progress: 0, paused: false, inProgress: false, pausedOnce: false, pausedWave: null, calmSince: null, ageSec: 0, ...o, substage: 'reading ' + clock}); s.savedWave = {timer: {}, timerActor: {nextTime: front, nextPhase: 0}, worldTime: o.worldTime - 50}
  const m = waveModel(s), h = waveSection(s, m), at = h.indexOf('k-calm'), v = k => Number(new RegExp(`data-${k}="([^"]*)"`).exec(h.slice(at))[1]), bar = () => (v('sd') - (v('end') - clock) / 1000) / v('total')
  assert.ok(Math.abs((v('end') - clock) / 1000 - m.announce.sec) < 0.01, 'one time for both'); return [Math.round(v('w')), Math.round(100 * bar()), Math.round(m.announce.sec)] }
// Cut short (31 December 2026, the real figures): 2367 s to go, more than the usual 2280 s of calm, and the bar was empty.
const short = {sinceLast: 729.95, worldTime: 109605.9}, front = 109605.9 + 2367 + 120
assert.deepEqual(calm({...short, calmSince: 109305.9}, front), [11, 11, 2367]); assert.deepEqual(calm(short, front), [24, 24, 2367], 'the start of the calm was not seen')
assert.deepEqual(calm({sinceLast: 729.95 + 2366, worldTime: 109605.9 + 2366, calmSince: 109305.9}, front), [100, 100, 1], 'full when the announcement starts')
// Longer than usual (paused 200 s): the calm starts empty, although less than the usual calm is left.
assert.deepEqual(calm({sinceLast: 1145, worldTime: 20000, calmSince: 20000}, 20000 + 2080 + 120), [0, 0, 2080]); assert.deepEqual(calm({sinceLast: 2185, worldTime: 21040, calmSince: 20000}, 20000 + 2080 + 120), [50, 50, 1040])
// A usual wave, the interface started since: as before.
assert.deepEqual(calm({sinceLast: 945 + 1140, worldTime: 30000}, 30000 + 1140 + 120), [50, 50, 1140])
// The two pauses have their own words.
const words = (wave, paused) => { p.paused = paused; const s = status({stage: 'PreWave', substage: 'BeforeExplosion', progress: 0.3, sinceLast: 1, worldTime: 900, inProgress: true, pausedOnce: false, pausedWave: null, ageSec: 0, ...wave}); clock += 60000; const h = waveSection(s, waveModel(s)); p.paused = false; return [h.includes('[wavePausedNote]'), h.includes('[wavesFrozen]'), h.includes('data-end')] }
assert.deepEqual(words({}, false), [false, false, true]); assert.deepEqual(words({paused: true, pausedOnce: true}, false), [true, false, false])
assert.deepEqual(words({}, true), [false, true, false]); assert.deepEqual(words({paused: true, pausedOnce: true}, true), [true, true, false])
// The buttons: always there for an administrator, greyed with their reason in the hover card of the interface.
const buttons = (wave, o = {}, calming = null) => { Object.assign(p, o); const h = waveActions({waveLive: true, wave, waveCalming: calming}); Object.assign(p, {admin: true, paused: false, online: true, locked: false, SITE: false})
  return h && Object.fromEntries([...h.matchAll(/<button[^>]*data-arg="([\w-]+)"[^>]*>/g)].map(([b, k]) => [k, b.includes('aria-disabled="true"') ? /data-tip-text="\[(\w+)\]"/.exec(b)[1] : null])) }
const during = {stage: 'PreWave', paused: false, inProgress: true, progress: 0.3, type: 'Hot'}, rest = {stage: 'None', paused: false, inProgress: false, progress: 0, type: null}
const all = (pause, start, next, back = next, key = 'pause') => ({'start-heat': start, 'start-cold': start, [key]: pause, 'next-stage': next, 'to-calm': back})
for (const type of ['Hot', 'Cold']) for (const stage of ['PreWave', 'Moving', 'Fadeout', 'Growback']) assert.deepEqual(buttons({...during, stage, type}), all(null, 'waveStartWhen', null))
assert.deepEqual(buttons(rest), all('wavePauseWhen', null, 'waveStageWhen'))
assert.deepEqual(buttons({...during, progress: 0.98}), all(null, 'waveStartWhen', 'err_waveStageEnding', null))
assert.deepEqual(buttons({...during, paused: true}), all(null, 'waveStartWhen', 'waveStageWhen', 'waveStageWhen', 'resume'))
for (const w of [null, {...during, inProgress: null}, {...during, paused: true, inProgress: false}, {...rest, inProgress: null}]) assert.deepEqual(buttons(w), all('wavePauseWhen', 'waveStartWhen', 'waveStageWhen'), JSON.stringify(w))
for (const [w, o, why] of [[during, {paused: true}, 'pausedAlone'], [null, {online: false}, 'err_gameState'], [rest, {locked: true}, 'settingsLockedShort']]) assert.deepEqual(buttons(w, o), all(why, why, why))
assert.deepEqual(buttons(during, {}, {running: true, stage: 'PreWave', error: null}), all('waveCalming', 'waveCalming', 'waveCalming'), 'one action at a time')
assert.equal(buttons(during, {admin: false}), ''); assert.equal(buttons(during, {SITE: true}), ''); assert.ok(!/ (?:title|disabled)[=> ]/.test(waveActions({waveLive: true, wave: null})))
// The return to calm: said under the buttons while it lasts, and why it stopped as long as the wave is there.
const line = (calming, wave = during) => /<p class="note wave-task[^>]*>([^<]*)/.exec(waveActions({waveLive: true, wave, waveCalming: calming}))?.[1] ?? null
assert.deepEqual([line(null), line({running: true, stage: 'Moving', error: null}), line({running: false, stage: 'Moving', error: null}), line({running: false, stage: 'Moving', error: 'stage_stuck'}), line({running: false, stage: 'Moving', error: 'stage_stuck'}, rest)], [null, '[waveCalming]', null, '[waveCalmStopped]', null])
// What is confirmed: a started wave is not announced on the screens of the players, for both kinds.
for (const [action, keys] of [['start-heat', ['waveStartHeatText', 'waveStartPlayers', 'waveStartCount']], ['start-cold', ['waveStartColdText', 'waveStartColdTimes', 'waveStartPlayers', 'waveStartCount']], ['next-stage', ['waveNextText', 'waveNextPlayers']], ['to-calm', ['waveToCalmText', 'waveNextPlayers']]]) assert.deepEqual([...p.api.waveConfirm(action)].slice(1), keys.map(k => '[' + k + ']'))
// Shortening a stage: two buttons after Cancel, each described by its own text; the smooth one is last, so it is the main one.
const asks = []
{
  const {askWave} = p.api, sent = [], shown = []; Object.assign(p, {lockedGuard: () => false, toast() {}, live() {}, api: async (url, o) => { sent.push({...o.body}); return {wave: null} }, modal: (title, html, actions) => shown.push({title, html, actions})})
  const ask = action => { askWave({dataset: {arg: action}, getAttribute: () => null}); return shown.at(-1) }
  for (const action of ['next-stage', 'to-calm']) asks.push(async () => {
    const m = ask(action); assert.deepEqual([...m.actions].map(a => [a.label, a.kind, a.describedBy]), [['[cancel]', 'ghost', undefined], ['[waveFast]', 'caution', 'wave-fast'], ['[waveSmooth]', 'caution', 'wave-smooth']])
    for (const [id, name] of [['smooth', 'waveSmooth'], ['fast', 'waveFast']]) assert.ok(m.html.includes(`<p><b>[${name}]</b><br><span id="wave-${id}">[${name}Text]</span></p>`)); assert.ok(!m.html.includes('title='))
    for (const a of m.actions.slice(1)) await a.run(); assert.deepEqual(sent.splice(0), [{action, speed: 'fast'}, {action, speed: 'smooth'}])
  })
  asks.push(async () => { const m = ask('pause'); assert.equal(m.actions.length, 2); await m.actions[1].run(); assert.deepEqual(sent.splice(0), [{action: 'pause'}]) })
}
// A cold wave: its own names, "about" for its durations, its progress, and nothing that counts down.
{
  const cold = o => { clock += 60000; const s = status({...during, type: 'Cold', substage: null, sinceLast: 1, worldTime: 900, pausedOnce: true, pausedWave: null, ageSec: 0, ...o}); return [s, waveModel(s)] }
  for (const [stage, id, k] of [['PreWave', 'coldAnnounce', 1], ['Moving', 'coldMoving', 2], ['Fadeout', 'coldFading', 3], ['Growback', 'coldLast', 4]]) {
    const [s, m] = cold({stage, progress: 0.42}), h = waveSection(s, m); assert.deepEqual([m.cold, m.idx, m.step.id, m.remaining, m.toEnd, m.next, m.announce], [true, k, id, null, null, null, null])
    assert.ok(h.includes('[blockWaveCold]') && h.includes('[waveExperimental]') && h.includes('[waveColdNote]') && h.includes(`[wave_d_${id}]`) && h.includes('[waveAbout]') && />0\.42</.test(h), stage)
    assert.ok(!/data-end|\[blockWave\]|\[waveSegFire\]|\[waveSegNight\]|\[waveFireEndsIn\]|\[waveMentionExact\]|--red/.test(h), stage); assert.equal((h.match(/class="seg /g) || []).length, 5)
    assert.deepEqual([...h.matchAll(/data-w="([^"]*)"/g)].map(x => Number(x[1])), [0, 1, 2, 3, 4].map(i => (i < k ? 100 : i === k ? 42 : 0)))
    assert.equal(wavePhaseTimer(m).sec, null)
  }
  assert.ok(waveSection(...cold({paused: true})).includes('[wavePausedNoteCold]'))
  // Its arrival is told by the game, and the announcement waited for before it no longer rings.
  p.S.alertTimes = {announce: clock + 60000 + 9e5}; collectAlertTimes(cold({stage: 'PreWave'})[1]); assert.deepEqual({...p.S.alertTimes}, {}); collectAlertTimes(cold({stage: 'Moving'})[1]); assert.deepEqual({...p.S.alertTimes}, {arrival: clock})
  // Afterwards the wait counts from the calm that was seen, not from the hour of an older save.
  const [, m] = cold({stage: 'None', type: null, inProgress: false, pausedOnce: false, worldTime: 900, calmSince: 890, pausedWave: {stage: 'Growback', progress: 0.99, worldTime: 885, type: 'Cold'}}); assert.deepEqual([m.idx, m.next.kind, Math.round(m.next.sec)], [0, 'estimated', 2390])
  const heat = waveModel(status({...during, substage: 'BeforeExplosion', sinceLast: 36, worldTime: 940, pausedOnce: true, pausedWave: null, ageSec: 0})); assert.ok(!heat.cold && Math.abs(wavePhaseTimer(heat).sec - 82.1) < 0.1, 'a fire wave started by hand keeps its warning and its countdown')
}
// The calm after a wave that was shortened or started by hand: the real actions (wave-live.cjs) and the real reader (live/wave.cjs) over a
// game that follows its course, and what the page shows every half second. From the end of the wave on, the bar starts at its beginning
// and the counts only go down, one second a second, towards the next wave.
{
  const {createWaveLive} = require('../../web/server/wave-live.cjs'), {createWave} = require('../../web/server/live/wave.cjs')
  const LENGTH = {PreWave: 120, Moving: 10, Fadeout: 80, Growback: 735}, ORDER = Object.keys(LENGTH), before = {PreWave: 0, Moving: 120, Fadeout: 130, Growback: 210}
  const SUBS = {PreWave: [[118.1 / 120, 'BeforeExplosion'], [1, 'AfterExplosion']], Fadeout: [[0.25, 'FireWave'], [0.625, 'Burning'], [1, 'Fading']], Growback: [[600 / 735, 'MoonPhase'], [615 / 735, 'RegrowthStart'], [1, 'Regrowth']]}
  /** stage, progress: where the game is; since: what it says of the last wave (null: counted from this one); saved: timer of the last save; read: seconds between two readings. */
  async function follow(what, {stage, progress, since = null, saved, act, speed}) {
    clock += 1e6; Object.assign(p.S, {alertTimes: {}})
    const g = {stage, at: progress * (LENGTH[stage] || 0), world: 50000, started: 50000 - (since ?? before[stage] + progress * LENGTH[stage]), ended: null}, seen = []
    const answer = (fn, a) => fn === 'GetWorldSubsystem' ? 'Wave_1' : fn === 'GetCurrentStage' ? 'EEnviroWaveStage::' + g.stage : fn === 'GetCurrentStageProgress' ? (g.stage === 'None' ? 0 : g.at / LENGTH[g.stage]) : fn === 'GetTimeSeconds' ? g.world
      : fn === 'GetTimeSinceLastWaveStarted' ? g.world - g.started : fn === 'GetCurrentWaveTypeName' ? 'Hot' : fn === 'IsWavePaused' ? false : fn === 'IsWaveInProgress' ? g.stage !== 'None'
        : fn === 'StartWave' ? void Object.assign(g, {stage: 'PreWave', at: 0}) : fn === 'ForceWaveStageProgress' ? void (g.at = a.InWaveProgress * LENGTH[g.stage]) : fn === 'K2_SetTimer' ? undefined : assert.fail(fn)
    const call = async (o, fn, a) => ({ReturnValue: answer(fn, a)}), now = () => clock
    const read = async (o, prop) => ({[prop]: (SUBS[g.stage] || []).find(([to]) => g.at / LENGTH[g.stage] < to)?.[1] || 'None'})
    const reader = createWave({now, every: ms => ms, game: () => ({online: true, since: 1, players: 1}), stopped: () => false, control: {call, read, soft: async f => f(), pausedNow: async () => false}})
    let half = 0
    async function pass(ms) {
      for (let k = 0; k < ms; k += 500) {
        clock += 500; half++; g.world += 0.5
        if (g.stage !== 'None') { g.at += 0.5; if (g.at >= LENGTH[g.stage]) { g.at = 0; g.stage = ORDER[ORDER.indexOf(g.stage) + 1] || 'None'; if (g.stage === 'None') g.ended = g.world } }
        if (half % 5 === 0) await reader.tick()
        if (half % 10 === 0 || !p.S.status) p.S.status = {...status(reader.view().wave), savedWave: {timer: {}, timerActor: saved, worldTime: 49900}}
        const m = waveModel(p.S.status), h = waveSection(p.S.status, m), v = k => Number(new RegExp(`data-${k}="([^"]*)"`).exec(h.slice(h.indexOf('k-calm')))[1])
        seen.push({world: g.world, over: g.ended !== null, calm: m.idx === 0, announce: m.announce?.sec, next: m.next?.sec, kind: m.next?.kind, bar: m.idx === 0 && m.announce ? v('w') : null})
      }
    }
    p.S.status = null; await reader.tick()
    const live = createWaveLive({call, again: reader.again, now, stepMs: 2000, sleep: ms => pass(ms)})
    await pass(12000); await live.apply({action: act, ...(speed ? {speed} : {})})
    while (live.calming()?.running) await new Promise(setImmediate)
    for (let n = 0; g.ended === null; n++) { assert.ok(n < 2000, what); await pass(1000) }
    await pass(60000)
    // What follows the last moment of the wave on the page.
    const from = seen.findLastIndex(x => !x.calm) + 1, calm = seen.slice(from)
    assert.ok(Math.abs(calm[0].world - g.ended) < 11, `${what}: the calm is shown ${calm[0].world - g.ended} s after its start`)
    for (const [i, x] of calm.entries()) {
      const at = `${what}, ${x.world - g.ended} s after the end`, last = calm[i - 1]
      assert.ok(x.bar < 3, `${at}: the bar is at ${x.bar} %`); assert.equal(x.kind, 'estimated', at)
      assert.ok(Math.abs(x.next - (g.ended + 2400 - x.world)) < 3 && Math.abs(x.announce - (x.next - 120)) < 0.01, `${at}: next wave in ${x.next} s`)
      if (last) assert.ok(x.bar >= last.bar && last.next - x.next > -0.01 && last.next - x.next < 3, `${at}: from ${last.next} s to ${x.next} s`)
    }
  }
  // The last save: written during the calm before (its wave is this one, or one still to come when this one was started by hand), or during the wave.
  const waiting = {nextTime: 49950, nextPhase: 0}, later = {nextTime: 51100, nextPhase: 0}, during = {nextTime: 50500, nextPhase: 3}
  for (const speed of ['smooth', 'fast']) {
    for (const [name, saved, since] of [['natural wave', waiting], ['saved during the wave', during], ['wave started by hand', later], ['wave the game does not count', later, 2400]]) {
      asks.push(() => follow(`${name}, last stage, ${speed}`, {stage: 'Growback', progress: 0.4, since, saved, act: 'next-stage', speed}))
      for (const stage of ['PreWave', 'Fadeout', 'Growback']) asks.push(() => follow(`${name}, back to calm from ${stage}, ${speed}`, {stage, progress: 0.3, since, saved, act: 'to-calm', speed}))
    }
  }
  asks.push(() => follow('started by hand, left alone', {stage: 'None', progress: 0, since: 1500, saved: {nextTime: 52000, nextPhase: 0}, act: 'start-heat'}))
}
asks.reduce((before, run) => before.then(run), Promise.resolve()).then(() => console.log('PASS: a paused wave stops the count, says why, and the count is right again after it'), e => { console.error(e); process.exit(1) })
