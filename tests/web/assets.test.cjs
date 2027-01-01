'use strict'
// Pictures of the game named by the data of the interface (web/assets/data): each one exists, and each small icon (-64) has the large
// one (-128) that the cards of the encyclopedia show. Run: node tests/run.cjs assets
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path')
const ASSETS = path.join(__dirname, '..', '..', 'web', 'assets')
// The image is built in two stages: the one that runs the tests holds the data only, the pictures come after. Nothing to check there.
if (!fs.existsSync(path.join(ASSETS, 'items'))) { console.log('assets.test.cjs: no pictures in this build stage, nothing to check'); process.exit(0) }
const cited = new Map()
const walk = (v, where) => {
  if (typeof v === 'string') { if (/^\/assets\/.+\.(?:png|webp|svg|jpg)$/.test(v) && !cited.has(v)) cited.set(v, where) }
  else if (Array.isArray(v)) for (const x of v) walk(x, where)
  else if (v && typeof v === 'object') for (const k of Object.keys(v)) walk(v[k], typeof v.id === 'string' ? v.id : where)
}
for (const f of fs.readdirSync(path.join(ASSETS, 'data')).filter(f => f.endsWith('.json'))) walk(JSON.parse(fs.readFileSync(path.join(ASSETS, 'data', f), 'utf8')), f)
const file = p => path.join(ASSETS, p.slice('/assets/'.length))
const missing = [...cited].filter(([p]) => !fs.existsSync(file(p))).map(([p, where]) => where + ' ' + p)
assert.deepEqual(missing, [], 'pictures named by the data but not in web/assets')
const large = [...cited].filter(([p]) => p.endsWith('-64.png') && !fs.existsSync(file(p.replace(/-64\.png$/, '-128.png')))).map(([p, where]) => where + ' ' + p)
assert.deepEqual(large, [], 'small icons with no large version (-128) for the cards')
assert.ok(cited.size > 400, 'the data name the pictures of the game')
console.log(`assets.test.cjs: ${cited.size} pictures named by the data, all there, all tests passed`)
