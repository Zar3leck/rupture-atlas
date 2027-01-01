'use strict'
// Clocks of the fire wave countdowns. The game counts in GAME time: it stops while the world is frozen
// (nobody connected, or the only player paused). The browser must therefore only move its local time
// forward while the world runs, and anchor everything on the last reading of the game.
//  - createClock(): game seconds elapsed since the last reading of the game (the "advance").
//  - createCountdown(): a time left, shown without visible jumps backwards.
// Pure functions of the time given in `now` (ms), so they can be tested without a browser.
const WaveClock = (() => {
  // adv(now, reading, frozen): reading = {key, ageSec}. A new key is a new reading of the game: its own age counts
  // (it was taken while the world ran), unless the world is frozen now. The same reading seen again (status events
  // repeat it, with an age that also counts the pause) is never trusted for its age: the local time runs only
  // while the world runs.
  function createClock() {
    let key = null, adv = 0, at = 0, running = true
    return {
      adv(now, reading, frozen) {
        if (reading.key !== key) { key = reading.key; adv = frozen ? 0 : Math.max(0, Number(reading.ageSec) || 0); at = now; running = !frozen }
        else if (running && frozen) { adv += (now - at) / 1000; at = now; running = false }
        else if (!running && !frozen) { at = now; running = true }
        return running ? adv + (now - at) / 1000 : adv
      },
    }
  }
  // set(key, seconds, now, frozen): `seconds` is the new estimate of the time left. Another key (another step) starts over.
  // Same key: a gap above 5 s is adopted at once; a smaller gap forwards is adopted, a smaller gap backwards (the
  // countdown would jump up) is caught up by 2 s at most per call. Frozen: the value is held. exact: the value is taken as it is, both
  // ways (a paused wave: the game gives the place where it stopped, and the count had run on until that reading).
  function createCountdown() {
    let key = null, value = 0, at = 0, running = true
    const get = now => Math.max(0, running ? value - (now - at) / 1000 : value)
    return {
      get,
      set(k, seconds, now, frozen, exact = false) {
        const r = Math.max(0, Number(seconds) || 0)
        if (k !== key) { key = k; value = r; at = now; running = !frozen; return value }
        const cur = get(now)
        let v
        if (exact || Math.abs(r - cur) > 5) v = r
        else if (frozen) v = cur
        else if (r <= cur) v = r
        else v = cur + Math.min(r - cur, 2)
        value = v; at = now; running = !frozen
        return value
      },
    }
  }
  return { createClock, createCountdown }
})()
if (typeof module !== 'undefined' && module.exports) module.exports = WaveClock
