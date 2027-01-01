'use strict'
const assert = require('node:assert/strict')
const WT = require('../../web/public/js/wavetimes.js')
const near = (a, b, m, e = 0.01) => assert.ok(Math.abs(a - b) < e, `${m}: ${a} vs ${b}`)

// Real values of the save written during a wave (build 27247824).
const DURING = { wave: 'Heat', stage: 'Growback', progress: 0.814, settings: {
  waveSpeed: 160000, waveStartPosition: -1200000, waveEndPosition: 400000, preWaveDuration: 120, waveFadeoutFireWaveDuration: 20,
  waveFadeoutBurningDuration: 30, waveFadeoutFadingDuration: 30, waveGrowbackMoonPhaseDuration: 600, waveGrowbackRegrowthStartDuration: 15,
  waveGrowbackRegrowthDuration: 120, wavePreWaveExplosionDuration: 118.1 } }
// A save written between two waves: wrong default settings that must never be used.
const BETWEEN = { wave: 'None', stage: 'None', progress: 0, settings: {
  waveSpeed: 10000, preWaveDuration: 60, wavePreWaveExplosionDuration: 58.1, waveFadeoutFireWaveDuration: 20, waveFadeoutBurningDuration: 60,
  waveFadeoutFadingDuration: 60, waveGrowbackMoonPhaseDuration: 180 } }

// ---- Durations -------------------------------------------------------------------------
{
  const d = WT.durations(DURING)
  assert.equal(d.fromSave, true)
  near(d.moving, 10, 'moving = (400000 - -1200000) / 160000')
  near(d.explosionAt, 118.1, 'explosion instant'); near(d.pre, 120, 'pre')
  assert.deepEqual(WT.durations({ ...DURING, wave: 'Cold', settings: { ...DURING.settings, preWaveDuration: 60 } }), WT.durations(null), 'a save written during a cold wave gives no durations of a heat wave')
  const b = WT.durations(BETWEEN)
  assert.equal(b.fromSave, false, 'a waiting save gives no durations')
  near(b.pre, 120, 'constants'); near(b.moon, 600, 'constants moon'); near(b.moving, 10, 'constants moving')
  assert.deepEqual({ ...WT.durations(null), fromSave: 0 }, { ...b, fromSave: 0 })
  near(WT.afterArrival(d), 825, 'cycle after the arrival')
  const s = WT.steps(d), by = Object.fromEntries(s.map(x => [x.id, x]))
  near(by.announce.dur, 118.1, 'announce is 118.1 s, not 120'); near(by.explosion.dur, 1.9, 'explosion is 1.9 s, not 118.1')
  near(by.moving.dur, 10, 'moving step'); near(by.fire.dur, 20, 'fire'); near(by.burnt.dur, 30, 'burning'); near(by.fading.dur, 30, 'fading')
  near(by.night.dur, 600, 'moon phase'); near(by.regrowth.dur, 135, 'regrowth start + regrowth')
  near(s.filter(x => x.stage === 'Growback')[0].stageTotal, 735, 'growback total')
  // A weird setting (explosion after the end of the stage) is held back
  near(WT.durations({ wave: 'Heat', settings: { preWaveDuration: 100, wavePreWaveExplosionDuration: 500 } }).explosionAt, 100, 'explosion instant within PreWave')
}

// ---- Waits by frequency ----------------------------------------------------------------
{
  assert.deepEqual(WT.wait('Normal', 2400), { sec: 2400, confirmed: true })
  assert.deepEqual(WT.wait('Often', 2400), { sec: 1200, confirmed: true })
  assert.deepEqual(WT.wait('Rarely', null), { sec: 4800, confirmed: false })
  assert.deepEqual(WT.wait(undefined, 2400), { sec: 2400, confirmed: true })
  assert.equal(WT.wait('Weird', 0), null); assert.equal(WT.wait(undefined, undefined), null)
}

