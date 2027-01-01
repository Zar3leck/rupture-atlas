'use strict'
// History of a game (web/public/js/save/journey.js) and its file on the server (web/server/journey.cjs): the point a save gives, the
// points kept, the events worked out from them. Run: node tests/run.cjs journey
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const root = path.join(__dirname, '..', '..')
const Journey = require(path.join(root, 'web', 'public', 'js', 'save', 'journey.js')), { createJourney } = require(path.join(root, 'web', 'server', 'journey.cjs'))

// A model as model.js gives it, reduced to what the history reads.
const model = (o = {}) => ({
  buildings: Array.from({ length: o.built ?? 0 }, () => [0, 0, 0]), players: Array.from({ length: o.players ?? 1 }, () => ({})),
  world: { playtime: o.play ?? 0, dataPoints: o.data ?? 0, corporations: Object.entries(o.corp || {}).map(([name, level]) => ({ name, level })).concat([{ name: 'Hidden', level: 9, hidden: true }]),
    baseCores: (o.cores || []).map(level => ({ level })), geoscanners: Array.from({ length: 3 }, (_, n) => ({ state: n < (o.geo ?? 0) ? 'Activated' : 'Found' })),
    abandonedBases: Array.from({ length: 2 }, (_, n) => ({ chests: [n < (o.bases ?? 0) ? 1 : 0, 4] })), reactor: { forgotten_Engine: o.reactor ? 'Active' : 'Inactive' } },
})
const at = n => new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString()
const p = (n, o) => Journey.point(model(o), at(n))

// ---- The point of a save.
assert.deepEqual(p(5, { play: 3600.4, built: 12, data: 250, corp: { Moon: 2 }, cores: [1, 3], geo: 2, bases: 1, reactor: true, players: 2 }),
  { at: at(5), play: 3600, built: 12, data: 250, corp: { Moon: 2 }, cores: 2, core: 3, geo: 2, bases: 1, reactor: true, players: 2 })
assert.deepEqual(Journey.point({}, null), { at: null, play: 0, built: 0, data: 0, corp: {}, cores: 0, core: 0, geo: 0, bases: 0, reactor: false, players: 0 }, 'an empty model gives an empty point')
assert.deepEqual(Journey.point(model({ corp: { 'bad name!': 3, __proto__: 1 } }), null).corp, {}, 'only plain names of corporations are kept')

// ---- Points kept: when something changed, or one hour of play later; an older save takes the place of what came after it.
let list = Journey.add([], p(0, { play: 100, built: 5 }))
assert.equal(list.length, 1)
assert.equal(Journey.add(list, p(1, { play: 700, built: 5 })), null, 'nothing new, less than an hour later')
list = Journey.add(list, p(2, { play: 800, built: 6 })); assert.equal(list.length, 2)
list = Journey.add(list, p(3, { play: 800 + 3600, built: 6 })); assert.equal(list.length, 3, 'one hour of play')
list = Journey.add(list, p(4, { play: 900, built: 7 }))
assert.deepEqual(list.map(x => x.play), [100, 800, 900], 'a save from before the last one replaces what followed')
assert.equal(Journey.add(list, { play: 'x' }), null)
let many = []
for (let n = 0; n < 50; n++) many = Journey.add(many, p(n, { play: n * 10, built: n }), 20)
assert.ok(many.length <= 20 && many[0].play === 0 && many[many.length - 1].play === 490, 'thinned, the first and the last kept')
assert.deepEqual(Journey.merge([p(2, { play: 50 }), p(0, { play: 10 }), p(3, { play: 50, built: 2 }), null]).map(x => [x.play, x.built]), [[10, 0], [50, 2]])

// ---- Events between two points.
const story = [p(0, { play: 0 }), p(1, { play: 600, built: 12, cores: [1], corp: { Moon: 1 } }), p(2, { play: 1200, built: 260, cores: [1, 2], corp: { Moon: 1, Sun: 2 }, data: 6000, geo: 1 }),
  p(3, { play: 1800, built: 270, cores: [1, 2], corp: { Moon: 3, Sun: 2 }, data: 6100, geo: 1, bases: 2, reactor: true, players: 2 })]
assert.deepEqual(Journey.events(story).map(e => [e.play, e.kind, e.name || '', e.n ?? '']), [
  [0, 'start', '', ''], [600, 'core', '', 1], [600, 'coreLevel', '', 1], [600, 'corp', 'Moon', 1], [600, 'built', '', 10],
  [1200, 'core', '', 2], [1200, 'coreLevel', '', 2], [1200, 'corp', 'Sun', 2], [1200, 'geo', '', 1], [1200, 'built', '', 250], [1200, 'data', '', 5000],
  [1800, 'corp', 'Moon', 3], [1800, 'reactor', '', ''], [1800, 'bases', '', 2], [1800, 'player', '', 2]])
assert.deepEqual(Journey.events([]), [])
const short = Journey.summary(story, 3)
assert.equal(short.points, 4); assert.equal(short.since, at(0)); assert.equal(short.events.length, 3); assert.equal(short.events[2].kind, 'player')

// ---- The file on the server: one history per world, read again at the next start, never anything of a player in it.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journey-')), file = path.join(dir, 'Web', 'journey.json')
try {
  const first = createJourney({ file })
  assert.equal(first.record('World-A', model({ play: 100, built: 5 }), at(0)), true)
  assert.equal(first.record('World-A', model({ play: 200, built: 5 }), at(1)), false, 'nothing new: the file is left alone')
  assert.equal(first.record('World-A', model({ play: 300, built: 60 }), at(2)), true)
  assert.equal(first.record('__proto__', model({ play: 5 }), at(3)), true, 'any name of a world is a plain key')
  assert.equal(first.record('', model({}), at(4)), false); assert.equal(first.record('World-B', null, at(4)), false)
  const again = createJourney({ file })
  assert.deepEqual(again.points('World-A').map(x => x.play), [100, 300]); assert.equal(again.points('__proto__').length, 1); assert.deepEqual(again.points('World-C'), [])
  assert.deepEqual(again.summary('World-A').events.map(e => e.kind), ['start', 'built'])
  const text = fs.readFileSync(file, 'utf8')
  assert.ok(!/7656119|name"|steam/i.test(text), 'no name and no identifier in the file')
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  fs.writeFileSync(file, '{broken')
  assert.deepEqual(createJourney({ file }).points('World-A'), [], 'a file that cannot be read starts the history again')
  assert.equal(createJourney({}).record('World-A', model({ play: 1 }), at(0)), true, 'no file: kept in memory only')
} finally { fs.rmSync(dir, { recursive: true, force: true }) }
console.log('journey.test.cjs: points, events and file of the history, all tests passed')
