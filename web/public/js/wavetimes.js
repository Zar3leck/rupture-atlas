'use strict'
// Times of a fire wave (heat wave), computed from what the game gives: the durations of each phase,
// the timer actor of the save (CrWaveTimerActor), the world time and the live stage and progress.
// Pure functions of seconds, so they can be tested without a browser (see tests/web/wavetimes.test.cjs).
//
// Measured on build 27247824:
//  - nextTime is an absolute world time. nextPhase 0 (waiting): the wave front arrives at nextTime and the
//    announcement starts preWaveDuration (120 s) before. During a wave it is the end of the current phase:
//    nextPhase 1 end of Moving, 2 end of Fadeout, 3 end of the regrowth (during the announcement it stays 0);
//    at the end of the wave the game rearms nextTime = old nextTime + the wait of the frequency.
//  - A heat wave lasts, from the start of the announcement: PreWave 120 s (BeforeExplosion 0 to 118.1 s,
//    AfterExplosion 118.1 to 120 s), Moving 10 s, Fadeout 80 s (FireWave 20, Burning 30, Fading 30),
//    Growback 735 s (MoonPhase 600, RegrowthStart 15, Regrowth 120). After the arrival of the front: 825 s.
//  - GetCurrentStageProgress goes from 0 to 1 over the whole stage.
//  - A save written between two waves holds default settings (60, 58.1, 20, 60, 180...) that are NOT the
//    durations of a heat wave: they are taken only when EnviroWave.wave is not "None".
const WaveTimes = (() => {
  const DEFAULTS = { pre: 120, explosionAt: 118.1, moving: 10, fire: 20, burning: 30, fading: 30, moon: 600, regrowStart: 15, regrow: 120 }
  // Wait between two waves by fireWaveFrequency. Normal and Often measured, Rarely not yet.
  const WAITS = { Often: 1200, Normal: 2400, Rarely: 4800 }
  // Cold wave: a feature the game has not finished. Measured once, to the nearest minute or so: shown as "about", never
  // counted down. Its place comes from the progress the game gives, over the whole stage.
  const COLD = { PreWave: 60, Moving: 190, Fadeout: 540, Growback: 720 }
  const isCold = type => /cold/i.test(typeof type === 'string' ? type : '')
  const num = v => typeof v === 'number' && Number.isFinite(v)
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v))

  // Durations of a heat wave. The settings of the save count only when it was written during a wave.
  function durations(wave) {
    const c = wave && typeof wave === 'object' && wave.wave && wave.wave !== 'None' && !isCold(wave.wave) && wave.settings && typeof wave.settings === 'object' ? wave.settings : null
    const get = (k, d) => (c && num(c[k]) && c[k] >= 0 ? c[k] : d)
    const pre = get('preWaveDuration', DEFAULTS.pre)
    const moving = c && num(c.waveSpeed) && c.waveSpeed > 0 && num(c.waveStartPosition) && num(c.waveEndPosition) && c.waveEndPosition > c.waveStartPosition
      ? (c.waveEndPosition - c.waveStartPosition) / c.waveSpeed : DEFAULTS.moving
    return {
      pre, explosionAt: Math.min(pre, get('wavePreWaveExplosionDuration', DEFAULTS.explosionAt)), moving,
      fire: get('waveFadeoutFireWaveDuration', DEFAULTS.fire), burning: get('waveFadeoutBurningDuration', DEFAULTS.burning), fading: get('waveFadeoutFadingDuration', DEFAULTS.fading),
      moon: get('waveGrowbackMoonPhaseDuration', DEFAULTS.moon), regrowStart: get('waveGrowbackRegrowthStartDuration', DEFAULTS.regrowStart), regrow: get('waveGrowbackRegrowthDuration', DEFAULTS.regrow),
      fromSave: Boolean(c),
    }
  }

  // The strip of steps. from/to: seconds from the start of the stage; dur: length of the step; stageStart: seconds from
  // the start of the announcement; stageTotal: length of the stage. The calm step has no length.
  function steps(d) {
    const fade = d.fire + d.burning + d.fading, grow = d.moon + d.regrowStart + d.regrow
    const list = [
      { id: 'calm', stage: 'None', sub: [], from: 0, to: 0, stageStart: 0, stageTotal: 0 },
      { id: 'announce', stage: 'PreWave', sub: ['BeforeExplosion'], from: 0, to: d.explosionAt, stageStart: 0, stageTotal: d.pre },
      { id: 'explosion', stage: 'PreWave', sub: ['AfterExplosion'], from: d.explosionAt, to: d.pre, stageStart: 0, stageTotal: d.pre },
      { id: 'moving', stage: 'Moving', sub: [], from: 0, to: d.moving, stageStart: d.pre, stageTotal: d.moving },
      { id: 'fire', stage: 'Fadeout', sub: ['FireWave'], from: 0, to: d.fire, stageStart: d.pre + d.moving, stageTotal: fade },
      { id: 'burnt', stage: 'Fadeout', sub: ['Burning'], from: d.fire, to: d.fire + d.burning, stageStart: d.pre + d.moving, stageTotal: fade },
      { id: 'fading', stage: 'Fadeout', sub: ['Fading'], from: d.fire + d.burning, to: fade, stageStart: d.pre + d.moving, stageTotal: fade },
      { id: 'night', stage: 'Growback', sub: ['MoonPhase'], from: 0, to: d.moon, stageStart: d.pre + d.moving + fade, stageTotal: grow },
      { id: 'regrowth', stage: 'Growback', sub: ['RegrowthStart', 'Regrowth'], from: d.moon, to: grow, stageStart: d.pre + d.moving + fade, stageTotal: grow },
    ]
    for (const s of list) s.dur = s.to - s.from
    return list
  }
  // The same strip for a cold wave: one step a stage. dur is approximate.
  function coldSteps() {
    return [{ id: 'calm', stage: 'None', sub: [], dur: 0 }, { id: 'coldAnnounce', stage: 'PreWave' }, { id: 'coldMoving', stage: 'Moving' }, { id: 'coldFading', stage: 'Fadeout' }, { id: 'coldLast', stage: 'Growback' }]
      .map(s => ({ sub: [], dur: COLD[s.stage] || 0, ...s }))
  }
  // Seconds from the arrival of the wave front (end of PreWave) to the end of the regrowth: 825 s.
  const afterArrival = d => d.moving + d.fire + d.burning + d.fading + d.moon + d.regrowStart + d.regrow

  // Seconds between two waves: the setting of the game, else the wait written in the save.
  // confirmed: false for the two values that were never measured (Often, Rarely).
  function wait(frequency, savedWait) {
    if (Object.hasOwn(WAITS, frequency)) return { sec: WAITS[frequency], confirmed: frequency === 'Normal' || frequency === 'Often' }
    if (num(savedWait) && savedWait > 0) return { sec: savedWait, confirmed: true }
    return null
  }

  // Where a stage, substage and progress (0 to 1 over the whole stage) put us in the strip.
  // The substage wins when the game gives it; else the progress decides. Times are as of the reading.
  function locate(d, stage, substage, progress) {
    const all = steps(d)
    if (stage === 'None' || !stage) return { idx: 0, step: all[0], stepLeft: null, stageLeft: null, toEnd: null }
    const inStage = all.filter(s => s.stage === stage)
    if (!inStage.length) return null
    const total = inStage[0].stageTotal
    const p = num(progress) ? clamp(progress, 0, 1) : null
    const elapsed = p == null ? null : p * total
    let step = substage ? inStage.find(s => s.sub.includes(substage)) : null
    if (!step && elapsed != null) step = inStage.find(s => elapsed < s.to) || inStage[inStage.length - 1]
    if (!step) step = inStage[0]
    const end = d.pre + afterArrival(d)
    return {
      idx: all.indexOf(step), step,
      stepLeft: elapsed == null ? null : clamp(step.to - elapsed, 0, step.dur),
      stageLeft: elapsed == null ? null : Math.max(0, total - elapsed),
      toEnd: elapsed == null ? null : Math.max(0, end - (step.stageStart + elapsed)),
    }
  }

  // Time before the next wave, from the timer actor of the save and the world time.
  //  o.d: durations; o.actor {nextTime, nextPhase}; o.saveWorld: world time of the save; o.worldNow: world time now (live) or null;
  //  o.ended: world time of the end of the last wave when it was paused (its times are later than the save says), or null;
  //  o.wait: seconds between two waves or null; o.timerLeft: EnviroWaveTimer.nextWaveTimer, o.waiting: bWaitingForNextWave (older fallback).
  // Gives {kind, announceIn, arrivalIn, skipped} or null. Seconds can be zero or negative: "soon".
  //  kind 'exact'     the save is a waiting one and its time is still ahead: exact at the second.
  //  kind 'estimated' a wave started since the save, or the save was written during a wave: the arrival is
  //                   the end of the regrowth plus the wait. Exact again when a later save in waiting confirms it.
  //  kind 'save'      no world time now: the value as of the save only.
  function schedule(o) {
    const a = o.actor && num(o.actor.nextTime) && num(o.actor.nextPhase) ? o.actor : null
    const pre = o.d.pre, after = afterArrival(o.d)
    // Until a save written after that wave gives the time of the game again. One that still names a phase of a wave was written during it,
    // whatever its hour: `ended` is a count, a few seconds off at most.
    const savedSince = num(o.saveWorld) && o.saveWorld > o.ended && !(a && a.nextPhase !== 0)
    if (num(o.ended) && num(o.worldNow) && o.wait && !savedSince) {
      let arrival = o.ended + o.wait.sec, skipped = 0
      while (arrival <= o.worldNow && skipped < 1000) { arrival += after + o.wait.sec; skipped++ }
      return { kind: 'estimated', announceIn: arrival - pre - o.worldNow, arrivalIn: arrival - o.worldNow, skipped }
    }
    if (a) {
      if (num(o.worldNow)) {
        if (a.nextPhase === 0 && a.nextTime > o.worldNow) return { kind: 'exact', announceIn: a.nextTime - pre - o.worldNow, arrivalIn: a.nextTime - o.worldNow, skipped: 0 }
        // nextTime is the end of the phase given by nextPhase (measured 14 December 2026 at 13:02): 0 arrival of the front,
        // 1 end of Moving, 2 end of Fadeout, 3 end of the regrowth.
        const fade = o.d.fire + o.d.burning + o.d.fading, grow = o.d.moon + o.d.regrowStart + o.d.regrow
        const endRegrowth = { 0: a.nextTime + after, 1: a.nextTime + fade + grow, 2: a.nextTime + grow, 3: a.nextTime }[a.nextPhase] ?? null
        if (endRegrowth != null && o.wait) {
          let arrival = endRegrowth + o.wait.sec, skipped = 0
          // Several waves may have passed since the save (long absence): count the cycles that fit.
          while (arrival <= o.worldNow && skipped < 1000) { arrival += after + o.wait.sec; skipped++ }
          return { kind: 'estimated', announceIn: arrival - pre - o.worldNow, arrivalIn: arrival - o.worldNow, skipped }
        }
        return null
      }
      if (a.nextPhase === 0 && num(o.saveWorld)) return { kind: 'save', announceIn: a.nextTime - pre - o.saveWorld, arrivalIn: a.nextTime - o.saveWorld, skipped: 0 }
    }
    if (!a && o.waiting && num(o.timerLeft)) return { kind: 'save', announceIn: o.timerLeft - pre, arrivalIn: o.timerLeft, skipped: 0 }
    return null
  }

  // During a wave: the next arrival is the end of the regrowth plus the wait (an estimate).
  const afterWave = (toEnd, w) => (num(toEnd) && w ? { kind: 'estimated', arrivalIn: toEnd + w.sec } : null)

  // Seconds since the start of the announcement for a place given by locate (null: calm, or progress unknown).
  function offset(d, loc) {
    if (!loc || !loc.idx || !num(loc.stageLeft)) return null
    return loc.step.stageStart + loc.step.stageTotal - loc.stageLeft
  }
  // The place t seconds after the start of the announcement: the next step follows without waiting for a new reading of the game.
  // Past the end of the regrowth, the calm.
  function at(d, t) {
    if (!num(t)) return null
    const x = Math.max(0, t)
    if (x >= d.pre + afterArrival(d)) return locate(d, 'None')
    const step = steps(d).find(s => s.stage !== 'None' && x >= s.stageStart && x < s.stageStart + s.stageTotal)
    return step ? locate(d, step.stage, null, (x - step.stageStart) / step.stageTotal) : locate(d, 'None')
  }

  // The place `advance` seconds after a reading, {loc, held}, or null (calm, or progress unknown). wait: the announcement does not end by
  // the count alone. After a pause of the wave the explosion came about 10 s after our count: the count stops at
  // the explosion, and the next reading of the game says that it has happened.
  function follow(d, loc, advance, wait = false) {
    const t0 = offset(d, loc)
    if (t0 == null) return null
    const next = at(d, t0 + advance)
    if (!wait || loc.step.id !== 'announce' || next.idx === loc.idx) return { loc: next, held: false }
    const s = loc.step
    return { held: true, loc: { idx: loc.idx, step: s, stepLeft: 0, stageLeft: s.stageTotal - s.to, toEnd: d.pre + afterArrival(d) - (s.stageStart + s.to) } }
  }
  // World time of the end of a wave, from its last reading {stage, progress, worldTime}; null when it is not known.
  function endOf(d, r) {
    const loc = r && num(r.worldTime) ? locate(d, r.stage, null, r.progress) : null
    return loc && num(loc.toEnd) ? r.worldTime + loc.toEnd : null
  }

  // Length of the calm in progress, for its bar: `left` is the countdown of the next announcement, so the bar is full exactly when it
  // ends, however long the last wave lasted (paused, or cut short: the calm can then be longer than `usual`, the wait of the settings).
  //  elapsed: seconds since the calm began, when that was seen; since: seconds since the last wave began, for want of better.
  function calmLength(left, usual, elapsed, since) {
    if (num(elapsed) && elapsed >= 0) return elapsed + left
    if (left <= usual) return usual
    return num(since) && since > 0 ? since + left : left
  }

  /**
   * What a fire wave leaves of the planet, for the map in 3D: {grow: 0 bare to 1 alive, fire: 0 to 1}. Burnt from the passage of the fire on;
   * then the progress of the regrowth of the game, over its whole stage (the night, then the growth). A cold wave burns nothing.
   */
  function planet(m) {
    const id = m && m.step && !m.cold ? m.step.id : 'calm', d = m && m.d
    if (id === 'night' || id === 'regrowth') {
      const whole = d ? d.moon + d.regrowStart + d.regrow : 0
      return { grow: num(m.toEnd) && whole > 0 ? Math.min(1, Math.max(0, 1 - m.toEnd / whole)) : id === 'night' ? .4 : .9, fire: 0 }
    }
    return { moving: { grow: .5, fire: .5 }, fire: { grow: 0, fire: 1 }, burnt: { grow: 0, fire: .8 }, fading: { grow: 0, fire: .4 } }[id] || { grow: 1, fire: 0 }
  }
  return { planet, DEFAULTS, WAITS, COLD, isCold, durations, steps, coldSteps, afterArrival, wait, locate, schedule, afterWave, offset, at, follow, endOf, calmLength }
})()
if (typeof module !== 'undefined' && module.exports) module.exports = WaveTimes
