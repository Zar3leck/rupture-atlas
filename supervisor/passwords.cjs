'use strict'
const fs = require('node:fs')
const crypto = require('node:crypto')
const path = require('node:path')
const key = crypto.createPublicKey(fs.readFileSync(path.join(__dirname, 'public.pem')))
const fingerprint = crypto.createHash('sha256').update(key.export({format:'der',type:'spki'})).digest('hex')
if (fingerprint !== 'a71d405d8e4f2a09a0a5ebe69d22c8995f99fbe52454d0f214a95ed737bcffe8')
  throw Error('Unexpected public key for CL131596')

function encrypt(secret, min, label) {
  if (typeof secret !== 'string' || secret.length < min || secret.length > 501 || /[^\x20-\x7e]/.test(secret))
    throw Error(label + ' requires ' + min + ' to 501 printable ASCII characters')
  const data = crypto.publicEncrypt({key, padding:crypto.constants.RSA_PKCS1_PADDING}, Buffer.from(secret))
  return JSON.stringify({password:data.toString('base64')})
}

function passwords(env) {
  const changes = new Map()
  for (const [name, file, min] of [['PLAYER_PASSWORD','PlayerPassword.json',1],['ADMIN_PASSWORD','Password.json',6]]) {
    if (env[name]) changes.set(file, encrypt(env[name], min, name))
  }
  return changes
}

function valid(content, file) {
  let obj
  try { obj = JSON.parse(content) } catch { return false }
  const value = obj?.password
  if (typeof value !== 'string') return false
  if (file === 'Password.json' && value === '') return true
  return /^[A-Za-z0-9+/]{683}=$/.test(value) && Buffer.from(value,'base64').toString('base64') === value
}

// Required, the default, keeps the join password. None opens the server to anyone who knows its address.
function openJoin(env) {
  const choice = String(env.JOIN_PASSWORD || 'Required').trim().toLowerCase()
  if (!['required','none'].includes(choice)) throw Error('JOIN_PASSWORD must be Required or None')
  return choice === 'none'
}

// The join password put aside when the server was opened without one (prepare.cjs moves it under Backups/Settings, whose folders are
// named by date): the last one kept, as the game encrypted it, or null. Required again, the server takes it back.
function keptJoin(root = '.') {
  const store = path.join(root, 'Backups', 'Settings')
  let names
  // Two folders of the same second: the exact time of the folder decides, their names end at random.
  const when = n => fs.statSync(path.join(store, n)).mtimeMs
  try { names = fs.readdirSync(store).filter(n => /^\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d-/.test(n)).sort((a, b) => (a.slice(0, 19) === b.slice(0, 19) ? when(b) - when(a) : a < b ? 1 : -1)) } catch { return null }
  for (const name of names) {
    const file = path.join(store, name, 'PlayerPassword.json')
    try { if (fs.lstatSync(file).isFile()) { const text = fs.readFileSync(file, 'utf8'); if (valid(text, 'PlayerPassword.json')) return text } } catch {}
  }
  return null
}

module.exports = {passwords, valid, openJoin, keptJoin}
