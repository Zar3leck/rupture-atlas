'use strict';
// The wave paused, resumed, started, moved on and brought back to calm while the game runs.
// Checked on the running game, build 27247824, during the announcement of a natural wave: PauseCurrentWave stops the progress of the wave
// (the same 3 s and 15 s later), ResumeCurrentWave lets it go on. The world keeps running meanwhile.
// DANGER, measured the same day: PauseCurrentWave without a wave to pause CRASHES the server (access violation in
// UCrEnviroWaveSubsystem::PauseCurrentWave). It happened between two waves (stage None, no wave in progress), without a reading
// first. Nothing is ever sent on a value kept in memory, on a failed reading or on a doubt.
//
// Measured the same day, same build, a player connected; the timer of the waves was read in a save after each one:
//  - StartWave {Heat | Cold} during the calm: the wave begins at its announcement, runs by itself, and at its natural end the game waits for
//    the next one again. It is not counted in the waves of the world. During a wave: never tried, refused.
//  - ForceWaveStageProgress during a wave: the stage in progress jumps to that progress, then the game goes on by itself.
// A stage is made of substages, and the game only tells the one it LANDS in (server effects and message to the players): a jump over a
// substage leaves the world wrong. Measured: a jump to 97 % of the burnt planet skipped RegrowthStart (81.6 %), and sulfur, enemy nests,
// water and aggressive plants never came back; a jump over Burning (25 % of the fadeout) left the sulfur active. So a stage is shortened
// by STEPS, each one just after the start of a substage (thresholds read in the game data, DA_EnviroWaveData, build 27247824, and
// measured): the world ends as after a natural wave. Only those values are ever sent. Two speeds, both checked on the running game, the
// world sound after each: smooth (small steps, 2 min 33 s back to calm from the start of the announcement) and fast (those steps alone, 57 s). Never a single jump.
// NEVER here: SkipToNextWaveStage and CancelCurrentWave end the wave but the game no longer waits for the next one (no natural wave any
// more; a wave started here and left to its natural end repairs it). StartWaveCustom, OverrideStage, SetEnviroWaveProgress,
// SkipToPreviousWaveStage, CancelWave and StartResumeDefaultHeatWave were not tried enough.
const { WORLD, stripEnum } = require('./live/control.cjs');