// ---- Position in the strip, stage by stage -------------------------------------------------
{
  const d = WT.durations(null)
  const at = (stage, sub, p) => WT.locate(d, stage, sub, p)
  // Real save: Growback 0.814 -> 598.3 s in: MoonPhase, 1.7 s left in it, 136.7 s to the end of the regrowth
  const r = at('Growback', null, 0.814)
  assert.equal(r.step.id, 'night'); near(r.stepLeft, 1.71, 'night left', 0.02); near(r.stageLeft, 136.71, 'stage left', 0.02); near(r.toEnd, 136.71, 'to end', 0.02)
  assert.equal(at('Growback', 'RegrowthStart', 0.83).step.id, 'regrowth', 'substage wins')
  near(at('Growback', 'Regrowth', 0.9).stepLeft, 135 - (0.9 * 735 - 600), 'regrowth left')
  near(at('Growback', 'MoonPhase', 0).stepLeft, 600, 'night just started'); near(at('Growback', 'MoonPhase', 0).toEnd, 735, 'full growback to go')
  near(at('Growback', 'Regrowth', 1).stepLeft, 0, 'end'); near(at('Growback', 'Regrowth', 1).toEnd, 0, 'end of the wave')
  // PreWave: announce 0 to 118.1, explosion 118.1 to 120
  let x = at('PreWave', 'BeforeExplosion', 0.5)
  assert.equal(x.step.id, 'announce'); near(x.stepLeft, 118.1 - 60, 'announce left'); near(x.stageLeft, 60, 'prewave left'); near(x.toEnd, 945 - 60, 'to end from mid announce')
  x = at('PreWave', null, 0.995)
  assert.equal(x.step.id, 'explosion', 'no substage: progress decides'); near(x.stepLeft, 120 - 119.4, 'explosion left')
  assert.equal(at('PreWave', null, 0.3).step.id, 'announce')
  // Moving: 10 s
  x = at('Moving', null, 0.4)
  assert.equal(x.step.id, 'moving'); near(x.stepLeft, 6, 'moving left'); near(x.toEnd, 821, 'to end from moving (4 s in)')
  near(at('Moving', null, 0).toEnd, 825, 'at the arrival of the front: 825 s to go')
  // Fadeout: 80 s
  x = at('Fadeout', 'FireWave', 0.1)
  assert.equal(x.step.id, 'fire'); near(x.stepLeft, 12, 'fire left'); near(x.stageLeft, 72, 'fadeout left'); near(x.toEnd, 735 + 72, 'fadeout to end')
  x = at('Fadeout', 'Burning', 0.5)
  assert.equal(x.step.id, 'burnt'); near(x.stepLeft, 50 - 40, 'burning left')
  x = at('Fadeout', 'Fading', 0.75)
  assert.equal(x.step.id, 'fading'); near(x.stepLeft, 80 - 60, 'fading left')
  assert.equal(at('Fadeout', null, 0.2).step.id, 'fire', 'progress only: 16 s in is still the fire')
  assert.equal(at('Fadeout', null, 0.3).step.id, 'burnt', 'progress only: 24 s in is burning')
  // calm and unknown
  assert.equal(at('None', null, 0).idx, 0); assert.equal(at('None', null, 0).stepLeft, null)
  assert.equal(at('Nope', null, 0), null)
  // no progress: no time
  assert.equal(at('Fadeout', 'Burning', null).stepLeft, null)
  // progress out of range is held
  near(at('Growback', null, 4).stageLeft, 0, 'progress above 1')
}

