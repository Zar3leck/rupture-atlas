'use strict'
// Main process of the container. The container stays up while the game server
// stops, starts and restarts: the Web interface keeps answering. Only a stop of
// the container stops everything, after the save that launch.sh asks for.
//
//   tini -> flock -> supervisor.cjs -> launch.sh (one game run, unchanged cycle)
//                                   -> web/server/main.cjs (the web interface, always)
//
// Commands come from the interface on a Unix socket, one JSON object per line.
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')
const {execFile,spawn} = require('node:child_process')
const {promisify} = require('node:util')
const {setTimeout: sleep} = require('node:timers/promises')
const {createManagement} = require('../web/server/management.cjs')
const {newWorldValues, fromGame, merge, toOverrides} = require('../web/server/gamesettings.cjs')
const {checkPair, readMet} = require('./savepair.cjs')
const {pending: setupPendingFile, worldEditSnapshot, settingsOfMeta, worldSaveSlot} = require('./prepare.cjs')
const {restoreMark, stat} = require('./files.cjs')
const {archiveDir} = require('./snapshots.cjs')
const {selected} = require('./maintenance.cjs')
const serverModule = require('./module.cjs')
const restartPlan = require('../web/server/restart-plan.cjs')
const SAVE_EDITS = {discovery: require('./discovery.cjs'), progress: require('./progress.cjs'), inventory: require('./inventory.cjs'), storage: require('./storage.cjs'), ...require('./building.cjs')}
const importProcess = promisify(execFile)