const LIBRARY = '/Script/Engine.Default__SubsystemBlueprintLibrary', SUBSYSTEM = '/Script/Chimera.CrEnviroWaveSubsystem';
// What the game tells its players during a call made here never reaches them; what it tells them in its own cycle does (read on a game
// client, 31 December 2026: a wave started here gave no message during the whole announcement, a natural one did). So, right after a
// start, the game is asked to pause and resume the wave ITSELF, a moment later, by its own timer: its resume tells every player that the
// wave has started, with the real progress, and they get the alert, the warning and the countdown. Only these two functions, which take
// no argument, at these two delays; and only once the game has just said that the announcement is in progress (a pause outside a wave
// crashes the server).
const KISMET = '/Script/Engine.Default__KismetSystemLibrary';
const TOLD = [['PauseCurrentWave', 0.3], ['ResumeCurrentWave', 1]];
// The same after each step of a shortened stage, quicker: the resume gives the players the progress the stage has jumped to.
const TOLD_STEP = [['PauseCurrentWave', 0.15], ['ResumeCurrentWave', 0.4]];
// Every stage of a wave. Paused and resumed on the running game during the announcement (PreWave), the passage of the fire
// (Fadeout, 52 %, held 27 s and more with the world running) and the burnt planet (Growback), 31 December 2026. The game of a
// player is not told: it plays the stage on its own and catches up at the next one, and the fire still burns while it is paused. A wave started
// here gives the players already connected the sound alert only: no message, no countdown on their screen.
// The crash of 11:11 came from a call between two waves (stage None, no wave in progress): that is what the reads refuse.
const STAGES = new Set(['PreWave', 'Moving', 'Fadeout', 'Growback']);
// Order of the stages: a return to calm only goes forward.
const ORDER = [...STAGES];
const FUNCTIONS = { pause: 'PauseCurrentWave', resume: 'ResumeCurrentWave' };
const STARTS = { 'start-heat': 'Heat', 'start-cold': 'Cold' };
// Just after each substage. PreWave: before AfterExplosion (98.4 % for a fire wave, 96.8 % for a cold one), which the game then reaches
// by itself. Fadeout: Burning then Fading, fire (25 %, 62.5 %) and cold (7.7 %, 30.8 %) together, so that the type need not be known.
// Growback: RegrowthStart (81.6 %) then Regrowth (83.7 %).
const fast = { PreWave: [0.96], Moving: [0.97], Fadeout: [0.08, 0.26, 0.31, 0.63, 0.97], Growback: [0.82, 0.84, 0.97] };
// Smooth: between them, small steps of 5 %. After each one the players are told the real progress (TOLD_STEP above), so their game
// rebuilds the planet little by little, in fits and starts, instead of changing all at once (seen in the game).
const fine = (marks) => [...new Set([...Array.from({ length: 19 }, (_, i) => Math.round((i + 1) * 5) / 100), ...marks])].sort((a, b) => a - b);
const STEPS = { smooth: { ...fast, Fadeout: fine(fast.Fadeout), Growback: fine(fast.Growback) }, fast };
const SENT = new Set(Object.values(STEPS).flatMap((s) => Object.values(s).flat()));
// The same at both speeds.
const lastStep = (stage) => fast[stage].at(-1);
const SHORTENS = new Set(['next-stage', 'to-calm']);
const ACTIONS = new Set([...Object.keys(FUNCTIONS), ...Object.keys(STARTS), ...SHORTENS]);
const READS = new Set(['GetCurrentStage', 'GetCurrentStageProgress', 'IsWavePaused', 'IsWaveInProgress']);
const isAction = (v) => typeof v === 'string' && ACTIONS.has(v);
/** A request as a whole: a speed only where it means something, and only one of the two. Without one, smooth. */
const isRequest = ({ action, speed } = {}) => isAction(action) && (speed === undefined || (SHORTENS.has(action) && typeof speed === 'string' && Object.hasOwn(STEPS, speed)));
const only = (p, key, test) => Object.keys(p).length === 1 && Object.hasOwn(p, key) && test(p[key]);
/** wave: the subsystem the game has just given. */
const ALLOWED = (objectPath, fn, p = {}, wave = null) => (objectPath === LIBRARY && fn === 'GetWorldSubsystem' && p.ContextObject === WORLD && p.Class === SUBSYSTEM)
  || (typeof wave === 'string' && wave !== '' && wave !== 'None' && objectPath === wave
    && ((Object.keys(p).length === 0 && (READS.has(fn) || Object.values(FUNCTIONS).includes(fn)))
      || (fn === 'StartWave' && only(p, 'WaveType', (v) => v === 'Heat' || v === 'Cold'))
      || (fn === 'ForceWaveStageProgress' && only(p, 'InWaveProgress', (v) => SENT.has(v)))))
  || (typeof wave === 'string' && wave !== '' && wave !== 'None' && objectPath === KISMET && fn === 'K2_SetTimer' && Object.keys(p).length === 4
    && p.Object === wave && p.bLooping === false && [...TOLD, ...TOLD_STEP].some(([name, time]) => p.FunctionName === name && p.Time === time));

class WaveLiveError extends Error { constructor(code) { super(code); this.code = code; } }

/**
 * options: call (queued call of the live reader), again (async ({touched}): the wave read again and kept by the live reader, as its wave()
 * gives it, or null; touched: its times are no longer those of a natural wave), gate (async {online}), frozen (async: true when the world
 * stands still, false when it runs, anything else is a doubt), log, stepMs (pace of the return to calm), stageMs (longest wait for a
 * change of stage), toldMs (wait before checking that the wave told to the players is running again), substageMs (pause between two steps of one stage, for the players' game to follow), keepMs (how long its end is told), sleep, now.
 */
