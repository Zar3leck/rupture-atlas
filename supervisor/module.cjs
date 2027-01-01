'use strict'
// Server module (on by default, can be turned off): UE4SS and our script, put beside the program of the game before it starts, and taken
// away when the module is off, when the build of the game has not been checked, or when the game crashed with it. In the last two cases
// nobody can turn it on again: only an update of Rupture Atlas does (a new build in BUILDS, or other files of the module). Only files we put there are ever replaced or removed: the
// list and the hash of each one are kept in a manifest. Another loader found there is left alone, and the module is refused.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto')

// Builds of the game on which the module was checked. An update of the game turns the module off until its build is added here.
const BUILDS = new Set(['27247824'])
const MANIFEST = '.rupture-atlas-module.json'
const MOD = 'ue4ss/Mods/RuptureAtlas'
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')
const inside = (root, rel) => {
  const full = path.resolve(root, rel)
  if (path.isAbsolute(rel) || !full.startsWith(path.resolve(root) + path.sep)) throw Error('A file of the module is outside the folder of the game')
  return full
}
const readOr = (f) => { try { return fs.readFileSync(f) } catch (e) { if (e.code === 'ENOENT') return null; throw e } }
function manifest(dir) {
  const b = readOr(path.join(dir, MANIFEST))
  if (!b) return {}
  const m = JSON.parse(b.toString('utf8'))
  if (!m || typeof m.files !== 'object' || m.files === null) throw Error('The list of the files of the module is unreadable')
  return m.files
}
function write(file, data) { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = file + '.tmp'; fs.writeFileSync(tmp, data); fs.renameSync(tmp, file) }

// The files of one run. all: with the settings and the logs too.
const RUN = /^(?:chat|alive|skills|say-\d+|cmd-\d+|reply-\d+|go-\d+)(?:\.txt)?(?:\.tmp)?$/
function clearRuntime(dir, all) {
  const own = inside(dir, MOD)
  let names = []
  try { names = fs.readdirSync(own) } catch { /* not there */ }
  for (const n of names) if (RUN.test(n) || (all && ['config.txt', 'module.log'].includes(n))) fs.rmSync(path.join(own, n), { force: true })
  if (!all || !Object.keys(manifest(dir)).length) return
  fs.rmSync(inside(dir, 'ue4ss/UE4SS.log'), { force: true })
  let cache = []
  try { cache = fs.readdirSync(inside(dir, 'ue4ss/cache')) } catch { /* none */ }
  for (const n of cache) if (/\.cache$/.test(n)) fs.rmSync(inside(dir, 'ue4ss/cache/' + n), { force: true })
}

/** Takes away the files we put in dir. One changed since by somebody else is kept, and said. Returns {removed, kept}. */
function remove(dir) {
  const files = manifest(dir), kept = []
  let removed = 0
  for (const [rel, hash] of Object.entries(files)) {
    const full = inside(dir, rel), b = readOr(full)
    if (!b) continue
    if (sha(b) !== hash) { kept.push(rel); continue }
    fs.unlinkSync(full); removed++
  }
  // What the module and its loader write while they run.
  clearRuntime(dir, true)
  const folders = new Set()
  for (const rel of [...Object.keys(files), `${MOD}/x`, 'ue4ss/cache/x']) for (let d = path.posix.dirname(rel); d !== '.'; d = path.posix.dirname(d)) folders.add(d)
  for (const d of [...folders].sort((a, b) => b.length - a.length)) { try { fs.rmdirSync(inside(dir, d)) } catch { /* not empty, or not there */ } }
  if (kept.length) write(path.join(dir, MANIFEST), JSON.stringify({ files: Object.fromEntries(kept.map((k) => [k, files[k]])) }))
  else fs.rmSync(path.join(dir, MANIFEST), { force: true })
  return { removed, kept }
}

/**
 * dir: folder of the program of the game. payload: {relative path: Buffer}. config: text of config.txt.
 * Returns {state: 'on' | 'off' | 'build' | 'foreign'}: on, off as asked, off because this build was not checked, off because another
 * loader is there. The game must be stopped.
 */
function sync({ dir, enabled, build, payload, config }) {
  if (!enabled || !BUILDS.has(String(build))) { const r = remove(dir); return { state: enabled ? 'build' : 'off', ...r } }
  const ours = manifest(dir)
  for (const rel of Object.keys(payload)) {
    const b = readOr(inside(dir, rel))
    if (b && sha(b) !== ours[rel] && sha(b) !== sha(payload[rel])) { const r = remove(dir); return { state: 'foreign', file: rel, ...r } }
  }
  // The list first: a start cut in the middle still knows what to take away.
  write(path.join(dir, MANIFEST), JSON.stringify({ files: { ...ours, ...Object.fromEntries(Object.entries(payload).map(([k, v]) => [k, sha(v)])) } }))
  for (const [rel, data] of Object.entries(payload)) write(inside(dir, rel), data)
  for (const rel of Object.keys(ours)) if (!(rel in payload)) fs.rmSync(inside(dir, rel), { force: true })
  clearRuntime(dir, false)
  writeConfig(dir, config)
  return { state: 'on' }
}
const writeConfig = (dir, config) => write(inside(dir, `${MOD}/config.txt`), config)