const {port: controlPort} = require('./control.cjs')
const gamePort = require('./port.cjs')
const LAUNCH = process.env.SR_LAUNCH || '/opt/sr/scripts/launch.sh'
const WEB_MAIN = process.env.SR_WEB_MAIN || '/opt/sr/web/server/main.cjs'
const SOCKET = process.env.SR_SUPERVISOR_SOCKET || '/tmp/sr-supervisor.sock'
const RING = 500
const ansi = /\x1b\[[0-9;?]*[A-Za-z]/g
// Same rules as files.cjs (world) and snapshots.cjs (archive folder).
const WORLD = /^[a-zA-Z0-9_][a-zA-Z0-9_ .-]{0,63}$/
const ARCHIVE = /^\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d(_\d{1,2})?$/
// Colour codes of log.cjs, back to their level.
const LEVELS = {'1;32': 'good', '35': 'note', '1;33': 'hold', '33': 'warn', '1;31': 'error'}

// Game states, as the interface shows them.
//   stopped    no game process, by request
//   preparing  launch.sh checks the settings and the game files
//   loading    the game loads the world
//   waiting    the world is loaded, Epic still lists the former session
//   online     players can join
//   stopping   the game saves and closes
//   crashed    the game ended without being asked to
//   error      the game was not started, a setting has to be corrected (problem.code says which)
//   setup      the game is installed, the first setup of the web interface is not finished (launch.sh exit code 3)
// The lines of launch.sh and log.cjs tell the state. They are this image's own
// lines, covered by log.test.cjs; supervisor.test.cjs checks the markers.
function readState(line, now = Date.now()) {
  const text = line.replace(ansi, '')
  if (/Starting the game server\./.test(text)) return {game: 'loading'}
  // The EOS line comes before the launch line: it only gives the opening time.
  const wait = /players can join in (\d+) s\b/i.exec(text)
  if (wait) return {openAt: now + Number(wait[1]) * 1000}
  // The yellow block: the world is loaded, Epic still lists the former session.
  if (/SERVER STARTED/.test(text)) return {game: 'waiting'}
  if (/SERVER ONLINE/.test(text)) return {game: 'online', openAt: null}
  // Settings mode: the start map is ready for the official management (shown as "settings").
  if (/SETTINGS MODE\b/.test(text)) return {game: 'online', openAt: null}
  // What the online block says to the players (address only when the log shows it).
  const address = /^\s*Address\s+(\S+:\d+)\s*$/.exec(text)
  if (address) return {address: address[1]}
  const password = /^\s*Password\s+(required|none)\b/.exec(text)
  if (password) return {passwordRequired: password[1] === 'required'}
  const build = /\|\s*Launch\s*\|\s*Game build\s+(\d+)\s*$/.exec(text)
  if (build) return {build: build[1]}
  if (/Stop requested|Closing the game server/.test(text)) return {game: 'stopping'}
  return null
}

// Why a preparation stopped, as a code the interface translates (never a generic error).
function problemOf(text) {
  const t = String(text || '')
  if (/Missing or invalid Password\.json/.test(t)) return 'admin-password-missing'
  if (/Missing or invalid PlayerPassword\.json/.test(t)) return 'player-password-missing'
  if (/already exists\. Choose another name/.test(t)) return 'world-exists'
  if (/Missing save or metadata for world/.test(t)) return 'world-missing'
  if (/not from the same save|is not a StarRupture|damaged|incomplete or damaged/.test(t)) return 'save-invalid'
  if (/Steam/.test(t)) return 'steam'
  return 'other'
}
// The main administrator of the web interface is required. Null when it is valid.
function adminProblem(env) {
  const id = String(env.ADMIN_STEAM_ID || '').trim()
  if (/^7656119\d{10}$/.test(id)) return null
  return [
    id ? 'The Administrator Steam ID (ADMIN_STEAM_ID) is not a valid SteamID64: it has 17 digits and starts with 7656119.'
       : 'The Administrator Steam ID (ADMIN_STEAM_ID) is empty. It is required.',
    'Only this Steam account can open the web interface to set up the server: without it, anyone reaching the page could take control.',
    'Find your SteamID64 at https://store.steampowered.com/account/ (under the account name), enter it in the container settings, then start the container again.',
  ]
}

// Settings mode (game settings of the world, official server management of the game): the game waits on its
// start map, no world loaded, until the Web interface applies the settings or cancels. mode is null, 'settings'
// (start map, nothing applied yet) or 'applying' (the world loads with its new settings, then the game restarts normally).
function createSupervisor({env = process.env, spawnImpl = spawn, write = chunk => process.stdout.write(chunk), say,
  loadSettings, control, portSeen = gamePort.published, now = Date.now, planMs = 5000, restartDelay = 30000, webDelay = 5000,
  // Watch of the Web interface: asked every webCheckMs (after webGraceMs), restarted after webFailLimit missed answers in a row.
  webCheckMs = 30000, webGraceMs = 60000, webFailLimit = 3, webProbe = null,
  // Longest wait of a restore for its copy (stop, archive, preparation); the interface waits 120 s.
  restoreWaitMs = 100000,
  settingsTimeout = 15 * 60000, applyTimeout = 5 * 60000,
  managementFor = createManagement, customTimeout = 180000, customPollMs = 1000} = {}) {
  const state = {game: 'stopped', since: new Date(now()).toISOString(), openAt: null, launched: false, code: null, mode: null, settingsUntil: null, problem: null}
  let modeTimer = null
  const lines = []
  let game = null, web = null, wanted = false, closing = false, pendingEnv = {}
  let crashes = [], restartTimer = null, webTimer = null, exitWaiters = [], lastEnv = env, webRestartAsked = false
  let webStartedAt = 0, webFails = 0, watchTimer = null
  // Settings of the interface given to the running game, to tell when a change waits for a restart (survives a page reload).
  let appliedSettings = null
  const log = (level, text) => (say ? say('Server', level, text) : write(text + '\n'))
  // Waiters of a restore: told when the next start has passed its preparation (copy done) or stopped on an error.
  let prepWaiters = [], prepError = null
  const settlePrep = () => {
    if (!prepWaiters.length) return
    if (state.game === 'preparing') { for (const w of prepWaiters) w.armed = true; return }
    const done = state.launched ? {ok: true} : state.game === 'error' ? {ok: false, error: prepError || 'The preparation of the world failed'} : null
    if (!done) return
    for (const w of prepWaiters.filter(x => x.armed)) { prepWaiters = prepWaiters.filter(x => x !== w); w.resolve(done) }
  }
  const set = (patch) => {
    const before = state.game
    Object.assign(state, patch)
    if (patch.game && patch.game !== before) state.since = new Date(now()).toISOString()
    if (patch.game === 'preparing') prepError = null
    settlePrep()
  }
  function waitPrepared(ms) {
    return new Promise(resolve => {
      const w = {armed: false, resolve: r => { clearTimeout(w.timer); resolve(r) }}
      w.timer = setTimeout(() => { prepWaiters = prepWaiters.filter(x => x !== w); resolve({ok: false, error: 'The restore is taking too long'}) }, ms)
      if (w.timer.unref) w.timer.unref()
      prepWaiters.push(w)
    })
  }
  // Recent lines for the interface, as the console shows them: a line that
  // rewrites the previous one (cursor up, erase) replaces it, and each line
  // keeps the level given by its colour in log.cjs.
  const levels = []
  const keeper = () => {
    let partial = ''
    return chunk => {
      write(chunk)
      const parts = (partial + String(chunk)).split('\n')
      partial = parts.pop()
      if (partial.length > 8192) { parts.push(partial); partial = '' }
      for (const raw of parts) take(raw)
    }
  }
  const take = raw => {
    for (const piece of raw.split('\r')) {
      if (piece.includes('\x1b[1A') && lines.length) { lines.pop(); levels.pop() }
      const line = piece.replace(ansi, '').trimEnd()
      if (!line) continue
      const code = (/\x1b\[([0-9;]+)m/.exec(piece.replace(/\x1b\[0m/g, '')) || [])[1]
      lines.push(line); levels.push(LEVELS[code] || '')
      // First error of a preparation (launch.sh, prepare.cjs): the reason given back to a restore.
      if (state.game === 'preparing' && !prepError && /\bERROR [·-] /.test(line)) prepError = line.replace(/^.*?\bERROR [·-] /, '').trim()
      if (lines.length > RING) { lines.shift(); levels.shift() }
      const seen = readState(line, now())
      if (seen && game) {
        if (seen.game === 'loading') { state.launched = true; settlePrep() }
        // A stop in progress keeps its state until the game process ends.
        if (!seen.game || state.game !== 'stopping' || seen.game === 'stopping') set(seen)
      }
    }
  }
  const keep = keeper()
  function gameEnv() {
    let extra = {}
    if (loadSettings) {
      try {
        const loaded = loadSettings()
        if (loaded && loaded.env) extra = loaded.env
        for (const warning of (loaded && loaded.warnings) || []) log('warn', warning)
      } catch (error) { log('warn', 'The settings of the interface could not be read (' + error.message + '). The container settings are used.') }
    }
    appliedSettings = settingsKey(extra)
    // Passwords, a restore or a new world requested in the interface apply to the next start only.
    const once = pendingEnv; pendingEnv = {}
    lastEnv = {...env, ...extra, ...once, SR_SUPERVISED: '1'}
    return lastEnv
  }
  // The watch of the interface is read live by the supervisor: changing it needs no restart of the game.
  function settingsKey(env) { const {SR_WEB_WATCHDOG, ...rest} = env || {}; return JSON.stringify(rest) }
  // The server module: what launch.sh made of it, and the messages left for it since this start of the game.
  let saySeq = 0, replySeq = 0, moveSeq = 0
  // The next restart: asked for later by hand (manualAt), or the next one of the automatic restarts (restart-plan.cjs). The soonest wins.
  // Told in the game by the module. A game online for less than ten minutes is left alone, and a restart missed by more than five minutes
  // (computer asleep) is dropped.
  let manualAt = null, planned = null, skipUntil = 0, planTimer = null
  function nextRestart() {
    if (!game || state.game !== 'online' || state.mode) return null
    let auto = null
    try { const s = loadSettings(); if (s.restarts) auto = restartPlan.next(s.restarts, Math.max(now(), (Date.parse(state.since) || 0) + 600000, skipUntil), s.env.TZ) } catch {}
    return manualAt !== null && (auto === null || manualAt <= auto) ? {at: manualAt, auto: false} : auto !== null ? {at: auto, auto: true} : null
  }
  function checkRestart() {
    if (planned && planned.at <= now()) {
      const due = planned
      planned = null
      if (!due.auto) manualAt = null
      if (game && state.game === 'online' && !state.mode && now() - due.at < 300000) {
        log('info', due.auto ? 'Automatic restart of the game server, at the time chosen in the settings.' : 'Planned restart of the game server.')
        restartGame().catch(() => {})
        return
      }
    }
    const before = planned ? planned.at : null
    planned = nextRestart()
    if ((planned ? planned.at : null) !== before) tellModule()
  }
  function tellModule() {
    try { if (serverModule.view(moduleAt()).state === 'on') serverModule.writeConfig(path.join(worldData(), serverModule.PROGRAM), moduleText()) } catch {}
  }
  const moduleText = () => require('../web/server/module-settings.cjs').render(loadSettings().module, {restartAt: planned ? Math.round(planned.at / 1000) : null})
  const moduleAt = () => ({root: dataDir(), dir: installation()})
  const moduleWanted = () => { try { return loadSettings().module.enabled } catch { return null } }
  // Turned on or off since the game started. Locked, it stays off whatever is asked: no restart would change that.
  function moduleWaits() {
    const v = serverModule.view(moduleAt()), want = moduleWanted()
    return want !== null && !v.locked && ((v.state === 'on' && !want) || (v.state === 'off' && want))
  }
  // True while the game runs with settings older than those saved in the interface, or with a password waiting for the next start.
  function restartNeeded() {
    if (!game || state.mode) return false
    try { if (moduleWaits()) return true } catch {}
    if (Object.keys(pendingEnv).some(k => k === 'PLAYER_PASSWORD' || k === 'ADMIN_PASSWORD')) return true
    if (!loadSettings || appliedSettings === null) return false
    try { return settingsKey(loadSettings().env) !== appliedSettings } catch { return false }
  }
  function startGame() {
    if (game || closing) return false
    clearTimeout(restartTimer); restartTimer = null
    wanted = true; saySeq = 0; replySeq = 0; moveSeq = 0; manualAt = null; planned = null
    if (!planTimer) { planTimer = setInterval(checkRestart, planMs); if (planTimer.unref) planTimer.unref() }
    set({game: 'preparing', openAt: null, launched: false, code: null, address: null, passwordRequired: null, build: null, problem: null})
    const child = spawnImpl('bash', [LAUNCH], {env: gameEnv(), stdio: ['ignore', 'pipe', 'pipe']})
    game = child
    // Before the game takes its port (the preparation lasts longer than this look): is it published by Docker?
    const port = controlPort(lastEnv)
    state.portPublished = null
    portSeen(port).then(seen => {
      if (game !== child) return
      state.portPublished = seen
      if (seen === false) log('warn', 'Docker does not seem to publish UDP port ' + port + ': players could not join. Choose another game port in the interface, or publish ' + port + ':' + port + '/udp in the container settings.')
    }).catch(() => {})
    const out = keeper(), err = keeper()
    child.stdout.on('data', out); child.stderr.on('data', err)
    child.on('exit', (code, signal) => {
      game = null
      const asked = !wanted || closing
      const result = code === null ? 128 : code
      state.code = result
      // A game that ends by itself leaves the settings mode: the next start is a normal one.
      if (!asked && state.mode && state.mode !== 'creating') clearMode()
      if (asked) set({game: 'stopped', openAt: null})
      else if (!state.launched && result === 3) set({game: 'setup', openAt: null})
      else if (!state.launched) set({game: 'error', openAt: null, problem: {code: problemOf(prepError), text: prepError || null}})
      else if (result === 0) set({game: 'stopped', openAt: null})
      else {
        set({game: 'crashed', openAt: null})
        const t = now(); crashes = crashes.filter(c => t - c < 3600000); crashes.push(t)
        if (state.mode !== 'creating' && crashes.length <= 3) {
          log('warn', 'The game server ended unexpectedly. It starts again in ' + Math.round(restartDelay / 1000) + ' s.')
          restartTimer = setTimeout(() => { restartTimer = null; if (state.game === 'crashed') startGame() }, restartDelay)
          if (restartTimer.unref) restartTimer.unref()
        } else if (state.mode !== 'creating') log('error', 'The game server ended unexpectedly several times within an hour. It stays stopped: check the log, then start it from the interface.')
      }
      for (const done of exitWaiters.splice(0)) done(result)
    })
    return true
  }
  function stopGame() {
    wanted = false; manualAt = null; planned = null
    clearTimeout(restartTimer); restartTimer = null
    if (!game) { if (state.game === 'crashed' || state.game === 'error') set({game: 'stopped', problem: null}); return Promise.resolve(state.code) }
    set({game: 'stopping'})
    const ended = new Promise(done => exitWaiters.push(done))
    game.kill('SIGTERM')
    return ended
  }
  async function restartGame() { await stopGame(); return startGame() }
  function forceMark() {
    if (!game) return
    try { fs.writeFileSync('/tmp/sr-force-stop', new Date(now()).toISOString() + '\n', {mode: 0o600}); log('warn', 'Forced stop of the game server requested from the Web interface.') } catch {}
  }
  function startWeb() {
    if (closing) return
    const child = spawnImpl(process.execPath, [WEB_MAIN], {env: {...env, SR_SUPERVISOR_SOCKET: SOCKET}, stdio: ['ignore', 'pipe', 'pipe']})
    web = child; webStartedAt = now(); webFails = 0
    if (!watchTimer) { watchTimer = setInterval(() => { checkWeb().catch(() => {}) }, webCheckMs); if (watchTimer.unref) watchTimer.unref() }
    const out = keeper(), err = keeper()
    child.stdout.on('data', out); child.stderr.on('data', err)
    child.on('exit', () => {
      web = null
      if (closing) return
      // Restart asked from the interface (maintenance): at once, the game is not touched.
      if (webRestartAsked) {
        const why = webRestartAsked; webRestartAsked = false
        log('info', why === 'watch' ? 'The Web interface starts again after it stopped answering. The game server is not affected.' : 'The Web interface restarts on request. The game server is not affected.')
        webTimer = setTimeout(startWeb, 300); if (webTimer.unref) webTimer.unref(); return
      }
      log('warn', 'The Web interface stopped. It starts again in ' + Math.round(webDelay / 1000) + ' s. The game server is not affected.')
      webTimer = setTimeout(startWeb, webDelay); if (webTimer.unref) webTimer.unref()
    })
  }
  // Watch of the Web interface (setting "Web interface watch", On by default): a page that no longer answers is restarted, the game
  // goes on. A process that stopped is already restarted by its exit handler; this catches an interface alive but frozen.
  const webPort = Number(env.WEB_PORT || 8780)
  function webWatchOn() {
    if (String(env.SR_WEB_WATCHDOG || '').toLowerCase() === 'off') return false
    try { if (loadSettings) return String(loadSettings().env.SR_WEB_WATCHDOG || 'On').toLowerCase() !== 'off' } catch {}
    return true
  }
  const probe = webProbe || (() => new Promise(done => {
    const req = require('node:http').get({host: '127.0.0.1', port: webPort, path: '/', timeout: 5000}, res => { res.resume(); done(res.statusCode < 500) })
    req.on('timeout', () => { req.destroy(); done(false) })
    req.on('error', () => done(false))
  }))
  async function checkWeb() {
    if (!web || closing || webRestartAsked || now() - webStartedAt < webGraceMs) return
    if (!webWatchOn()) { webFails = 0; return }
    const child = web, ok = await probe()
    if (child !== web) return
    webFails = ok ? 0 : webFails + 1
    if (webFails < webFailLimit) return
    webFails = 0
    log('warn', 'The Web interface does not answer (' + webFailLimit + ' checks in a row). It starts again. The game server is not affected.')
    webRestartAsked = 'watch'
    try { child.kill('SIGTERM') } catch {}
    const t = setTimeout(() => { if (web === child) { try { child.kill('SIGKILL') } catch {} } }, 5000)
    if (t.unref) t.unref()
  }
  async function players() {
    if (state.game !== 'online' || !control) return null
    try { return await Promise.race([control.players(lastEnv), new Promise((_, no) => setTimeout(() => no(Error('timeout')), 3000).unref())]) } catch { return null }
  }
  const dataDir = () => env.SR_SERVER_FILES || '.'
  const installation = () => selected(lastEnv.SERVER_RELEASE,dataDir())
  const worldData = () => path.join(dataDir(),installation())
  const stamp = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + '_' +
    [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join('-')
  function archiveInfo(root, dir, name, saveName) {
    const relative = dir+'/'+name
    const info = stat(relative, root)
    if (!info?.isDirectory()) return null
    const folder = path.join(root, relative)
    let time
    try { time = new Date(fs.readFileSync(path.join(folder, 'created-utc.txt'), 'utf8').trim()).toISOString() } catch {
      const m = /^(\d{4})-(\d\d)-(\d\d)_(\d\d)-(\d\d)-(\d\d)/.exec(name)
      time = new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).toISOString()
    }
    const sizeBytes = fs.readdirSync(folder).reduce((sum, f) => sum + (fs.lstatSync(path.join(folder, f), {throwIfNoEntry:false})?.size || 0), 0)
    const revision = [info.ino,info.mtimeMs,info.ctimeMs,sizeBytes].join('-')
    return {name, saveName, time, sizeBytes, revision, verified:fs.existsSync(path.join(folder,'SHA256SUMS')),
      kept:fs.existsSync(path.join(folder,'kept-before-restore.txt'))}
  }
  function archives(world) {
    const root = worldData(), direct = archiveDir(world, 'AutoSave0.sav')
    if (!stat(direct,root)?.isDirectory()) return []
    const dirs = [{dir:direct, saveName:'AutoSave0.sav'}]
    for (const entry of fs.readdirSync(path.join(root,direct),{withFileTypes:true})) {
      if (entry.isDirectory() && !ARCHIVE.test(entry.name) && /^[a-zA-Z0-9_][a-zA-Z0-9_ .-]{0,100}$/.test(entry.name)) {
        const saveName = entry.name+'.sav'
        if (saveName !== 'AutoSave0.sav') dirs.push({dir:archiveDir(world,saveName),saveName})
      }
    }
    return dirs.flatMap(({dir,saveName}) => fs.readdirSync(path.join(root,dir),{withFileTypes:true})
      .filter(d=>d.isDirectory() && ARCHIVE.test(d.name)).map(d=>archiveInfo(root,dir,d.name,saveName)).filter(Boolean))
      .sort((a,b)=>b.time.localeCompare(a.time) || a.saveName.localeCompare(b.saveName) || b.name.localeCompare(a.name))
  }
  // Keep the original relative paths so a move can be undone by the server operator.
  function setAside(root, label, sources) {
    const shelf = 'Backups/Removed worlds'
    stat(shelf,root)
    fs.mkdirSync(path.join(root,shelf),{recursive:true,mode:0o700})
    const target = fs.mkdtempSync(path.join(root,shelf,label+'_'+stamp(new Date(now()))+'-'))
    const moved = []
    try {
      for (const source of sources) {
        const destination = path.join(target,source)
        fs.mkdirSync(path.dirname(destination),{recursive:true,mode:0o700})
        fs.renameSync(path.join(root,source),destination)
        moved.push(source)
      }
    } catch (error) {
      for (const source of moved.reverse()) {
        try { fs.renameSync(path.join(target,source),path.join(root,source)) } catch {
          log('error','A removal could not be fully undone. Check '+path.relative(root,target)+'.')
        }
      }
      throw error
    }
    return path.relative(root,target)
  }
  const changingWorld = () => state.mode || ['preparing','loading','waiting','stopping'].includes(state.game)
  // Stops the game if it runs, then starts it with what is pending.
  function relaunch() { if (game) restartGame(); else startGame() }
  function clearMode() {
    clearTimeout(modeTimer); modeTimer = null
    state.mode = null; state.settingsUntil = null
    delete pendingEnv.SR_START_MAP
    delete pendingEnv.SR_CUSTOM_CREATE
  }
  function armMode(ms, why) {
    clearTimeout(modeTimer)
    modeTimer = setTimeout(() => { modeTimer = null; if (state.mode) { log('warn', why); leaveMode() } }, ms)
    if (modeTimer.unref) modeTimer.unref()
  }
  // Back to a normal start of the world named in the settings.
  function leaveMode() { clearMode(); relaunch() }
  // What the interface sees: on the start map in settings mode the game is never "online".
  const shownGame = () => (state.mode === 'settings' && (state.game === 'online' || state.game === 'waiting') ? 'settings' : state.game)
  function worldsDir() {
    try {
      const base = path.join(worldData(), 'StarRupture/Saved/SaveGames')
      return fs.readdirSync(base, {withFileTypes: true}).filter(d => d.isDirectory() && WORLD.test(d.name)).map(d => d.name)
    } catch { return [] }
  }
  function customPlan(request) {
    if (typeof request.name !== 'string' || !WORLD.test(request.name) || !control) return null
    try {
      const plan = newWorldValues(request.settings)
      return plan.changed.length ? toOverrides(plan.settings) : null
    } catch { return null }
  }
  function configuredWorld() {
    try {
      const current = JSON.parse(fs.readFileSync(path.join(worldData(),'DSSettings.txt'),'utf8'))
      return {SESSION_NAME:current.SessionName, SAVE_GAME_NAME:current.SaveGameName}
    } catch { return {} }
  }
  async function loadCustomWorld(name, overrides, {setupEnv = null, revision = '', saveName = 'AutoSave0.sav'} = {}) {
    const previous = revision ? configuredWorld() : {}
    const resume = Boolean(game) && !setupEnv
    const readyFile = path.resolve(dataDir(), 'Web', '.custom-world-ready')
    state.mode = 'creating'
    let child, stage = 'starting the game on its start map'
    const deadline = now() + customTimeout
    const values = JSON.parse(overrides)
    async function until(fn) {
      while (!closing && child === game && now() < deadline) {
        const value = await fn()
        if (value && !closing && child === game) return value
        await sleep(customPollMs, undefined, {ref:false})
      }
      throw Error('Custom world launch interrupted or timed out')
    }
    try {
      await stopGame()
      if (closing) throw Error('Container stopping')
      fs.rmSync(readyFile, {force:true})
      pendingEnv = {...pendingEnv, ...setupEnv, SESSION_NAME:name, SAVE_GAME_NAME:saveName, SR_CUSTOM_READY:readyFile,
        ...(revision ? {SR_WORLD_EDIT_REVISION:revision} : {SR_CUSTOM_CREATE:'1'})}
      if (!startGame()) throw Error('The game could not start')
      child = game
      await until(() => state.launched)
      const dir = worldData()
      const management = managementFor({dir, port: controlPort(lastEnv), timeout: 5000})
      stage = 'waiting for the game management to answer'
      const token = await until(async () => {
        if (control.state(undefined, lastEnv) !== 'local') return null
        try { return await management.authenticate() } catch { return null }
      })
      stage = revision ? 'loading the saved world with its new settings' : 'creating the world with its settings'
      // The game can change maps even if the answer is lost. Never send the request twice.
      const answer = revision ? await management.apply(name, saveName, overrides, token) : await management.startCustom(name, overrides, token)
      if (answer !== 'SESSIONSTARTING') throw Error('The game refused the settings')
      stage = 'checking the settings of the loaded world'
      const matches = data => {
        try {
          const actual = fromGame(data)
          return Object.entries(values).every(([key, value]) => typeof value === 'number'
            ? Math.abs(actual[key] - value) < 1e-6 : actual[key] === value)
        } catch { return false }
      }
      await until(async () => matches(await management.liveSettings()))
      stage = revision ? 'checking the updated save' : 'checking the first save'
      const [sav, met] = control.savePair(dir)
      const expected = path.join(dir, 'StarRupture/Saved/SaveGames', name, saveName)
      if (path.resolve(sav) !== path.resolve(expected)) throw Error('Unexpected save destination')
      // SaveGame targets the loaded world. The pair must appear under the requested name and carry the requested values.
      if (revision || !fs.existsSync(sav) || !fs.existsSync(met)) await control.save({dir, env:lastEnv})
      await until(() => {
        try {
          const metadata = fs.readFileSync(met)
          const save = checkPair(fs.readFileSync(sav), metadata)
          return (revision || save.customGame) && matches(settingsOfMeta(readMet(metadata)))
        } catch { return false }
      })
      fs.mkdirSync(path.dirname(readyFile), {recursive:true})
      fs.writeFileSync(readyFile, '', {mode:0o600})
      if (setupEnv) fs.rmSync(path.join(dir, setupPendingFile), {force:true})
      if (appliedSettings !== null) {
        appliedSettings = settingsKey({...JSON.parse(appliedSettings), SESSION_NAME:name, SAVE_GAME_NAME:saveName})
      }
      clearMode()
      log('good', revision ? 'New game settings verified in the save of "'+name+'".' : 'The custom world "'+name+'" was created and its first save was verified.')
      return revision ? {ok:true, saveName} : {ok:true}
    } catch {
      try { fs.rmSync(readyFile, {force:true}) } catch {}
      if (!closing) await stopGame()
      clearMode()
      if (!closing) {
        if (setupEnv) set({game:'setup', openAt:null})
        if (revision) pendingEnv = {...pendingEnv, ...previous}
        if (resume) startGame()
        log('warn', 'Custom world launch stopped while '+stage+'. Any files written by the game were kept.')
      }
      return {ok:false, error:'Could not start the custom world while '+stage}
    }
  }
  // Commands that start a world, refused while the settings mode holds the game on its start map.
  const HELD = new Set(['start', 'restart', 'restore', 'new-world', 'load-world-settings', 'import-world', 'setup', 'discovery', 'progress', 'inventory', 'storage'])
  async function handle(request) {
    const cmd = request && request.cmd
    if (state.mode === 'creating' && (HELD.has(cmd) || ['stop', 'settings-leave', 'save', 'delete-world', 'delete-archive', 'keep-archive', 'web-restart'].includes(cmd))) {
      return {ok:false, error:'Custom world creation in progress'}
    }
    if (state.mode && HELD.has(cmd)) return {ok: false, error: 'Settings mode in progress'}
    switch (cmd) {
      case 'status': return {ok: true, game: shownGame(), since: state.since, openAt: state.openAt ? new Date(state.openAt).toISOString() : null,
        world: lastEnv.SESSION_NAME || null, players: state.mode === 'settings' ? 0 : await players(), code: state.code,
        port: controlPort(lastEnv), portPublished: state.portPublished ?? null, address: state.address || null, passwordRequired: state.passwordRequired ?? null, build: state.build || null,
        mode: state.mode, settingsUntil: state.settingsUntil, problem: state.problem, restartNeeded: restartNeeded(),
        restartAt: planned ? new Date(planned.at).toISOString() : null, restartAuto: planned ? planned.auto : false}
      // Is this port published by Docker? The port of the running game is taken: what was seen before its start.
      case 'port-check': {
        if (!Number.isInteger(request.port) || request.port < 1024 || request.port > 65535) return {ok: false, error: 'Invalid port'}
        const seen = game && request.port === controlPort(lastEnv) ? state.portPublished ?? null : await portSeen(request.port)
        return {ok: true, published: seen, open: seen === false ? await gamePort.open(async p => game && p === controlPort(lastEnv) ? state.portPublished : portSeen(p)) : []}
      }
      case 'module': return {ok: true, ...serverModule.view(moduleAt()), running: Boolean(game)}
      // The settings of the module saved by the interface: read again by the module within a few seconds.
      case 'module-config': {
        if (serverModule.view(moduleAt()).state !== 'on') return {ok: true, applied: false}
        serverModule.writeConfig(path.join(worldData(), serverModule.PROGRAM), moduleText())
        return {ok: true, applied: true}
      }
      case 'chat': return {ok: true, messages: serverModule.view(moduleAt()).state === 'on' && game ? serverModule.readChat(moduleAt()) : []}
      case 'skills': return {ok: true, players: serverModule.view(moduleAt()).state === 'on' && game ? serverModule.readSkills(moduleAt()) : null}
      case 'say': {
        const clean = (v, max) => typeof v === 'string' && v.trim() && [...v].length <= max && !/[\p{C}<>]/u.test(v)
        if (!clean(request.name, 48) || !clean(request.text, 200)) return {ok: false, error: 'Invalid message'}
        if (state.game !== 'online' || serverModule.view(moduleAt()).state !== 'on') return {ok: false, error: 'The server module is not running'}
        serverModule.leaveMessage({...moduleAt(), seq: ++saySeq, name: request.name.trim(), text: request.text.trim()})
        return {ok: true}
      }
      case 'commands': return {ok: true, commands: state.game === 'online' && serverModule.view(moduleAt()).state === 'on' ? serverModule.takeCommands(moduleAt()) : []}
      case 'reply': {
        if (!Number.isInteger(request.player) || typeof request.text !== 'string' || !request.text || [...request.text].length > 400 || /[\p{C}<>]/u.test(request.text) || !/^[a-z]{1,10}$/.test(request.color || '')) return {ok: false, error: 'Invalid answer'}
        if (serverModule.view(moduleAt()).state !== 'on') return {ok: false, error: 'The server module is not running'}
        serverModule.leaveReply({...moduleAt(), seq: ++replySeq, player: request.player, color: request.color, text: request.text})
        return {ok: true}
      }
      // A player moved by the module: {pawn, x, y, z} (cm). The interface has chosen the place, and looks where the player is afterwards.
      case 'move': {
        const {pawn, x, y, z} = request
        if (!/^BP_PlayerCharacter_C_\d{1,12}$/.test(pawn || '') || ![x, y, z].every(v => Number.isInteger(v) && Math.abs(v) < 2000000)) return {ok: false, error: 'Invalid place'}
        if (state.game !== 'online' || serverModule.view(moduleAt()).state !== 'on') return {ok: false, error: 'The server module is not running'}
        serverModule.leaveMove({...moduleAt(), seq: ++moveSeq, pawn, x, y, z})
        return {ok: true}
      }
      // {minutes: 1 to 60}, or null to cancel. Told in the game at the times chosen for the restart.
      case 'restart-later': {
        const {minutes} = request
        if (minutes !== null && !(Number.isInteger(minutes) && minutes >= 1 && minutes <= 60)) return {ok: false, error: 'Invalid delay'}
        if (minutes !== null && state.game !== 'online') return {ok: false, error: 'The game server is not online'}
        // Cancelled: the one shown. An automatic restart is only skipped, the following ones are kept.
        if (minutes !== null) manualAt = now() + minutes * 60000
        else if (planned && planned.auto) skipUntil = planned.at
        else manualAt = null
        checkRestart()
        log('info', minutes === null ? 'The next planned restart is cancelled.' : `The game server restarts in ${minutes} min, as asked.`)
        return {ok: true, restartAt: planned ? planned.at : null}
      }
      // The automatic restarts were changed in the interface.
      case 'restarts-changed': skipUntil = 0; checkRestart(); return {ok: true, restartAt: planned ? planned.at : null}
      case 'start': return startGame() ? {ok: true} : {ok: false, error: state.game === 'stopping' ? 'The game server is stopping' : 'The game server is already running'}
      // A stop ends the settings mode too: the game stays stopped, its next start is a normal one.
      // force: the game is closed at once, without a save (a game that no longer answers). launch.sh reads the mark.
      case 'stop': clearMode(); if (request.force === true) forceMark(); stopGame(); return {ok: true}
      case 'restart': if (request.force === true) forceMark(); restartGame(); return {ok: true}
      case 'settings-mode': {
        if (closing || state.mode || state.game === 'stopping') return {ok: false, error: state.mode ? 'Settings mode in progress' : 'The game server is busy'}
        state.mode = 'settings'; state.settingsUntil = new Date(now() + settingsTimeout).toISOString()
        // Read once by prepare.cjs and launch.sh: no world loads, no save is asked on that map.
        pendingEnv = {...pendingEnv, SR_START_MAP: '1'}
        armMode(settingsTimeout, 'No game setting was applied within ' + Math.round(settingsTimeout / 60000) + ' min. The world loads again, unchanged.')
        log('info', 'Settings mode: the game restarts on its start map, without a world, for the game settings of ' + (lastEnv.SESSION_NAME || 'the world') + '.')
        relaunch()
        return {ok: true, settingsUntil: state.settingsUntil}
      }
      case 'settings-applying': {
        if (state.mode !== 'settings') return {ok: false, error: 'Not in settings mode'}
        state.mode = 'applying'; state.settingsUntil = null
        armMode(applyTimeout, 'The new game settings did not finish in time. The world loads again normally.')
        return {ok: true}
      }
      case 'settings-leave': {
        if (!state.mode) return {ok: true}
        const applied = state.mode === 'applying'
        log('info', applied ? 'Game settings applied. The world loads again normally.' : 'Settings mode cancelled. The world loads again, unchanged.')
        leaveMode()
        return {ok: true}
      }
      case 'save': {
        if (state.mode === 'settings') return {ok: false, error: 'No world is loaded'}
        if (state.game !== 'online' || !control) return {ok: false, error: 'The game server is not online'}
        try { return {ok: true, file: path.basename(await control.save({env: lastEnv})) } } catch (error) { return {ok: false, error: error.message} }
      }
      case 'web-restart': {
        if (!web) return {ok: false, error: 'The Web interface is not running'}
        webRestartAsked = true
        const w = web, t = setTimeout(() => { try { w.kill('SIGTERM') } catch {} }, 300)
        if (t.unref) t.unref()
        return {ok: true}
      }
      case 'log': {
        const n = Math.min(Math.max(Number(request.lines) || 200, 1), RING)
        // levels[i]: good, note, hold, warn, error or '' (same colours as the container log).
        return {ok: true, lines: lines.slice(-n), levels: levels.slice(-n)}
      }
      // With the date and the size of the save of each world (the interface showed "—" on the real server).
      case 'worlds': {
        const current = configuredWorld(), root = worldData()
        const runningWorld = lastEnv.SESSION_NAME || current.SESSION_NAME
        const worlds = worldsDir().filter(name => !(state.mode === 'creating' && name === runningWorld)).map(name => {
          const active = name === runningWorld
          let lastSave = null, sizeBytes = null, saveName = null
          try {
            saveName = worldSaveSlot(root,name,active ? current.SAVE_GAME_NAME || 'AutoSave0.sav' : 'AutoSave0.sav')
            const sav = stat('StarRupture/Saved/SaveGames/'+name+'/'+saveName,root)
            lastSave = sav.mtime.toISOString(); sizeBytes = sav.size
          } catch {}
          return {name, active, restored:/^R-/.test(name), lastSave, sizeBytes, hasSave:Boolean(lastSave), saveName}
        })
        return {ok:true, worlds}
      }
      case 'password': {
        if (!['player', 'admin'].includes(request.kind) || typeof request.value !== 'string' || !request.value || request.value.length > 128) return {ok: false, error: 'Invalid password request'}
        pendingEnv[request.kind === 'player' ? 'PLAYER_PASSWORD' : 'ADMIN_PASSWORD'] = request.value
        return {ok: true}
      }
      case 'archives': {
        if (!WORLD.test(request.world || '')) return {ok: false, error: 'Invalid world name'}
        try { return {ok:true, archives:archives(request.world)} } catch { return {ok:false, error:'Archives could not be listed'} }
      }
      case 'restore': {
        const source = request.world || lastEnv.SESSION_NAME
        if (!WORLD.test(source || '') || !ARCHIVE.test(request.archive || '')) return {ok: false, error: 'Invalid restore request'}
        const saveName = request.saveName || 'AutoSave0.sav'
        let folder
        try {
          folder = archiveDir(source,saveName)+'/'+request.archive
          if (!archiveInfo(worldData(),archiveDir(source,saveName),request.archive,saveName)) return {ok:false,error:'Unknown archive'}
        } catch { return {ok:false,error:'Unknown archive'} }
        // The stop before the restore archives the world, and the rotation could remove the chosen archive:
        // a marker keeps it until prepare.cjs has copied it.
        try { fs.writeFileSync(path.join(worldData(), folder, restoreMark), new Date(now()).toISOString()) }
        catch { return {ok: false, error: 'The archive could not be protected before the restore'} }
        // launch.sh (prepare.cjs) keeps the current save as an archive, then copies and checks the chosen archive in place
        // (no new world). The answer waits for that copy.
        const playing = lastEnv.SESSION_NAME || source
        pendingEnv = {...pendingEnv, SESSION_NAME: source, SAVE_GAME_NAME:saveName, SR_RESTORE: request.archive}
        const prepared = waitPrepared(restoreWaitMs)
        relaunch()
        const r = await prepared
        // The game now runs the restored world: the status says so at once (it said the source world until the next start).
        if (r.ok) { lastEnv = {...lastEnv, SESSION_NAME: source}; return {ok: true, world: source, ...(request.saveName ? {saveName} : {})} }
        // The copy failed: the world played before starts again, unchanged, instead of staying stopped.
        log('warn', 'The restore did not succeed (' + r.error + '). The world ' + playing + ' starts again unchanged.')
        if (!game && state.game !== 'stopping') startGame()
        return {ok: false, error: r.error}
      }
      // Changes of the save of the world being played (discovery.cjs, progress.cjs, inventory.cjs, storage.cjs): the game stops with a save, prepare.cjs keeps that
      // save as an archive and changes it, the game starts again. The answer waits for the change; on an error the world starts unchanged.
      case 'discovery':
      case 'progress':
      case 'inventory':
      case 'storage':
      case 'building':
      case 'repair':
      case 'name': {
        const {valid, label} = SAVE_EDITS[cmd], {cmd: kind, ...asked} = request
        if (!valid(asked)) return {ok: false, error: 'Invalid ' + label + ' request'}
        if (changingWorld() || state.game === 'setup' || closing) return {ok: false, code: 'busy', error: 'The game server is busy'}
        pendingEnv = {...pendingEnv, SR_SAVE_EDIT: JSON.stringify({kind, ...asked})}
        const prepared = waitPrepared(restoreWaitMs)
        relaunch()
        const r = await prepared
        if (r.ok) return {ok: true}
        delete pendingEnv.SR_SAVE_EDIT
        log('warn', 'The ' + label + ' was not changed (' + r.error + '). The world starts again unchanged.')
        if (!game && state.game !== 'stopping') startGame()
        return {ok: false, error: r.error}
      }
      case 'world-settings':
      case 'load-world-settings': {
        const {name} = request
        if (typeof name !== 'string' || !WORLD.test(name)) return {ok:false, error:'Invalid world name'}
        if (state.mode || ['preparing','loading','waiting','stopping'].includes(state.game)
            || name === (lastEnv.SESSION_NAME || configuredWorld().SESSION_NAME)) return {ok:false, code:'busy', error:'This world is in use or the game is busy'}
        let saved
        try { saved = worldEditSnapshot(worldData(),name) }
        catch { return {ok:false, code:'save_unavailable', error:'No usable save pair for this world'} }
        if (cmd === 'world-settings') return {ok:true, ...saved}
        if (request.revision !== saved.revision) return {ok:false, code:'world_save_changed', error:'The save changed since the settings were prepared'}
        let plan
        try { plan = merge(saved.settings,request.settings) }
        catch { return {ok:false, code:'invalid_settings', error:'Invalid world settings'} }
        if (!plan.changed.length || !control || closing) return {ok:false, error:'No game settings change to apply'}
        return loadCustomWorld(name,toOverrides(plan.settings),saved)
      }
      case 'new-world': {
        if (!WORLD.test(request.name || '')) return {ok: false, error: 'Invalid world name'}
        if (worldsDir().includes(request.name)) return {ok: false, error: 'This world already exists'}
        if (request.settings !== undefined) {
          const overrides = customPlan(request)
          if (!overrides || closing || state.game === 'stopping' || request.name === lastEnv.SESSION_NAME) {
            return {ok:false, error:'Invalid custom world request or game server busy'}
          }
          return loadCustomWorld(request.name, overrides)
        }
        pendingEnv = {...pendingEnv, SESSION_NAME: request.name, WORLD_MISSING: 'Create it'}
        relaunch()
        return {ok: true}
      }
      // End of the first setup in the web interface: the passwords (and an imported save) for the start that creates the world.
      // The interface has already written the world name and the join password choice in Web/settings.json.
      case 'setup': {
        if (state.game !== 'setup' && !(state.game === 'error' && state.problem && /password/.test(state.problem.code))) return {ok: false, error: 'The first setup is already done'}
        const value = v => typeof v === 'string' && v.length > 0 && v.length <= 501
        if (!value(request.admin) || (request.player !== undefined && !value(request.player))) return {ok: false, error: 'Invalid setup request'}
        if (request.import !== undefined && !/^Web\/import-[A-Za-z0-9]{6,32}$/.test(request.import)) return {ok: false, error: 'Invalid setup request'}
        const setupEnv = {ADMIN_PASSWORD:request.admin, SR_SETUP_FINISH:'1'}
        if (request.player !== undefined) setupEnv.PLAYER_PASSWORD = request.player
        if (request.settings !== undefined) {
          const overrides = customPlan(request)
          if (!overrides || request.import || worldsDir().includes(request.name)) return {ok:false, error:'Invalid custom first world request'}
          return loadCustomWorld(request.name, overrides, {setupEnv})
        }
        pendingEnv = {...pendingEnv, ...setupEnv}
        if (request.import) pendingEnv.SR_IMPORT = request.import
        const prepared = waitPrepared(restoreWaitMs)
        relaunch()
        return await prepared
      }
      // A save sent from the interface becomes a new world, never written over another one.
      case 'import-world': {
        if (!WORLD.test(request.name || '') || !/^Web\/import-[A-Za-z0-9]{6,32}$/.test(request.import || '')) return {ok: false, error: 'Invalid import request'}
        if ((game && request.name === lastEnv.SESSION_NAME) || worldsDir().includes(request.name)) return {ok: false, error: 'This world already exists'}
        try {
          // Validate and copy in another process without pausing the running game or its supervisor.
          const {stdout} = await importProcess(process.execPath,[path.join(__dirname,'prepare.cjs'),'import',request.import,request.name,installation()],
            {cwd:dataDir(),env:{TZ:env.TZ},windowsHide:true})
          const result = JSON.parse(stdout)
          if (result.ok) log('info','Save imported as the world '+request.name+'.')
          return result
        } catch { return {ok:false,error:'The save could not be imported'} }
      }
      case 'delete-world': {
        const {name, confirm} = request
        if (typeof name !== 'string' || !WORLD.test(name) || confirm !== name) return {ok:false,error:'World removal was not confirmed'}
        const selectedWorld = loadSettings?.()?.env?.SESSION_NAME
        if (changingWorld() || [lastEnv.SESSION_NAME, configuredWorld().SESSION_NAME, selectedWorld].includes(name)) {
          return {ok:false,code:'world_in_use',error:'Switch to a different world first'}
        }
        const root = worldData(), world = 'StarRupture/Saved/SaveGames/'+name
        try {
          if (!worldsDir().includes(name) || !stat(world,root)?.isDirectory()) return {ok:false,code:'not_found',error:'Unknown world'}
          const sources = ['Backups/Worlds/'+name,'SR-Backups/versions/'+name,world].filter(source=>stat(source,root)?.isDirectory())
          const target = setAside(root,name,sources)
          log('info','World "'+name+'" and its saves moved to '+target+'.')
          return {ok:true}
        } catch { return {ok:false,error:'The world could not be removed'} }
      }
      case 'delete-archive': {
        const {world, archive, revision} = request
        if (typeof world !== 'string' || !WORLD.test(world) || typeof archive !== 'string' || !ARCHIVE.test(archive)
            || typeof revision !== 'string' || !revision) return {ok:false,error:'Archive removal was not confirmed'}
        if (changingWorld()) return {ok:false,code:'busy',error:'The game server is busy'}
        const root = worldData(), saveName = request.saveName || 'AutoSave0.sav'
        try {
          const dir = archiveDir(world,saveName), source = dir+'/'+archive
          const info = archiveInfo(root,dir,archive,saveName)
          if (!info || info.revision !== revision) return {ok:false,code:'archive_changed',error:'The archive changed or was removed'}
          if (stat(source+'/'+restoreMark,root)) return {ok:false,code:'busy',error:'This archive is being restored'}
          const target = setAside(root,world,[source])
          log('info','Archive "'+archive+'" of "'+world+'" moved to '+target+'.')
          return {ok:true}
        } catch (error) {
          if (error.code === 'ENOENT') return {ok:false,code:'archive_changed',error:'The archive was removed'}
          return {ok:false,error:'The archive could not be removed'}
        }
      }
      // Kept out of the rotation, or back into it, in one click from the web interface. The rotation
      // never removes an archive holding this file (or any file it does not know).
      case 'keep-archive': {
        const {world, archive, keep} = request
        if (typeof world !== 'string' || !WORLD.test(world) || typeof archive !== 'string' || !ARCHIVE.test(archive) || typeof keep !== 'boolean')
          return {ok:false,error:'Invalid archive request'}
        const root = worldData(), saveName = request.saveName || 'AutoSave0.sav'
        try {
          const dir = archiveDir(world,saveName), info = archiveInfo(root,dir,archive,saveName)
          if (!info || !info.verified) return {ok:false,code:'archive_changed',error:'The archive changed or was removed'}
          const mark = path.join(root,dir,archive,'kept-before-restore.txt')
          if (keep && !info.kept) fs.writeFileSync(mark,'Kept out of the rotation from the Web interface on '+new Date(now()).toISOString()+'.\n',{mode:0o600})
          if (!keep && info.kept) fs.rmSync(mark,{force:true})
          if (keep !== info.kept) log('info','Archive "'+archive+'" of "'+world+'" '+(keep ? 'kept out of the rotation' : 'back in the rotation')+', from the Web interface.')
          return {ok:true,kept:keep}
        } catch (error) {
          if (error.code === 'ENOENT') return {ok:false,code:'archive_changed',error:'The archive was removed'}
          return {ok:false,error:'The archive could not be changed'}
        }
      }
      default: return {ok: false, error: 'Unknown or not yet available command'}
    }
  }
  function listen() {
    try { fs.unlinkSync(SOCKET) } catch {}
    const server = net.createServer(socket => {
      let buffer = ''
      socket.setEncoding('utf8')
      socket.on('error', () => {})
      socket.on('data', async chunk => {
        buffer += chunk
        if (buffer.length > 65536) return socket.destroy()
        let cut
        while ((cut = buffer.indexOf('\n')) >= 0) {
          const text = buffer.slice(0, cut); buffer = buffer.slice(cut + 1)
          let answer
          try { answer = await handle(JSON.parse(text)) } catch { answer = {ok: false, error: 'Unreadable request'} }
          if (!socket.destroyed) socket.write(JSON.stringify(answer) + '\n')
        }
      })
    })
    server.listen(SOCKET, () => { try { fs.chmodSync(SOCKET, 0o600) } catch {} })
    return server
  }
  async function shutdown() {
    if (closing) return state.code
    closing = true
    clearTimeout(restartTimer); clearTimeout(webTimer); clearTimeout(modeTimer); clearInterval(watchTimer); clearInterval(planTimer)
    const code = game ? await stopGame() : (state.code || 0)
    if (web) web.kill('SIGTERM')
    return code
  }
  return {state, lines, handle, startGame, stopGame, restartGame, startWeb, listen, shutdown, keep}
}

module.exports = {createSupervisor, readState, problemOf, adminProblem}

// One request to the supervisor that already runs in this container: its answer, or null when none answers.
function ask(request, socketPath = SOCKET, timeout = 4000) {
  return new Promise(done => {
    const c = net.connect(socketPath)
    const timer = setTimeout(() => { c.destroy(); done(null) }, timeout)
    let buf = ''
    c.setEncoding('utf8')
    c.on('data', d => { buf += d; if (buf.includes('\n')) { clearTimeout(timer); c.end(); try { done(JSON.parse(buf)) } catch { done(null) } } })
    c.on('error', () => { clearTimeout(timer); done(null) })
    c.write(JSON.stringify(request) + '\n')
  })
}
// Docker health: the supervisor answers, and the game is not left crashed. A game
// stopped on purpose keeps the container healthy, as the interface still runs.
const health = (socketPath = SOCKET, timeout = 4000) => ask({cmd: 'status'}, socketPath, timeout).then(s => !!s && s.ok === true && s.game !== 'crashed')
module.exports.health = health
module.exports.ask = ask

// What this file does when it is run. "health" and "status" only ask the supervisor that already runs. Without a word, this file IS that
// supervisor: it starts the interface and the game. Any other word is refused, and so is a second supervisor: on 23 December 2026 a
// mistyped word started one beside the first, with a second game on the same world, and took the place where the first one is reached.
const word = process.argv[2]
if (require.main === module && word === 'health') {
  health().then(ok => process.exit(ok ? 0 : 1))
} else if (require.main === module && word === 'status') {
  ask({cmd: 'status'}).then(s => {
    if (!s || s.ok !== true) { process.stderr.write('The supervisor does not answer.\n'); process.exit(1) }
    // The state of the game, for a person or a script: never the address of the server.
    const {game, world, players, since, build, mode} = s
    process.stdout.write(JSON.stringify({game, world, players, since, build, mode}) + '\n')
    process.exit(0)
  })
} else if (require.main === module && word !== undefined) {
  process.stderr.write('Unknown command "' + String(word).slice(0, 40) + '". Use "health" or "status". Nothing was started.\n')
  process.exit(2)
} else if (require.main === module) ask({cmd: 'status'}, SOCKET, 2000).then(running => {
  if (running) {
    process.stderr.write('A supervisor already runs in this container. This second one stops here: nothing was started, nothing was changed.\n')
    process.exit(3)
  }
  const {say, banner} = require('./log.cjs')
  const control = require('./control.cjs')
  let loadSettings = null
  try {
    const settings = require('../web/server/settings.cjs')
    // Read at every start of the game: the Web interface writes this file, the supervisor only reads it.
    loadSettings = () => {
      const loaded = settings.load(process.env.SR_SERVER_FILES || '.', process.env)
      return {env: settings.toEnv(loaded.settings), warnings: loaded.warnings, module: loaded.settings.module, restarts: loaded.settings.restarts}
    }
  } catch {}
  process.stderr.write(banner() + '\n')
  const refused = adminProblem(process.env)
  if (refused) {
    for (const line of refused) say('Setup', 'error', line)
    say('Setup', 'error', 'The container stops here. Nothing was written to the data folder.')
    process.exit(2)
  }
  const sup = createSupervisor({say, loadSettings, control, write: chunk => process.stdout.write(chunk)})
  const server = sup.listen()
  sup.startWeb()
  if (String(process.env.GAME_AUTOSTART || 'On').toLowerCase() !== 'off') sup.startGame()
  else say('Server', 'info', 'The game server waits for a start from the Web interface.')
  let stopping = false
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, async () => {
    if (stopping) return
    stopping = true
    const code = await sup.shutdown()
    server.close()
    say('Stop', 'info', 'Container stopped.')
    process.exit(code === 0 || code === null ? 0 : 1)
  })
})
