'use strict'
// The data folder Docker creates belongs to root: an empty one is given to the server, one with files is left alone, and root is left.
// It needs Linux and root, as in the build of the image.
const assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const {spawnSync} = require('node:child_process')
if (process.platform !== 'linux' || process.getuid() !== 0) { console.log('needs Linux and root, skipped'); process.exit(0) }
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-entry-'))
fs.chmodSync(root, 0o755)
const script = path.join(__dirname, '../../scripts/entrypoint.sh')
const run = cwd => spawnSync('bash', [script, 'sh', '-c', 'id -u; echo kept > written'], {cwd, encoding: 'utf8'})
try {
  const empty = path.join(root, 'empty'), full = path.join(root, 'full')
  fs.mkdirSync(empty, {mode: 0o755}); fs.mkdirSync(full, {mode: 0o755}); fs.writeFileSync(path.join(full, 'file'), 'mine')
  const first = run(empty)
  assert.equal(first.status, 0, first.stderr)
  assert.equal(first.stdout.trim().split('\n').pop(), '1000', 'the server never runs as root')
  assert.deepEqual([fs.statSync(empty).uid, fs.readdirSync(empty)], [1000, ['written']], 'given to the server, no test file left')
  const again = run(empty)
  assert.equal(again.status, 0, 'its own folder works the next time')
  assert.doesNotMatch(again.stdout + again.stderr, /New data folder/)
  const refused = run(full)
  assert.equal(refused.status, 1)
  assert.match(refused.stdout + refused.stderr, /chown -R 1000:1000/)
  assert.deepEqual([fs.statSync(full).uid, fs.readdirSync(full)], [0, ['file']], 'a folder with files is never changed')
  console.log('entrypoint: empty folder given, folder with files left alone, root left')
} finally { fs.rmSync(root, {recursive: true, force: true}) }