// ---- Next wave, from the timer actor -----------------------------------------------------------
{
  const d = WT.durations(null), w = WT.wait('Normal', 2400)
  // Waiting save: nextTime 66920.1, world 66709.1 in the save (211 s), nextWaveTimer 211.1
  const waiting = { nextTime: 66920.1, nextPhase: 0 }
  let s = WT.schedule({ d, actor: waiting, saveWorld: 66709.1, worldNow: 66709.1 + 100, wait: w })
  assert.equal(s.kind, 'exact'); near(s.arrivalIn, 111, 'arrival in 111 s'); near(s.announceIn, -9, 'announce already started 9 s ago')
  s = WT.schedule({ d, actor: waiting, saveWorld: 66709.1, worldNow: 66709.1, wait: w })
  near(s.announceIn, 91, 'announce 120 s before the arrival'); near(s.arrivalIn, 211, 'arrival')
  // Same without wait: still exact (the wait is not needed)
  assert.equal(WT.schedule({ d, actor: waiting, saveWorld: 66709.1, worldNow: 66709.1, wait: null }).kind, 'exact')
  // No world time now: as of the save
  s = WT.schedule({ d, actor: waiting, saveWorld: 66709.1, worldNow: null, wait: w })
  assert.equal(s.kind, 'save'); near(s.arrivalIn, 211, 'as of the save'); near(s.announceIn, 91, 'announce as of the save')
  // A wave came after the save: end of regrowth = arrival + 825, next arrival = that + 2400 (estimated)
  s = WT.schedule({ d, actor: waiting, saveWorld: 66709.1, worldNow: 66920.1 + 1000, wait: w })
  assert.equal(s.kind, 'estimated'); near(s.arrivalIn, 66920.1 + 825 + 2400 - (66920.1 + 1000), 'estimated arrival', 0.01); near(s.announceIn, s.arrivalIn - 120, 'announce')
  assert.equal(s.skipped, 0)
  // Save written during a wave (real values): nextTime 67745.76 = end of regrowth, world 67609.18
  const during = { nextTime: 67745.7578125, nextPhase: 3, bPause: false }
  s = WT.schedule({ d, actor: during, saveWorld: 67609.18, worldNow: 67609.18 + 50, wait: w })
  assert.equal(s.kind, 'estimated'); near(s.arrivalIn, 67745.7578125 + 2400 - (67609.18 + 50), 'arrival = end of regrowth + wait')
  // Measured: the game rearmed 73202.8 -> 75603.3 (73202.8 + 2400 within 0.5 s)
  s = WT.schedule({ d, actor: { nextTime: 73202.8, nextPhase: 3 }, worldNow: 73202.8, wait: w })
  near(s.arrivalIn, 2400, 'right at the end of the wave: the wait', 0.001)
  // Measured at 13:02 (StartWave): Moving gives nextPhase 1, nextTime = end of Moving (68177.45);
  // Fadeout gives nextPhase 2, nextTime = end of Fadeout (68257.54 = 68177.45 + 80)
  s = WT.schedule({ d, actor: { nextTime: 68177.453125, nextPhase: 1 }, worldNow: 68170, wait: w })
  near(s.arrivalIn, 68177.453125 + 80 + 735 + 2400 - 68170, 'Moving: end of Moving + Fadeout + Growback + wait', 0.001)
  s = WT.schedule({ d, actor: { nextTime: 68257.539062, nextPhase: 2 }, worldNow: 68180, wait: w })
  near(s.arrivalIn, 68257.539062 + 735 + 2400 - 68180, 'Fadeout: end of Fadeout + Growback + wait', 0.001)
  assert.equal(WT.schedule({ d, actor: { nextTime: 1, nextPhase: 7 }, worldNow: 5, wait: w }), null)
  // A save during a wave seen without a world time now: nothing exact is claimed
  assert.equal(WT.schedule({ d, actor: during, saveWorld: 67609.18, worldNow: null, wait: w }), null)
  // Long absence: several cycles passed since the save, the estimate stays in the future
  s = WT.schedule({ d, actor: during, worldNow: 67745.76 + 2400 + (825 + 2400) * 2 + 100, wait: w })
  assert.equal(s.skipped, 3); assert.ok(s.arrivalIn > 0 && s.arrivalIn <= 825 + 2400, 'arrival in the next cycle: ' + s.arrivalIn)
  // Other frequencies change the wait only
  s = WT.schedule({ d, actor: during, worldNow: 67745.76, wait: WT.wait('Often') })
  near(s.arrivalIn, 1200, 'Often: 20 min'); near(WT.schedule({ d, actor: during, worldNow: 67745.76, wait: WT.wait('Rarely') }).arrivalIn, 4800, 'Rarely: 80 min')
  // Old save without timer actor: the timer of the save
  s = WT.schedule({ d, actor: null, waiting: true, timerLeft: 211.1, worldNow: 5, wait: w })
  assert.equal(s.kind, 'save'); near(s.arrivalIn, 211.1, 'nextWaveTimer'); near(s.announceIn, 91.1, 'minus 120')
  assert.equal(WT.schedule({ d, actor: null, waiting: false, timerLeft: 211, wait: w }), null)
  assert.equal(WT.schedule({ d, actor: null }), null)
  // During a wave, live: the next arrival is the end of the regrowth plus the wait
  const loc = WT.locate(d, 'Growback', 'MoonPhase', 0.814)
  near(WT.afterWave(loc.toEnd, w).arrivalIn, 136.71 + 2400, 'next arrival from a live wave', 0.02)
  assert.equal(WT.afterWave(null, w), null); assert.equal(WT.afterWave(10, null), null)
}
// ---- The place moves on without a new reading (offset, at) ---------------------------------
{
  const d = WT.durations(DURING)
  // Calm: no offset; the start of the announcement is 0.
  assert.equal(WT.offset(d, WT.locate(d, 'None')), null)
  assert.equal(WT.at(d, 0).step.id, 'announce')
  // Reading in the announcement, 9 s in: 120 s later it is the moving front, then the fire, then the night.
  const ann = WT.locate(d, 'PreWave', 'BeforeExplosion', 9 / 120)
  near(WT.offset(d, ann), 9, 'offset of the reading')
  assert.equal(WT.at(d, 9 + 108).step.id, 'announce', 'still announced 1 s before the explosion')
  assert.equal(WT.at(d, 9 + 110).step.id, 'explosion', 'explosion at 118.1 s')
  const mv = WT.at(d, 9 + 115)
  assert.equal(mv.step.id, 'moving'); near(mv.stepLeft, 6, 'moving: 4 s done out of 10')
  assert.equal(WT.at(d, 120 + 10 + 5).step.id, 'fire')
  assert.equal(WT.at(d, 120 + 10 + 20 + 1).step.id, 'burnt')
  assert.equal(WT.at(d, 120 + 10 + 80 + 1).step.id, 'night')
  // Same place, read or computed: the time left to the end agrees.
  near(WT.at(d, WT.offset(d, ann)).toEnd, ann.toEnd, 'at(offset(x)) = x')
  // Past the end of the regrowth: the calm again.
  assert.equal(WT.at(d, 120 + 825 + 1).idx, 0)
  assert.equal(WT.at(d, null), null)
}
// ---- A wave that was paused ----------------------------------------------------------------
{
  const d = WT.durations(DURING), ann = WT.locate(d, 'PreWave', 'BeforeExplosion', 110 / 120)
  assert.equal(WT.follow(d, WT.locate(d, 'None'), 5), null)
  // Left alone, the strip moves on by itself; after a pause it stops at the explosion until the game says that it has happened.
  assert.equal(WT.follow(d, ann, 9).loc.step.id, 'explosion')
  near(WT.follow(d, ann, 5, true).loc.stepLeft, 3.1, 'counted down as usual before'); assert.equal(WT.follow(d, ann, 5, true).held, false)
  const f = WT.follow(d, ann, 14, true)
  assert.deepEqual([f.held, f.loc.idx, f.loc.step.id, f.loc.stepLeft], [true, ann.idx, 'announce', 0]); near(f.loc.stageLeft, 1.9, 'the explosion is the end of the count'); near(f.loc.toEnd, 1.9 + 825, 'end of the wave')
  // The game itself still before the explosion, its progress past it: held too.
  assert.equal(WT.follow(d, WT.locate(d, 'PreWave', 'BeforeExplosion', 1), 0, true).held, true)
  assert.equal(WT.follow(d, WT.locate(d, 'Moving', null, 0.5), 7, true).loc.step.id, 'fire', 'the steps after it follow the count')
  // The calm after it: from its real end, until a later save gives the time of the game.
  const w = WT.wait('Normal'), ended = WT.endOf(d, { stage: 'Growback', progress: 0.9, worldTime: 5000 }), actor = { nextTime: 4300, nextPhase: 0 }
  near(ended, 5073.5, 'end from the last reading'); assert.equal(WT.endOf(d, { stage: 'Growback', progress: 0.9, worldTime: null }), null); assert.equal(WT.endOf(d, null), null)
  const s = WT.schedule({ d, actor, saveWorld: 4000, worldNow: 5100, wait: w, ended }); assert.equal(s.kind, 'estimated'); near(s.arrivalIn, 5073.5 + 2400 - 5100, 'arrival after the real end')
  near(WT.schedule({ d, actor, saveWorld: 4000, worldNow: 5100, wait: w }).arrivalIn, 4300 + 825 + 2400 - 5100, 'a wave left alone: unchanged')
  assert.equal(WT.schedule({ d, actor: { nextTime: 7480, nextPhase: 0 }, saveWorld: 5090, worldNow: 5100, wait: w, ended }).kind, 'exact')
  near(WT.schedule({ d, actor: { nextTime: 5600, nextPhase: 3 }, saveWorld: 5075, worldNow: 5100, wait: w, ended }).arrivalIn, 5073.5 + 2400 - 5100, 'a save written during the wave, although after its counted end')
}
// The planet of the map in 3D, along a fire wave.
{
  const d = WT.durations(null), at = (id, toEnd = null, more = {}) => WT.planet({ step: { id }, toEnd, d, ...more }), whole = d.moon + d.regrowStart + d.regrow
  for (const calm of [WT.planet(null), at('calm'), at('announce'), at('fire', null, { cold: true })]) assert.deepEqual(calm, { grow: 1, fire: 0 })
  assert.deepEqual(at('fire'), { grow: 0, fire: 1 }); assert.deepEqual(at('burnt'), { grow: 0, fire: .8 })
  assert.deepEqual([at('night', whole), at('regrowth', whole / 4), at('regrowth', 0)].map(p => [p.grow, p.fire]), [[0, 0], [.75, 0], [1, 0]])
}
console.log('wavetimes.test.cjs: all tests passed')