// ---- The lock after a crash -------------------------------------------------------------------------------------------------------------
// One crash within START_MS of the launch, or two within DAY_MS, while the module was on: it is blocked for this build with these files.
const START_MS = 5 * 60000, DAY_MS = 24 * 3600000
const STATE = 'Web/module-state.json'
const PAYLOAD = process.env.SR_MODULE_PAYLOAD || '/opt/sr/server-module/payload'
const PROGRAM = 'StarRupture/Binaries/Win64'
function readPayload(root = PAYLOAD) {
  const out = {}
  const walk = (rel) => { for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) { const r = rel ? rel + '/' + e.name : e.name; if (e.isDirectory()) walk(r); else if (e.isFile()) out[r] = fs.readFileSync(path.join(root, r)) } }
  walk('')
  for (const need of ['dwmapi.dll', 'ue4ss/UE4SS.dll', `${MOD}/Scripts/main.lua`]) if (!out[need]) throw Error('The files of the module are incomplete')
  return out
}
const revisionOf = (payload) => sha(Object.keys(payload).sort().map((k) => k + ':' + sha(payload[k])).join('\n')).slice(0, 16)
function readState(root) {
  try { const s = JSON.parse(fs.readFileSync(path.join(root, STATE), 'utf8')); return s && typeof s === 'object' && !Array.isArray(s) ? s : {} } catch { return {} }
}
const saveState = (root, s) => write(path.join(root, STATE), JSON.stringify(s))
const isBlocked = (s, build, revision) => Boolean(s.blocked && s.blocked.build === build && s.blocked.revision === revision)

/** Before a start of the game. root: the data folder. dir: folder of the installation, in root. Returns the state kept for the page. */
function prepare({ root, dir, build, settings, config, payload = readPayload(), now = Date.now() }) {
  const revision = revisionOf(payload), before = readState(root), blocked = isBlocked(before, build, revision)
  const r = sync({ dir: path.join(root, dir, PROGRAM), enabled: settings.enabled && !blocked, build, payload, config })
  const state = blocked && settings.enabled ? 'blocked' : r.state
  const next = { state, build, revision, at: now, ...(r.file ? { file: r.file } : {}), ...(blocked ? { blocked: before.blocked } : {}),
    crashes: (Array.isArray(before.crashes) ? before.crashes : []).filter((t) => now - t < DAY_MS && before.revision === revision && before.build === build) }
  saveState(root, next)
  return next
}
/** After a game that ended badly. Returns true when the module is now blocked. */
function crashed({ root, now = Date.now() }) {
  const s = readState(root)
  if (s.state !== 'on') return false
  const crashes = [...(s.crashes || []), now], start = now - s.at < START_MS
  const block = start || crashes.length >= 2
  saveState(root, { ...s, crashes, ...(block ? { blocked: { build: s.build, revision: s.revision, at: now, reason: start ? 'start' : 'repeated' } } : {}) })
  return block
}
/** For the page: {state, build, locked, reason, alive}. locked: it cannot be turned on. alive: seconds since the module last said it runs. */
function view({ root, dir, now = Date.now() }) {
  const s = readState(root)
  let alive = null
  try { alive = Math.max(0, Math.round((now - fs.statSync(path.join(root, dir, PROGRAM, MOD, 'alive')).mtimeMs) / 1000)) } catch { /* not started yet */ }
  const locked = s.state === 'build' || Boolean(s.blocked)
  return { state: s.blocked ? 'blocked' : s.state || 'none', build: s.build || null, locked, reason: s.blocked ? s.blocked.reason : null, since: s.blocked ? s.blocked.at : null, alive: s.state === 'on' ? alive : null }
}

// ---- The chat of the game ------------------------------------------------------------------------------------------------------------------
/** The messages of this run, oldest first: [{at, name, text}]. The module writes them, one "time<tab>name<tab>text" a line. */
function readChat({ root, dir, max = 100 }) {
  const file = path.join(root, dir, PROGRAM, MOD, 'chat.txt')
  let fd
  try { fd = fs.openSync(file, 'r') } catch { return [] }
  try {
    const size = fs.fstatSync(fd).size, from = Math.max(0, size - 65536), b = Buffer.alloc(size - from)
    fs.readSync(fd, b, 0, b.length, from)
    const lines = b.toString('utf8').split('\n'); if (from) lines.shift()
    return lines.map((l) => { const [at, name, ...text] = l.replace(/\r$/, '').split('\t'); return { at: Number(at) * 1000, name, text: text.join(' ') } })
      .filter((m) => Number.isFinite(m.at) && m.at > 0 && m.name && m.text).slice(-max)
  } finally { fs.closeSync(fd) }
}
/** A message for the game, left for the module. seq: 1, 2, 3… since the start of the game. */
function leaveMessage({ root, dir, seq, name, text }) { write(path.join(root, dir, PROGRAM, MOD, `say-${seq}.txt`), name + '\n' + text + '\n') }

