'use strict'
// Fire wave (CrEnviroWaveSubsystem): read-only, a few values every waveIntervalMs while the world runs, more often (waveCloseMs) while
// the wave is paused, and until the explosion of a wave that was paused: its end of the pause and its explosion are waited for.
// Nothing that changes a wave is ever called here. The actions of the administrators have their own file and its guard: ../wave-live.cjs.
const fs = require('node:fs')
const path = require('node:path')
const {WORLD, none, stripEnum} = require('./control.cjs')

// ctx: control (control.cjs), now, every (interval at the pace of the settings), game (last state of the game, from the supervisor),
// stopped.
function createWave({control, now, every, game, stopped}, {waveIntervalMs = 10000, waveCloseMs = 4000, waveLogFile = null} = {}) {
  const {call, read, soft, pausedNow} = control
  let waveData = null, waveObj = null, waveSession = null, waveTried = null, waveAt = 0, inWave = false
  let touchedAt = null // when an administrator last changed the wave (start, stage moved on): known until a reading made after it
  let last = null    // last reading during a wave: {stage, progress, worldTime, pausedOnce}, kept until the next wave
  // Wave record: a line when the stage or the substage changes, and at each game start. Kept under 2 MB.
  let lastWaveMark = null
  function recordWave(w, g, first) {
    if (!waveLogFile) return
    const mark = w.stage + '/' + (w.substage || '')
    if (!first && mark === lastWaveMark) return
    lastWaveMark = mark
    try {
      fs.mkdirSync(path.dirname(waveLogFile), {recursive: true})
      const line = JSON.stringify({at: new Date(w.readAt).toISOString(), start: first, stage: w.stage, substage: w.substage,
        progress: w.progress, sinceLast: w.sinceLast, worldTime: w.worldTime, type: w.type, paused: w.paused, players: Number(g.players) || 0}) + '\n'
      fs.appendFileSync(waveLogFile, line, {mode: 0o600})
      if (fs.statSync(waveLogFile).size > 2 * 1024 * 1024) {
        const kept = fs.readFileSync(waveLogFile, 'utf8').split('\n').filter(Boolean)
        fs.writeFileSync(waveLogFile, kept.slice(Math.floor(kept.length / 2)).join('\n') + '\n', {mode: 0o600})
      }
    } catch { /* the record is a help for research only */ }
  }

  // tries: the stage is asked again after the progress. When it has changed in between, the progress is the one of the next stage (a wave
  // about to end looked as if its last stage had just begun): everything is read again.
  async function readWave(tries = 3) {
    const Sub = '/Script/Engine.Default__SubsystemBlueprintLibrary'
    if (!waveObj) {
      const r = (await call(Sub, 'GetWorldSubsystem', {ContextObject: WORLD, Class: '/Script/Chimera.CrEnviroWaveSubsystem'})).ReturnValue
      if (none(r)) throw Error('The wave subsystem is not ready')
      waveObj = r
    }
    const stage = stripEnum((await call(waveObj, 'GetCurrentStage')).ReturnValue) || 'None'
    // The progress and the world time are read one right after the other, and the reading is dated between the two: the page counts
    // down from that instant, so a new reading never adds the time of the other calls to the countdown (it stalled at each reading).
    const t1 = now()
    const progress = (await call(waveObj, 'GetCurrentStageProgress')).ReturnValue
    // World time (seconds), the clock of CrWaveTimerActor.nextTime in the save. One read, optional: its absence leaves the rest intact.
    const worldTime = await soft(async () => (await call('/Script/Engine.Default__GameplayStatics', 'GetTimeSeconds', {WorldContextObject: WORLD})).ReturnValue)
    const readAt = Math.round((t1 + now()) / 2)
    if (tries > 1 && (stripEnum((await call(waveObj, 'GetCurrentStage')).ReturnValue) || 'None') !== stage) return readWave(tries - 1)
    const sinceLast = (await call(waveObj, 'GetTimeSinceLastWaveStarted')).ReturnValue
    const type = (await call(waveObj, 'GetCurrentWaveTypeName')).ReturnValue
    const paused = (await call(waveObj, 'IsWavePaused')).ReturnValue
    // Tells the page whether the pause can be offered; null when the game does not answer. The action asks the game again by itself.
    const inProgress = await soft(async () => (await call(waveObj, 'IsWaveInProgress')).ReturnValue)
    const prop = {PreWave: 'CurrentPreWaveSubstage', Fadeout: 'CurrentFadeoutSubstage', Growback: 'CurrentGrowbackSubstage'}[stage]
    const substage = prop ? stripEnum((await read(waveObj, prop))[prop]) : null
    return {stage, substage, progress: typeof progress === 'number' ? progress : null, sinceLast: typeof sinceLast === 'number' ? sinceLast : null,
      type: typeof type === 'string' && type !== 'None' ? type : null, paused: paused === true, inProgress: typeof inProgress === 'boolean' ? inProgress : null,
      worldTime: typeof worldTime === 'number' && Number.isFinite(worldTime) ? worldTime : null, readAt}
  }
  // pausedOnce: this wave was seen paused, or was started or moved on by an administrator: its times are no longer those of a wave left
  // alone. pausedWave: where the last wave was when it was last read, once it is over and only if it was paused or changed (or cold,
  // whose times no save tells): its end, and the next wave after it, are not those the save says.
  function keep(w) {
    if (waveData && w.readAt < waveData.readAt) return // a reading started before the last one kept
    const during = w.stage !== 'None', same = during && last && !last.over && !(w.stage === 'PreWave' && last.stage !== 'PreWave')
    const touched = touchedAt !== null && w.readAt >= touchedAt
    if (touched) touchedAt = null
    const pausedOnce = during && (w.paused || touched || Boolean(same && last.pausedOnce))
    if (during) last = {stage: w.stage, progress: w.progress, worldTime: w.worldTime, type: w.type, pausedOnce: pausedOnce || /cold/i.test(w.type || ''), over: false}
    else if (last) { if (touched && !last.over) last.pausedOnce = true; last.over = true }
    const pausedWave = !during && last && last.pausedOnce ? {stage: last.stage, progress: last.progress, worldTime: last.worldTime, type: last.type} : null
    // calmSince: world time when the calm was first seen after a wave, null when that was not seen (start of the game or of the interface).
    const calmSince = during || !waveData ? null : waveData.stage === 'None' ? waveData.calmSince : w.worldTime
    waveData = {...w, pausedOnce, pausedWave, calmSince}
  }
  const interval = () => (waveData && (waveData.paused || (waveData.pausedOnce && waveData.stage === 'PreWave')) ? Math.min(waveCloseMs, waveIntervalMs) : waveIntervalMs)
  // Called between two other calls (never in parallel): one read at the start of each game start, then
  // every interval() while a player is connected and the world time runs. Nothing when stopped or frozen.
  async function maybeWave() {
    const g = game()
    if (inWave || stopped() || !g || !g.online) return
    const first = waveSession !== g.since && waveTried !== g.since
    if (!first && !(((Number(g.players) || 0) > 0 || !waveData) && now() - waveAt >= every(interval()))) return
    inWave = true
    try {
      waveAt = now(); waveTried = g.since
      if (!first && await pausedNow()) return
      keep(await readWave())
      recordWave(waveData, g, first)
      waveSession = g.since
    } catch { waveObj = null } finally { inWave = false }
  }

  return {
    tick: maybeWave,
    // Read at once, out of turn: the wave has just been changed from the interface. null when the game does not answer.
    // touched: it was started or moved on, its times are no longer those of a natural wave.
    async again({touched = false} = {}) {
      if (touched) touchedAt = now()
      const g = game()
      if (stopped() || !g || !g.online) return null
      try {
        const w = await readWave()
        if (game()?.since !== g.since) return null
        keep(w)
        return this.view()
      } catch { waveObj = null; return null }
    },
    reset() { last = null; touchedAt = null; waveObj = null; waveData = null; waveSession = null; waveTried = null },
    // Instant: the last values read. ageSec is the age of the reading.
    view() {
      if (!waveData) return {available: false, error: 'The wave has not been read yet', wave: null}
      const {readAt, ...wave} = waveData
      return {available: true, wave: {...wave, ageSec: Math.max(0, Math.round((now() - readAt) / 100) / 10)}}
    },
  }
}

module.exports = {createWave}
