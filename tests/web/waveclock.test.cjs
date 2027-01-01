'use strict'
const assert = require('node:assert/strict')
const WaveClock = require('../../web/public/js/waveclock.js')
const near = (a, b, m) => assert.ok(Math.abs(a - b) < 0.001, `${m}: ${a} vs ${b}`)

// Clock: runs only while the world runs, anchored on the reading.
{
  const c = WaveClock.createClock()
  const rd = { key: 'a', ageSec: 3 }
  near(c.adv(0, rd, false), 3, 'first reading counts its age')
  near(c.adv(4000, rd, false), 7, 'runs with the local time')
  near(c.adv(5000, rd, true), 8, 'frozen at the moment the pause is announced')
  near(c.adv(35000, { ...rd, ageSec: 33 }, true), 8, 'frozen: neither time nor the growing age moves it')
  near(c.adv(36000, { ...rd, ageSec: 34 }, false), 8, 'resume: the 30 s of pause are not added')
  near(c.adv(38000, { ...rd, ageSec: 36 }, false), 10, 'then runs again')
  near(c.adv(39000, { key: 'b', ageSec: 2 }, false), 2, 'new reading: its own age')
  const p = WaveClock.createClock()
  near(p.adv(0, { key: 'x', ageSec: 50 }, true), 0, 'page opened on a frozen world: no advance')
}

// Countdown: no visible jump backwards (up), adopted at once above 5 s, held while frozen.
{
  const d = WaveClock.createCountdown()
  near(d.set('s1', 100, 0, false), 100, 'start')
  near(d.get(10000), 90, 'counts down')
  near(d.set('s1', 89, 10000, false), 89, 'small gap forwards adopted')
  near(d.set('s1', 91, 11000, false), 90, 'small gap backwards (88 -> 91): caught up by 2 s at most, no 3 s jump')
  near(d.set('s1', 150, 12000, false), 150, 'gap above 5 s adopted at once')
  near(d.set('s2', 40, 13000, false), 40, 'another step restarts')
  // pause then resume
  near(d.set('s2', 38, 15000, true), 38, 'paused: held')
  near(d.get(45000), 38, 'still 38 after 30 s of pause')
  near(d.set('s2', 38, 45000, true), 38, 'status events during the pause change nothing')
  near(d.set('s2', 38, 46000, false), 38, 'resume from the held value')
  near(d.get(48000), 36, 'runs again')
  near(d.set('s2', 33, 50000, false), 33, 'a new reading 3 s ahead is adopted (forwards)')
  near(d.set('s2', 200, 51000, true), 200, 'big gap adopted even when frozen')
  // The wave paused: the count had run on until the reading that says so. The place given by the game is taken as it is.
  near(d.set('s3', 95, 60000, false), 95, 'announcement'); near(d.set('s3', 90, 70000, true, true), 90, 'paused at 90 s, the count was at 85')
  near(d.get(85000), 90, 'stopped during the pause'); near(d.set('s3', 88, 87000, false), 88, 'then runs from there')
}
console.log('waveclock.test.cjs: all tests passed')
