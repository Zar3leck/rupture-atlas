'use strict'
// Sound alerts for the fire wave. The choices are kept in this browser only (localStorage, one entry), so each person has their own.
// The fire wave has a sound generated with WebAudio, chosen by the person; the other alerts have the alarm of the game for that event
// (assets/sounds, 22 December 2026: one sound for each type). Browsers keep audio blocked until the person interacts with the page: unlock() is called
// from a click or a key press, play() never throws. The decision of WHEN to play lives in app.js (it knows the countdowns).
const Alerts = (() => {
  const KEY = 'sr.alerts'
  const KINDS = ['beep', 'bell', 'siren']
  const BEFORE = [1, 2, 5, 10, 15]
  const DEFAULTS = { on: false, before: true, beforeMin: 10, announce: true, arrival: true, regrown: false, baseAttack: false, reactor: false, geoscanner: false, glow: true, kind: 'beep', vol: 60 }
  let cfg = null, ctx = null

  function load() {
    let raw = {}
    try { raw = JSON.parse(I18n.store.get(KEY) || '{}') || {} } catch { raw = {} }
    const bool = (k) => (typeof raw[k] === 'boolean' ? raw[k] : DEFAULTS[k])
    cfg = {
      on: bool('on'), before: bool('before'), announce: bool('announce'), arrival: bool('arrival'), regrown: bool('regrown'), baseAttack: bool('baseAttack'), reactor: bool('reactor'), geoscanner: bool('geoscanner'), glow: bool('glow'),
      beforeMin: BEFORE.includes(Number(raw.beforeMin)) ? Number(raw.beforeMin) : DEFAULTS.beforeMin,
      kind: KINDS.includes(raw.kind) ? raw.kind : DEFAULTS.kind,
      vol: Number.isFinite(Number(raw.vol)) ? Math.min(100, Math.max(0, Math.round(Number(raw.vol)))) : DEFAULTS.vol,
    }
    return cfg
  }
  const get = () => cfg || load()
  function set(key, value) {
    const c = get()
    if (!(key in DEFAULTS)) return c
    c[key] = typeof DEFAULTS[key] === 'boolean' ? !!value : key === 'kind' ? (KINDS.includes(value) ? value : c.kind) : Number(value)
    I18n.store.set(KEY, JSON.stringify(c))
    return c
  }

  // 'idle' (never unlocked), 'suspended' (blocked by the browser) or 'running'.
  const state = () => (ctx ? ctx.state : 'idle')
  function unlock() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext
      if (!AC) return 'idle'
      ctx = ctx || new AC()
      if (ctx.state === 'suspended') ctx.resume().catch(() => {})
    } catch { /* no audio available */ }
    return state()
  }
  // Notes of each sound: [frequency Hz, wave type]. 0.22 s per note.
  const NOTES = { beep: [[990, 'square']], bell: [[880, 'sine'], [660, 'sine']], siren: [[520, 'sine'], [700, 'sine'], [520, 'sine']] }
  function play(kind, vol) {
    const c = get()
    kind = KINDS.includes(kind) ? kind : c.kind
    const v = (vol == null ? c.vol : vol) / 100
    try {
      unlock()
      if (!ctx || ctx.state !== 'running') return false
      const t = ctx.currentTime
      NOTES[kind].forEach(([f, type], i) => {
        const o = ctx.createOscillator(), g = ctx.createGain()
        o.type = type; o.frequency.value = f
        g.gain.setValueAtTime(0, t + i * 0.22)
        g.gain.linearRampToValueAtTime(0.25 * v, t + i * 0.22 + 0.02)
        g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.22 + 0.2)
        o.connect(g).connect(ctx.destination)
        o.start(t + i * 0.22); o.stop(t + i * 0.22 + 0.22)
      })
      return true
    } catch { return false }
  }
  // Alarms of the game: file and number of times it is played (two of them are short loops).
  const GAME = { baseAttack: ['base-attack', 3], reactor: ['reactor', 1], geoscanner: ['geoscanner', 5] }
  const buffers = {}
  let playing = null
  async function playGame(type) {
    const [file, times] = GAME[type]
    try {
      unlock()
      if (!ctx) return false
      buffers[type] = buffers[type] || fetch(`/assets/sounds/${file}.wav`).then(r => { if (!r.ok) throw Error('sound'); return r.arrayBuffer() }).then(b => ctx.decodeAudioData(b))
      const buffer = await buffers[type].catch(e => { delete buffers[type]; throw e })
      if (ctx.state !== 'running') return false
      // One alarm at a time: the newest one replaces the one being played.
      try { playing?.stop() } catch { /* already over */ }
      const src = ctx.createBufferSource(), g = ctx.createGain(), end = ctx.currentTime + buffer.duration * times, v = get().vol / 100
      src.buffer = buffer; src.loop = times > 1
      g.gain.setValueAtTime(0.7 * v, ctx.currentTime); g.gain.setValueAtTime(0.7 * v, end - 0.15); g.gain.linearRampToValueAtTime(0, end)
      src.connect(g).connect(ctx.destination)
      src.start(); src.stop(end)
      playing = src
      return true
    } catch { return false }
  }
  // Sound of an alert: wave (the chosen one), baseAttack, reactor, geoscanner.
  const sound = type => (GAME[type] ? playGame(type) : Promise.resolve(play()))
  // The same, only when this alert is wanted.
  const alert = type => { const c = get(); return c.on && c[type] ? sound(type) : Promise.resolve(false) }
  return { sound, alert, KINDS, BEFORE, DEFAULTS, get, set, state, unlock, play }
})()
if (typeof module !== 'undefined' && module.exports) module.exports = Alerts
