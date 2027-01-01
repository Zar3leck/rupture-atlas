'use strict'
// Import of a save sent from the web interface, on a new server and next to existing worlds.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')
const assert = require('node:assert/strict')
const {randomBytes, createPublicKey} = require('node:crypto')
const {prepare, executable, saves} = require('../../supervisor/prepare.cjs')
const {problemOf, adminProblem} = require('../../supervisor/supervisor.cjs')

function install() {
  fs.mkdirSync(path.dirname(executable), {recursive: true})
  const key = createPublicKey(fs.readFileSync(path.join(__dirname, '..', '..', 'supervisor', 'public.pem')))
  const n = Buffer.from(key.export({format: 'jwk'}).n, 'base64url')
  fs.writeFileSync(executable, Buffer.alloc(1024 * 1024 - 42))
  fs.appendFileSync(executable, n.reverse().toString('base64'), 'utf16le')
}
const settings = {difficulty: 1}
const world = {itemData: {GameStateData: {}}, level: 'ChimeraMain', worldTimeSeconds: 12.5, timestamp: '20261212220910', gameVersion: {major: 0, minor: 4}, customGameSettings: settings}
const sav = (json = world) => { const text = Buffer.from(JSON.stringify(json)); const head = Buffer.alloc(4); head.writeUInt32LE(text.length); return Buffer.concat([head, zlib.deflateSync(text)]) }
const met = (over = {}) => Buffer.from(JSON.stringify({timestamp: '20261212220910', worldTimeSeconds: 12.5, gameVersion: {major: 0, minor: 4}, customGameSettings: settings, ...over}))
const stage = (id, metBuf = met()) => { const dir = 'Web/import-' + id; fs.mkdirSync(dir, {recursive: true}); fs.writeFileSync(dir + '/AutoSave0.sav', sav()); fs.writeFileSync(dir + '/AutoSave0.met', metBuf); return dir }
const secret = () => randomBytes(16).toString('hex')
const passwords = {PLAYER_PASSWORD: secret(), ADMIN_PASSWORD: secret()}
const read = f => fs.readFileSync(f, 'utf8')
const root = process.cwd()
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-import-'))
try {
  process.chdir(temp)
  fs.mkdirSync('Web')
  // First start: the game installs, the world waits for the first setup.
  assert.throws(() => prepare({}, install), e => e.setup === true)
  // The setup brings a save: it is checked, copied, and loaded, no new world is created.
  const first = stage('abcdef123')
  assert.equal(prepare({...passwords, SESSION_NAME: 'Home', SR_IMPORT: first}, install), 'load')
  const ds = JSON.parse(read('DSSettings.txt'))
  assert.equal(ds.SessionName, 'Home'); assert.equal(ds.StartNewGame, 'false'); assert.equal(ds.LoadSavedGame, 'true')
  assert.deepEqual(fs.readFileSync(saves + '/Home/AutoSave0.sav'), sav())
  assert(!fs.existsSync(first) && !fs.existsSync('.sr-setup-pending') && !fs.existsSync('.sr-first-launch'), 'staging and markers cleared')
  // Later, from the administration: a second world next to the first one.
  const second = stage('second99')
  assert.equal(prepare({SESSION_NAME: 'Copy', SR_IMPORT: second}, install), 'load')
  assert.equal(JSON.parse(read('DSSettings.txt')).SessionName, 'Copy')
  // Never over an existing world, never two mismatched files, never a path outside the staging folders.
  const third = stage('third999')
  assert.throws(() => prepare({SESSION_NAME: 'Home', SR_IMPORT: third}, install), /already exists\. Choose another name/)
  assert.deepEqual(fs.readFileSync(saves + '/Home/AutoSave0.sav'), sav(), 'the existing world is untouched')
  const wrong = stage('wrong9999', met({timestamp: '20261201000000'}))
  assert.throws(() => prepare({SESSION_NAME: 'Other', SR_IMPORT: wrong}, install), e => e.code === 'pair-mismatch')
  assert(!fs.existsSync(saves + '/Other'), 'nothing copied')
  assert.throws(() => prepare({SESSION_NAME: 'Other', SR_IMPORT: '../outside'}, install), /Invalid import folder/)
  assert.throws(() => prepare({SESSION_NAME: 'Other', SR_IMPORT: third, SR_RESTORE: '2026-12-12_12-00-00'}, install), /cannot run together/)
} finally {
  process.chdir(root)
  fs.rmSync(temp, {recursive: true, force: true})
}

// Why a start stopped, as codes the interface translates.
assert.equal(problemOf('Missing or invalid PlayerPassword.json'), 'player-password-missing')
assert.equal(problemOf('Missing or invalid Password.json'), 'admin-password-missing')
assert.equal(problemOf('A world named "Home" already exists. Choose another name for the imported save.'), 'world-exists')
assert.equal(problemOf('Missing save or metadata for world "X". This world does not exist'), 'world-missing')
assert.equal(problemOf('These two files are not from the same save: the .met was written on …'), 'save-invalid')
assert.equal(problemOf(null), 'other')

// The main administrator is required, unless the interface is turned off.
assert.equal(adminProblem({ADMIN_STEAM_ID: '76561198000000001'}), null)
assert.match(adminProblem({})[0], /is empty\. It is required/)
assert.match(adminProblem({ADMIN_STEAM_ID: '1234'})[0], /not a valid SteamID64/)
assert.match(adminProblem({WEB_UI: 'Off'})[0], /is empty/, 'the interface is required: no way around the administrator')
console.log('PASS: import on a new server and next to worlds, refusals, problem codes, required administrator')
