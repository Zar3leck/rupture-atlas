'use strict'
// The supervisor run by hand inside the container (supervisor.cjs <word>). On 23 December 2026 a mistyped word started a second
// supervisor beside the first, with a second game on the same world. Only "health" and "status" exist, both read only; any other word
// and any second supervisor are refused before anything starts.
const assert = require('node:assert/strict'), net = require('node:net'), os = require('node:os'), path = require('node:path')
const {spawn} = require('node:child_process')
const FILE = path.join(__dirname, '..', '..', 'supervisor', 'supervisor.cjs')
const SOCKET = process.platform === 'win32' ? '\\\\?\\pipe\\sr-supervisor-cli-' + process.pid : path.join(os.tmpdir(), 'sr-supervisor-cli-' + process.pid + '.sock')

const run = (...args) => new Promise(resolve => {
  // No data folder, no game: if the supervisor did start, it would not stop by itself and the test would say so.
  const child = spawn(process.execPath, [FILE, ...args], {env: {...process.env, SR_SUPERVISOR_SOCKET: SOCKET, SR_SERVER_FILES: path.join(os.tmpdir(), 'sr-cli-none-' + process.pid), ADMIN_STEAM_ID: ''}})
  let out = '', err = ''
  child.stdout.on('data', d => { out += d }); child.stderr.on('data', d => { err += d })
  const timer = setTimeout(() => { child.kill('SIGKILL'); resolve({code: 'still running', out, err}) }, 8000)
  child.on('close', code => { clearTimeout(timer); resolve({code, out, err}) })
})

;(async () => {
  // Nobody answers: no state to give, and a wrong word starts nothing.
  let r = await run('status')
  assert.equal(r.code, 1); assert.match(r.err, /does not answer/)
  assert.equal((await run('health')).code, 1)
  for (const word of ['statut', 'start', '--help', 'stop']) {
    r = await run(word)
    assert.equal(r.code, 2, word); assert.match(r.err, /Unknown command .* Nothing was started/); assert.equal(r.out, '')
  }

  // A supervisor answers at that place: asked, never replaced.
  const asked = []
  const first = net.createServer(socket => {
    socket.setEncoding('utf8')
    socket.on('error', () => {})
    socket.on('data', text => { asked.push(JSON.parse(text).cmd); socket.write(JSON.stringify({ok: true, game: 'online', world: 'Base', players: 2, since: '2026-12-23T22:00:00.000Z', build: '27247824', mode: null, address: '203.0.113.7:7777', passwordRequired: true}) + '\n') })
  })
  await new Promise(done => first.listen(SOCKET, done))
  try {
    r = await run('status')
    assert.equal(r.code, 0)
    assert.deepEqual(JSON.parse(r.out), {game: 'online', world: 'Base', players: 2, since: '2026-12-23T22:00:00.000Z', build: '27247824', mode: null})
    assert.ok(!r.out.includes('203.0.113'), 'the address of the server is never printed')
    assert.equal((await run('health')).code, 0)
    // Run a second time without a word: it stops at once and leaves the first one where it is.
    r = await run()
    assert.equal(r.code, 3); assert.match(r.err, /already runs .* nothing was started/); assert.equal(r.out, '')
    assert.equal((await run('health')).code, 0, 'the first supervisor still answers at its place')
    assert.deepEqual([...new Set(asked)], ['status'], 'nothing but its state was asked')
  } finally { await new Promise(done => first.close(done)) }
  console.log('PASS: supervisor run by hand: state and health only, unknown words and a second supervisor refused')
})().catch(e => { console.error(e); process.exit(1) })
