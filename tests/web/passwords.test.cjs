'use strict'
// Password files of a dedicated server made in the browser (web/public/js/passwords.js) and the single file to use offline
// (tools/password-generator.html): the same key and the same result as the container (supervisor/passwords.cjs).
// Run: node tests/run.cjs passwords
const assert = require('node:assert/strict'), crypto = require('node:crypto'), fs = require('node:fs'), path = require('node:path')
const root = path.join(__dirname, '..', '..')
const Pages = require(path.join(root, 'web', 'public', 'js', 'passwords.js')), container = require(path.join(root, 'supervisor', 'passwords.cjs'))
const key = crypto.createPublicKey(fs.readFileSync(path.join(root, 'supervisor', 'public.pem'))), jwk = key.export({ format: 'jwk' })
const modulus = BigInt('0x' + Buffer.from(jwk.n, 'base64url').toString('hex'))

// The key of the page is the key of the container, and so is the key of the offline file.
assert.equal(Pages.N, modulus); assert.equal(Pages.E, BigInt('0x' + Buffer.from(jwk.e, 'base64url').toString('hex'))); assert.equal(Pages.K, 512)
const offline = fs.readFileSync(path.join(root, 'tools', 'password-generator.html'), 'utf8')
assert.equal(BigInt(/const N=BigInt\('(0x[0-9a-f]+)'\)/.exec(offline)[1]), modulus, 'the offline tool carries the same key')
assert.ok(!/https?:\/\//.test(offline.replace(/xmlns="[^"]*"/g, '')), 'the offline tool loads nothing from the network')

// With the same filling, the page gives exactly what Node gives for the same block.
const filling = n => new Uint8Array(n).fill(7)
for (const text of ['Essai-123', 'x', ' ~ ', 'a'.repeat(501)]) {
  const block = Pages.block(new TextEncoder().encode(text), filling)
  assert.equal(block[0], 0); assert.equal(block[1], 2); assert.equal(block[512 - text.length - 1], 0); assert.ok(block.slice(2, 512 - text.length - 1).every(x => x))
  assert.equal(Pages.encrypt(text, filling), crypto.publicEncrypt({ key, padding: crypto.constants.RSA_NO_PADDING }, Buffer.from(block)).toString('base64'), text.slice(0, 12))
}
// A file made by the page is one the container accepts, and it is different each time.
const first = Pages.file('Essai-123', 'admin'), second = Pages.file('Essai-123', 'admin')
assert.equal(first.name, 'Password.json'); assert.ok(container.valid(first.text, 'Password.json')); assert.notEqual(first.text, second.text)
assert.equal(Pages.file('p', 'player').name, 'PlayerPassword.json'); assert.ok(container.valid(Pages.file('p', 'player').text, 'PlayerPassword.json'))
assert.ok(first.text.endsWith('\n') && !first.text.includes('Essai'), 'the password is not in the file')
// The same limits as the container.
for (const [text, kind, ok] of [['12345', 'admin', false], ['123456', 'admin', true], ['', 'player', false], ['p', 'player', true], ['é12345', 'admin', false], ['a\tb1234', 'admin', false],
  ['a'.repeat(501), 'player', true], ['a'.repeat(502), 'player', false], ['123456', 'other', false], [123456, 'admin', false]]) {
  assert.equal(Pages.valid(text, kind), ok, JSON.stringify([String(text).slice(0, 8), kind]))
  if (!ok) assert.throws(() => Pages.file(text, kind), Error)
}
// A suggested password: 20 characters the game takes, never twice the same.
const made = Pages.suggest()
assert.equal(made.length, 20); assert.ok(Pages.valid(made, 'admin')); assert.notEqual(made, Pages.suggest())
console.log('passwords.test.cjs: same key and same result as the container, all tests passed')