// ---- The levels of the connected players ------------------------------------------------------------------------------------------------------
const SKILLS = ['Movement', 'Combat', 'Survival']
/** {character: [{skill, level, experience}]}, or null when the module has not written them for SKILLS_MS, or is writing them. */
const SKILLS_MS = 15000
function readSkills({ root, dir, now = Date.now() }) {
  const file = path.join(root, dir, PROGRAM, MOD, 'skills.txt')
  let lines
  try { const st = fs.statSync(file); if (now - st.mtimeMs > SKILLS_MS || st.size > 65536) return null; lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/) } catch { return null }
  if (lines.pop() !== 'end') return null
  const out = Object.create(null)
  for (const l of lines) {
    const [name, ...cells] = l.split('\t'), list = []
    for (const c of cells) { const m = /^(\d):(\d{1,4}):(\d{1,9})$/.exec(c); if (m && SKILLS[m[1]]) list.push({ skill: SKILLS[m[1]], level: Number(m[2]), experience: Number(m[3]) }) }
    if (/^\w{1,120}$/.test(name) && list.length) out[name] = list
  }
  return out
}

// ---- Commands typed in the chat ------------------------------------------------------------------------------------------------------------
/** The commands waiting, in order, each taken once: [{player, steamId, key, name, text, wave}]. wave: seconds before the next warning, -1 in a wave, null unknown. */
function takeCommands({ root, dir, max = 20 }) {
  const own = path.join(root, dir, PROGRAM, MOD)
  let names = []
  try { names = fs.readdirSync(own) } catch { return [] }
  const out = []
  for (const n of names.filter((x) => /^cmd-\d+\.txt$/.test(x)).sort((a, b) => parseInt(a.slice(4), 10) - parseInt(b.slice(4), 10)).slice(0, max)) {
    const file = path.join(own, n)
    let lines
    try { lines = fs.readFileSync(file, 'utf8').slice(0, 4096).split(/\r?\n/); fs.unlinkSync(file) } catch { continue }
    const [player, steamId, key, name, text, wave] = lines
    if (/^\d{1,9}$/.test(player || '') && text && text.startsWith('/')) out.push({ player: Number(player), steamId: steamId || '', key: key || '', name: name || '', text: [...text].slice(0, 200).join(''), wave: /^-?\d{1,9}$/.test(wave || '') ? Number(wave) : null })
  }
  return out
}
/** An answer for one player. seq as for leaveMessage. */
function leaveReply({ root, dir, seq, player, color, text }) { write(path.join(root, dir, PROGRAM, MOD, `reply-${seq}.txt`), `${player}\n${color}\n${text}\n`) }
/** A player to move (cm), by the name of their character in the game. seq as for leaveMessage. */
function leaveMove({ root, dir, seq, pawn, x, y, z }) { write(path.join(root, dir, PROGRAM, MOD, `go-${seq}.txt`), [pawn, x, y, z].join('\n') + '\n') }

module.exports = { sync, remove, writeConfig, prepare, crashed, view, readChat, readSkills, leaveMessage, takeCommands, leaveReply, leaveMove, revisionOf, BUILDS, MANIFEST, MOD, PROGRAM, STATE }

// Called by launch.sh: "prepare DIRECTORY" before the game starts, "crashed" after it ended badly. A fault here never stops the game:
// it starts without the module.
if (require.main === module) {
  const { say } = require('./log.cjs'), root = process.env.SR_SERVER_FILES || '/home/steam/server-files'
  const [action, dir = '.'] = process.argv.slice(2)
  if (action === 'crashed') {
    if (crashed({ root })) say('Module', 'error', 'The game crashed with the server module. The module is turned off and stays off until an update of Rupture Atlas.')
  } else if (action === 'prepare') {
    try {
      const S = require('../web/server/settings.cjs'), M = require('../web/server/module-settings.cjs')
      const settings = S.load(root, process.env).settings.module, build = require('./maintenance.cjs').installed(dir, root)
      const r = prepare({ root, dir, build, settings, config: M.render(settings) })
      const told = { on: ['good', 'The server module is on.'], off: ['info', 'The server module is off.'],
        build: ['warn', `The server module has not been checked on this version of the game (build ${build}). It stays off until an update of Rupture Atlas.`],
        blocked: ['warn', 'The server module stays off: the game crashed with it. An update of Rupture Atlas is needed.'],
        foreign: ['warn', `The server module is not installed: another loader is beside the game (${r.file}). It was left as it is.`] }[r.state]
      say('Module', told[0], told[1])
    } catch (error) {
      try { remove(path.join(root, dir, PROGRAM)) } catch { /* said below */ }
      try { saveState(root, { ...readState(root), state: 'error', at: Date.now() }) } catch { /* said below */ }
      say('Module', 'warn', `The server module could not be prepared (${error.message}). The game starts without it.`)
    }
  }
}
