'use strict'
// The documentation follows the code: every link and anchor leads somewhere, every command and every setting is explained.
// The image build leaves the documentation out: nothing to check there.
const assert = require('node:assert'), fs = require('node:fs'), path = require('node:path')
const root = path.join(__dirname, '../..')
if (!fs.existsSync(path.join(root, 'docs'))) { console.log('no documentation here, skipped'); process.exit(0) }
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n')
const pages = [...fs.readdirSync(root), ...fs.readdirSync(path.join(root, 'docs')).map((f) => 'docs/' + f)].filter((f) => f.endsWith('.md'))
const text = (f) => read(f).replace(/^```[\s\S]*?^```/gm, '')
// The anchor GitHub gives to a title.
const anchors = (f) => new Set([...text(f).matchAll(/^#{1,6} (.+)$/gm)].map(([, t]) => t.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-')))
const broken = []
for (const page of pages) {
  for (const [, link] of text(page).matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^[a-z]+:/i.test(link)) continue
    const [file, anchor] = link.split('#'), to = file ? path.posix.join(path.posix.dirname(page), file) : page
    if (!fs.existsSync(path.join(root, to))) broken.push(`${page}: ${link} (no such file)`)
    else if (anchor && to.endsWith('.md') && !anchors(to).has(anchor)) broken.push(`${page}: ${link} (no such title)`)
  }
}
assert.deepStrictEqual(broken, [])

const commands = read('docs/commands.md')
for (const c of require('../../web/server/commands.cjs').CATALOG) {
  const name = c.id === 'wavecontrol' ? '/wave fire' : c.usage.split(' ')[0]
  assert.ok(commands.includes('| `' + name), `${name} is missing in docs/commands.md`)
}
const configuration = read('docs/configuration.md'), settings = require('../../web/server/settings.cjs')
const internal = new Set(['SR_WEB_WATCHDOG', 'GAME_PORT'])
for (const name of Object.keys(settings.toEnv(settings.defaults()))) {
  if (!internal.has(name)) assert.ok(configuration.includes('`' + name + '`'), `${name} is missing in docs/configuration.md`)
}
const version = read('VERSION').trim()
assert.ok(read('CHANGELOG.md').includes(`## [${version}]`), 'the changelog has the version')
assert.ok(read('Dockerfile').includes(`image.version="${version}"`), 'the image has the version')
console.log('documentation: links, commands, settings and version checked')