function createWaveLive({ call, again, gate = null, frozen = null, log = () => {}, stepMs = 2000, substageMs = 2000, toldMs = 2500, stageMs = 60000, keepMs = 300000,
  sleep = (ms) => new Promise((r) => { setTimeout(r, ms).unref(); }), now = Date.now } = {}) {
  if (typeof call !== 'function' || typeof again !== 'function') throw new TypeError('call and again are required');
  let busy = false;
  let calm = null; // the last return to calm: {running, stage, error, at}
  const send = async (objectPath, fn, parameters, wave) => {
    if (!ALLOWED(objectPath, fn, parameters, wave)) throw new WaveLiveError('not_allowed');
    try { return await call(objectPath, fn, parameters); } catch { throw new WaveLiveError('game_error'); }
  };
  async function online() {
    let g = null;
    try { g = gate ? await gate() : { online: true }; } catch { g = null; }
    if (!g || g.online !== true) throw new WaveLiveError('game_offline');
  }
  async function moving() {
    if (!frozen) return;
    let f = null;
    try { f = await frozen(); } catch { f = null; }
    if (typeof f !== 'boolean') throw new WaveLiveError('game_error');
    if (f) throw new WaveLiveError('world_paused');
  }
  /** The wave as the game says it now. Whether it is in progress is read last: nothing stands between that answer and the change. */
  async function look(withProgress) {
    const wave = (await send(LIBRARY, 'GetWorldSubsystem', { ContextObject: WORLD, Class: SUBSYSTEM }))?.ReturnValue;
    if (typeof wave !== 'string' || !wave || wave === 'None') throw new WaveLiveError('game_error');
    const ask = async (fn) => (await send(wave, fn, {}, wave))?.ReturnValue;
    const stage = await ask('GetCurrentStage'), progress = withProgress ? await ask('GetCurrentStageProgress') : 0;
    const paused = await ask('IsWavePaused'), running = await ask('IsWaveInProgress');
    if (typeof stage !== 'string' || typeof paused !== 'boolean' || typeof running !== 'boolean') throw new WaveLiveError('game_error');
    if (typeof progress !== 'number' || !Number.isFinite(progress)) throw new WaveLiveError('game_error');
    return { wave, stage: stripEnum(stage) || 'None', progress, paused, running };
  }
  /** The wave can move on: in progress, not paused, at a stage we know. */
  function going(w) {
    if (w.running !== true) throw new WaveLiveError('no_wave');
    if (w.paused !== false) throw new WaveLiveError('paused');
    if (!STAGES.has(w.stage)) throw new WaveLiveError('no_wave');
  }
  /** The stage of w shortened step by step; the wave is read again before each further step, and nothing more is sent if it has changed. */
  async function nearEnd(w, speed) {
    const todo = STEPS[speed][w.stage].filter((x) => x > w.progress);
    if (!todo.length) return;
    // The first step answers for the request: a refusal of the game is told. The following ones go on as long as the game says the same.
    await step(w, todo[0]);
    try {
      for (const x of [...todo.slice(1), null]) {
        await sleep(substageMs);
        let now = await look(true);
        if (now.running !== true || now.stage !== w.stage) return;
        // Still paused after our own step: its resume did not come. Resumed here, as the game has just said that it is paused.
        if (now.paused !== false) {
          await send(w.wave, 'ResumeCurrentWave', {}, w.wave);
          now = await look(true);
          if (now.running !== true || now.paused !== false || now.stage !== w.stage) return;
        }
        // After the last step, this turn only checks that the wave is not left paused.
        if (x !== null && x > now.progress) await step(w, x);
      }
    } catch { /* the wave goes on by itself from where it is */ }
  }
  /** One step: the stage jumps to x, then the players are told where it is. A failure of the second part leaves the step done. */
  async function step(w, x) {
    await send(w.wave, 'ForceWaveStageProgress', { InWaveProgress: x }, w.wave);
    try { for (const [FunctionName, Time] of TOLD_STEP) await send(KISMET, 'K2_SetTimer', { Object: w.wave, FunctionName, Time, bLooping: false }, w.wave); } catch { /* told at the next step */ }
  }
  async function reread(touched) {
    try { const r = await again({ touched }); return r && r.available ? r.wave : null; } catch { return null; }
  }
  const percent = (v) => `${Math.round(v * 100)} %`;
  const place = (state, w) => (state && typeof state.progress === 'number' ? `${state.stage}, ${percent(state.progress)} of this stage` : w.stage);
  const outcome = (done) => (done === true ? '' : done === null ? '. The game did not say its state afterwards' : '. The game accepted it, but its state has not changed');

  async function pauseOrResume(action) {
    const w = await look(false);
    if (w.running !== true) throw new WaveLiveError('no_wave');
    if (action === 'pause') {
      if (w.paused !== false) throw new WaveLiveError('already_paused');
      if (!STAGES.has(w.stage)) throw new WaveLiveError('no_wave');
    } else if (w.paused !== true) throw new WaveLiveError('not_paused');
    await send(w.wave, FUNCTIONS[action], {}, w.wave);
    const state = await reread(false);
    log(`${state?.type === 'Cold' ? 'Cold wave' : 'Fire wave'} ${action === 'pause' ? 'paused' : 'resumed'} in the running game (${place(state, w)})${outcome(state ? state.paused === (action === 'pause') : null)}`);
    return { action, wave: state };
  }
  /** The players told that the wave has started: the game pauses and resumes it by itself. True when it is running again afterwards. */
  async function tell(wave) {
    try {
      const w = await look(false);
      if (w.running !== true || w.paused !== false || w.stage !== 'PreWave') return false;
      for (const [FunctionName, Time] of TOLD) await send(KISMET, 'K2_SetTimer', { Object: wave, FunctionName, Time, bLooping: false }, wave);
      await sleep(toldMs);
      const after = await look(false);
      // Still paused: the second timer did not come. The wave is resumed here, as the game has just said that it is paused.
      if (after.running === true && after.paused === true) { await send(wave, 'ResumeCurrentWave', {}, wave); return false; }
      return after.running === true && after.paused === false;
    } catch { return false; }
  }
  async function start(action) {
    await moving();
    const w = await look(false);
    if (w.running !== false || w.stage !== 'None') throw new WaveLiveError('wave_running');
    if (w.paused !== false) throw new WaveLiveError('paused');
    await send(w.wave, 'StartWave', { WaveType: STARTS[action] }, w.wave);
    const told = await tell(w.wave);
    const state = await reread(true);
    log(`${action === 'start-cold' ? 'Cold wave (experimental)' : 'Fire wave'} started in the running game${state ? ` (${place(state, w)})` : ''}${outcome(state ? state.stage !== 'None' : null)}${told ? '' : '. The players were not told: no alert nor countdown on their screen'}`);
    return { action, wave: state };
  }
  async function nextStage(action, speed) {
    await moving();
    const w = await look(true);
    going(w);
    if (w.progress >= lastStep(w.stage)) throw new WaveLiveError('stage_ending');
    await nearEnd(w, speed);
    const state = await reread(true);
    log(`Wave moved to the end of its stage in the running game (${w.stage}, from ${percent(w.progress)}, ${speed} mode)${outcome(state ? state.stage !== w.stage || state.progress > w.progress : null)}`);
    return { action, wave: state };
  }
  /** The first stage at once, so that its refusals are answered; the others follow by themselves (follow below). */
  async function toCalm(action, speed) {
    await moving();
    const w = await look(true);
    going(w);
    if (w.progress < lastStep(w.stage)) await nearEnd(w, speed);
    calm = { running: true, stage: w.stage, error: null, at: now() };
    log(`Return to calm started in the running game (${w.stage}, ${percent(w.progress)} of this stage, ${speed} mode)`);
    const state = await reread(true);
    return { action, wave: state };
  }
  /** The world stands still (nobody connected): true only when it is known. */
  async function still() {
    if (!frozen) return false;
    try { return (await frozen()) === true; } catch { return false; }
  }
  /** The world stands still when nobody is connected, and the wave with it: that time is waited for, never counted as a stage that is stuck.
   * Each stage shortened once, when the game has said that the stage has changed; until the game says that the wave is over. */
  async function follow(speed) {
    let stage = calm.stage, since = now(), error = null, held = false;
    try {
      for (;;) {
        await sleep(stepMs);
        let w = await look(true);
        if (w.running === false) break;
        if (w.paused !== false) throw new WaveLiveError('paused');
        if (await still()) {
          if (!held) log(`Return to calm waiting during ${stage}: the world stands still until a player is connected`);
          held = true;
          await sleep(stepMs * 4);
          continue;
        }
        if (held) {
          held = false; since = now();
          log(`Return to calm goes on (${w.stage}): the world is running again`);
          // The stage may have been left half shortened when the world stopped.
          if (w.stage === stage && w.progress < lastStep(w.stage)) { await online(); await nearEnd(w, speed); continue; }
        }
        if (w.stage === stage || !STAGES.has(w.stage)) {
          if (now() - since >= stageMs) throw new WaveLiveError('stage_stuck');
          continue;
        }
        // Back to an earlier stage: this is another wave, not the one that was asked about.
        if (ORDER.indexOf(w.stage) < ORDER.indexOf(stage)) throw new WaveLiveError('stage_stuck');
        await online();
        await moving();
        const seen = w.stage;
        w = await look(true);
        if (w.running === false) break;
        going(w);
        if (w.stage !== seen) continue; // it has just changed again: the next turn sees it
        if (w.progress < lastStep(w.stage)) await nearEnd(w, speed);
        stage = w.stage; since = now();
        calm = { ...calm, stage };
        await reread(true);
      }
    } catch (e) { error = e instanceof WaveLiveError ? e.code : 'game_error'; }
    await reread(true);
    calm = { running: false, stage, error, at: now() };
    log(error ? `Return to calm stopped during ${stage} (${error}). The wave goes on by itself` : 'Return to calm finished: the wave is over, the game waits for the next one');
  }

  return {
    /**
     * action: 'pause' | 'resume' | 'start-heat' | 'start-cold' | 'next-stage' | 'to-calm'. speed, for the last two only: 'smooth' (the default) or
     * 'fast'; refused with any other action. Returns {action, wave}: wave as the live reader
     * gives it (stage, progress, paused...), null when the game did not answer after the change; 'to-calm' answers after its first stage
     * and goes on (calming() below). Throws WaveLiveError when nothing was sent, or when the game did not accept the call.
     */
    async apply({ action, speed } = {}) {
      if (!isRequest({ action, speed })) throw new WaveLiveError('not_allowed');
      if (busy) throw new WaveLiveError('busy');
      busy = true;
      let kept = false;
      try {
        await online();
        const r = await (Object.hasOwn(FUNCTIONS, action) ? pauseOrResume : Object.hasOwn(STARTS, action) ? start : action === 'next-stage' ? nextStage : toCalm)(action, speed ?? 'smooth');
        if (action === 'to-calm') { kept = true; follow(speed ?? 'smooth').finally(() => { busy = false; }); } else calm = null;
        return r;
      } finally { if (!kept) busy = false; }
    },
    /** The return to calm in progress, or how the last one ended (told for a few minutes): {running, stage, error}. Null otherwise. */
    calming() {
      if (!calm || (!calm.running && now() - calm.at > keepMs)) return null;
      return { running: calm.running, stage: calm.stage, error: calm.error };
    },
  };
}

module.exports = { createWaveLive, WaveLiveError, ALLOWED, isRequest };
