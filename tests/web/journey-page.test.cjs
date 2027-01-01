'use strict'
// The story of the game on the server page (journeyHtml, keepJourney of app.js, taken from the page as it is): in the order things
// happened, the latest at the bottom, where the list stays unless the person scrolled up. Also the passing states under the gauges.
// Run: node tests/run.cjs journey-page
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const src = fs.readFileSync(path.join(__dirname, '../../web/public/js/app.js'), 'utf8')
const cut = (a, b) => { const i = src.indexOf(a), k = src.indexOf(b, i); assert.ok(i > 0 && k > i, a); return src.slice(i, k) }
let onScroll = null
const list = { id: 'journey', clientHeight: 100, scrollHeight: 500, top: 0, get scrollTop() { return this.top }, set scrollTop(v) { this.top = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)) } }
const person = to => { list.scrollTop = to; onScroll({ target: list }) }
const p = { S: {}, SITE: false, t: k => k, tt: (k, ...a) => [k, ...a].join(' '), esc: String, corporationName: String, I18n: { nb: String, duration: String, dateTime: String }, $: () => list, document: { addEventListener: (n, f, capture) => { assert.deepEqual([n, capture], ['scroll', true]); onScroll = f } },
  G: k => k, tipAttrs: () => '', gaugesLive: () => true, characterView: () => null, ownGauges: () => 0, maxNotes: () => '', InGame: { gaugeButton: (who, k) => (who && k === 'toxicity' ? '<button>' + who + '</button>' : '') } }
vm.createContext(p)
vm.runInContext(cut('function journeyText', 'function serverCards') + cut('const VIT_ORDER', 'function characterView') + cut('const maxText', '// ---- Active effects') + cut('function gaugeLine', 'function vitalsHtml') + cut('const passingHtml', 'const dangerRows') + cut('const GAUGE_ACTS', '\n') + '\n' + cut('const gaugeAct =', '\n') + '\n' + cut('const toxicityEntry =', '\n')
  + '\nthis.api = {journeyHtml, keepJourney, passingHtml, toxicityEntry}', p)
const { journeyHtml, keepJourney, passingHtml, toxicityEntry } = p.api

p.S.journey = { events: [{ kind: 'start', play: 0 }, { kind: 'core', n: 1, play: 10 }, { kind: 'unknown', play: 11 }, { kind: 'data', n: 5000, play: 20 }, { kind: 'corp', name: 'X', n: 3, play: 30, live: true }] }
const html = journeyHtml()
assert.deepEqual([...html.matchAll(/<li class="([^"]+)"/g)].map(m => m[1]), ['jr-start', 'jr-core', 'jr-data', 'jr-corp jr-live'], 'the start first, what is not saved yet last')
assert.match(html, /<ol class="journey" id="journey" tabindex="0" aria-label="journeyTitle">/)
p.S.journey = { events: [] }; assert.match(journeyHtml(), /class="empty"/)

keepJourney(); assert.equal(list.top, 400, 'opened on the latest line')
list.scrollHeight = 540; keepJourney(); assert.equal(list.top, 440, 'a new line: followed')
list.clientHeight = 60; keepJourney(); assert.equal(list.top, 480, 'a shorter card: still on the latest')
list.clientHeight = 40; onScroll({ target: list }); assert.equal(list.top, 500, 'a scroll event seen after another change of height is not the person'); list.clientHeight = 60; keepJourney()
list.top -= 0.4; onScroll({ target: list }); list.scrollHeight = 560; keepJourney(); assert.equal(list.top, 500, 'nor a fraction of a pixel, from another zoom')
person(120); list.scrollHeight = 580; keepJourney(); assert.equal(list.top, 120, 'reading further up: left alone')
list.top = 0; keepJourney(); assert.equal(list.top, 120, 'the list painted again keeps its place')
person(520); list.scrollHeight = 620; keepJourney(); assert.equal(list.top, 560, 'back at the bottom: followed again')
person(300); person(560); list.scrollHeight = 640; keepJourney(); assert.equal(list.top, 580, 'up and down again: followed')
list.clientHeight = 0; list.top = 0; onScroll({ target: list }); keepJourney(); list.clientHeight = 60; keepJourney(); assert.equal(list.top, 580, 'another tab of the page changes nothing')

// Passing states: those above 0 only; at rest, the discreet entry of the administrators stays.
assert.deepEqual([...passingHtml({ health: [50, 100], toxicity: [30, 100], radiation: [0], drain: [2] }).matchAll(/<span>([^<]+)<\/span>/g)].map(m => m[1]), ['vit_toxicity', 'HUDCommon/DrainBarText'])
assert.equal(passingHtml({ toxicity: [0, 100] }), ''); assert.match(toxicityEntry({ toxicity: [0, 100] }, 2), /2:toxicity/); assert.equal(toxicityEntry({ toxicity: [30, 100] }, 2), ''); assert.match(passingHtml({ toxicity: [30, 100] }, 2), /data-arg="2:toxicity" data-now="30"/)
console.log('PASS: the story of the game reads from top to bottom and stays on its latest line; passing states under the gauges')
