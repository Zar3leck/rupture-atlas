'use strict'
// Everything the container prints goes through this file, so every line has
// the same shape:  2026-12-13 01:48:34 | Steam   | message
// Lines are written to stderr. launch.sh merges it into the container output,
// and standard output stays free for values passed between scripts.
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {spawn} = require('node:child_process')
const https = require('node:https')

const stages = ['Setup','Steam','Verify','Launch','EOS','Archive','Players','Server','Web','Stop','Game']
const tags = {info:'',note:'',hold:'',good:'',warn:'WARNING · ',error:'ERROR · '}
// Good news in green, warnings in yellow, errors in red, notes worth a glance
// in violet, and a server that is started but not open yet in bold yellow.
// Plain style has no colour.
const colours = {good:'1;32',note:'35',hold:'1;33',warn:'33',error:'1;31'}
const colour = (level,line,env) => colours[level] && !plain(env) ? '\x1b['+colours[level]+'m'+line+'\x1b[0m' : line
const version = () => {
  try { return fs.readFileSync(path.join(__dirname,'..','VERSION'),'utf8').trim() } catch { return 'unknown' }
}
const plain = env => String(env.LOG_STYLE || '').toLowerCase() === 'plain'
// Plain style keeps to ASCII for log viewers that mangle other characters.
function style(text, env) {
  if (!plain(env)) return text
  return text.replace(/[█━]/g,'#').replace(/[░┄]/g,'.').replace(/[·─]/g,'-').replace(/═/g,'=').replace(/…/g,'...').replace(/[^\x0a\x20-\x7e]/g,'?')
}
// Colour codes and control characters never reach the log.
function clean(text) {
  return String(text).replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g,'').replace(/\x1b[@-_]/g,'').replace(/[\x00-\x09\x0b-\x1f\x7f]/g,'')
}
function clock(d) {
  const p = n => String(n).padStart(2,'0')
  return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes())+':'+p(d.getSeconds())
}
function format(stage, level, message, now = new Date(), env = process.env) {
  if (!stages.includes(stage)) stage = 'Setup'
  if (!(level in tags)) level = 'info'
  let text = clean(message)
  // Last line of defence. No script passes a password here on purpose.
  for (const name of ['PLAYER_PASSWORD','ADMIN_PASSWORD']) {
    if (env[name] && env[name].length >= 6) text = text.split(env[name]).join('***')
  }
  return text.split('\n').filter(line => line.trim())
    .map(line => colour(level, style(clock(now)+' | '+stage.padEnd(7)+' | '+tags[level]+line.trimEnd(), env), env)).join('\n')
}
// Several processes write to the log. A countdown line may be rewritten in
// place only while it is still the last line: every other line removes the
// mark that says so, and the countdown then continues on a new line.
const mark = () => process.env.SR_LOG_MARK || path.join(os.tmpdir(),'sr-log-inplace')
const owns = () => { try { return fs.readFileSync(mark(),'utf8') === String(process.pid) } catch { return false } }
// erase replaces that last line without leaving the new text rewritable.
function put(out, rewritable = false, erase = rewritable) {
  process.stderr.write((erase && owns() ? '\x1b[1A\x1b[2K' : '')+out+'\n')
  try { rewritable ? fs.writeFileSync(mark(),String(process.pid)) : fs.rmSync(mark(),{force:true}) } catch {}
}
function say(stage, level, message) {
  const out = format(stage, level, message)
  if (out) put(out)
}

// Adds what to do next to the short reasons raised by the other scripts.
const advice = [
  [/^SAVE_ON_STOP must/, 'Choose On or Off for the save before stopping setting.'],
  [/^SAVE_ON_EMPTY must/, 'Choose On or Off for the save when the last player leaves setting.'],
  [/^JOIN_PASSWORD must/, 'Choose Required or None for the join password setting.'],
  [/^Empty volume/, 'Fill in the administrator password, and the player password unless the join password is set to None, then start the container again. If a server already exists, check the path of the data folder instead.'],
  [/^Missing save or metadata/, 'In the Web interface, open Administration: select Use next to an existing world, create a new world, or restore an archive.'],
  [/^Missing or invalid (Player)?Password\.json/, 'Enter that password again in the container settings to recreate the file.'],
  [/^Incomplete installation/, 'The data folder holds something that is not a complete server. Nothing was changed.'],
  [/public key/, 'The game was probably updated since this image was built. Look for a newer image before changing anything.'],
  [/^Not enough free space/, 'A second copy of the game is needed for this operation, about 23 GiB.'],
  [/^Steam check failed/, 'Check the Internet connection of the server.'],
  [/^Invalid STEAM_MODE/, 'Choose No update, Check version, Update game or Verify files.'],
  [/^(Invalid|Conflicting|Pinned|WORLD_MISSING|First install|Run recovery|SAVE_GAME_INTERVAL|SR_ENSURE_PERCENT|GAME_LOG|LOG_STYLE|PUBLIC_ADDRESS)/, 'Correct this setting in the container configuration, then start again.'],
]
function explain(message) {
  const hint = advice.find(([pattern]) => pattern.test(message))
  return hint ? message.replace(/[. ]*$/,'. ')+hint[1] : message
}

const font = {
  Z:['#####','   # ','  #  ',' #   ','#####'], A:[' ### ','#   #','#####','#   #','#   #'],
  R:['#### ','#   #','#### ','#  # ','#   #'], 3:['#### ','    #',' ### ','    #','#### '],
  L:['#    ','#    ','#    ','#    ','#####'], E:['#####','#    ','#### ','#    ','#####'],
  C:[' ####','#    ','#    ','#    ',' ####'], K:['#   #','#  # ','###  ','#  # ','#   #'],
}
function banner(env = process.env) {
  const art = [0,1,2,3,4].map(row => '  '+[...'ZAR3LECK'].map(c => font[c][row]).join('  ').replace(/#/g,'█').trimEnd())
  let zone = 'UTC'
  try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || zone } catch {}
  // Without a TZ setting the container clock is UTC.
  if (/^Etc\//.test(zone)) zone = 'UTC'
  if (zone === 'UTC' && !env.TZ) zone = 'UTC (set the Time zone setting, TZ, for local time)'
  return style(['',...art,'',
    '  Rupture Atlas · StarRupture dedicated server · by Zar3leck',
    '  Version '+version()+' · times below are in '+zone,
    '  '+'─'.repeat(54),''].join('\n'), env)
}

// What the game update setting does at startup. The short former names stay valid.
const steamNames = {
  manual:['No update','Steam is not contacted at startup'],
  check:['Check version','compares with the latest version on Steam, changes nothing'],
  update:['Update game','installs a newer version of the game if there is one'],
  validate:['Verify files','checks the game files with Steam, changes nothing'],
}
function steamKey(env) {
  const wanted = String(env.STEAM_MODE || (env.UPDATE_ON_START === 'true' ? 'update' : 'manual')).trim().toLowerCase()
  return Object.keys(steamNames).find(key => key === wanted || steamNames[key][0].toLowerCase() === wanted)
}
const worlds = {load:'loading the existing save',create:'creating a new world',new:'creating a new world next to the existing ones',retry:'creating the world again, it was never saved',custom:'creating a world with custom settings'}
// Measured on build 27247824: an empty server writes no save at all, the
// interval only runs while players are online.
function interval(value) {
  const seconds = Number(value)
  if (seconds === -1) return 'off (requested, the game may still save every 15 min while players are online)'
  if (!(seconds > 0)) return 'unknown'
  return 'every '+Math.round(seconds/60)+' min while players are online (requested)'
}
// Non-sensitive settings of this start, read from the selected game directory.
function summary(mode, env = process.env, dir = '.') {
  const rows = []
  const read = file => { try { return fs.readFileSync(path.join(dir,file),'utf8') } catch { return '' } }
  const build = /"buildid"\s*"(\d+)"/i.exec(read('steamapps/appmanifest_3809400.acf'))
  let settings = {}
  try { settings = JSON.parse(read('DSSettings.txt')) || {} } catch {}
  rows.push(['Game build', build ? build[1] : 'unknown'])
  rows.push(['World', (settings.SessionName || 'unknown')+' · '+(worlds[mode] || mode)])
  // Other worlds kept in this data folder can be opened from the Web interface.
  let others = []
  try {
    const folder = path.join(dir,'StarRupture/Saved/SaveGames')
    others = fs.readdirSync(folder,{withFileTypes:true}).filter(d => d.isDirectory() && d.name !== settings.SessionName
      && fs.readdirSync(path.join(folder,d.name)).some(f => f.endsWith('.sav'))).map(d => d.name).sort()
  } catch {}
  if (others.length) rows.push(['Other worlds', others.join(', ')+' (in the Web interface, open Administration and select Use next to the world)'])
  if (String(env.JOIN_PASSWORD || '').trim().toLowerCase() === 'none') rows.push(['Join password', 'none · players leave the password empty, anyone who knows the address can join'])
  if (env.GAME_PORT && env.GAME_PORT !== '7777') rows.push(['Game port', env.GAME_PORT+' UDP'])
  rows.push(['Game autosave', interval(settings.SaveGameInterval)])
  const off = name => String(env[name] || '').toLowerCase() === 'off'
  rows.push(['Save on stop', off('SAVE_ON_STOP') ? 'off (the game closes without saving)' : 'on (save before closing if needed)'])
  rows.push(['Save if empty', off('SAVE_ON_EMPTY') ? 'off' : 'on (the game is asked to save when the last player leaves)'])
  const days = +(env.BACKUP_DAYS || '7')
  rows.push(['Save archives', 'up to '+(env.BACKUP_COUNT || '5')+' recent copies, about 15 min apart'+(days ? ', plus one per day for '+days+(days === 1 ? ' day' : ' days') : '')])
  const steam = steamNames[steamKey(env)]
  if (steam) rows.push(['Game update', steam[0]+' ('+steam[1]+')'])
  let limit = ''
  try { limit = fs.readFileSync('/sys/fs/cgroup/memory.max','utf8').trim() } catch {}
  if (limit) rows.push(['Memory limit', /^\d+$/.test(limit) ? (Number(limit)/1024**3).toFixed(1)+' GiB' : 'none'])
  if (env.SR_ENSURE_PERCENT === '100') rows.push(['Diagnostics', 'full Unreal ensure reports'])
  return rows.map(([name,value]) => name.padEnd(15)+value)
}

function splitter(onLine) {
  let rest = ''
  return {
    push(chunk) { const parts = (rest+chunk).split(/\r\n|\r|\n/); rest = parts.pop(); parts.forEach(onLine) },
    end() { if (rest) onLine(rest); rest = '' },
  }
}
const size = bytes => (Number(bytes)/1024**3).toFixed(1)+' GiB'
// Thin glyphs, so that the bars of two consecutive lines do not merge. Rounded
// down, so that a bar is full only once its phase is complete.
const bar = percent => { const n = Math.max(0,Math.min(20,Math.floor(percent/5))); return '━'.repeat(n)+'┄'.repeat(20-n) }
// A countdown bar shows the time left: full at the start, it empties as the
// opening nears, and is empty only once the time is up.
const drain = percentLeft => { const n = Math.max(0,Math.min(20,Math.ceil(percentLeft/5))); return '━'.repeat(n)+'┄'.repeat(20-n) }

// The last phase, committing, jumps from 0 to 100 % and is not shown.
const phases = {downloading:'Downloading','verifying install':'Verifying','verifying update':'Verifying',validating:'Verifying',
  preallocating:'Reserving'}
const starts = {
  install:'Downloading the game server from Steam, about 21 GiB. An interrupted download resumes at the next start.',
  check:'Asking Steam for the latest public version of the game.',
  validate:'Verifying every file of the copy with Steam. This can take several minutes.',
}
// Known SteamCMD chatter that carries no information for the operator.
const chatter = /setlocale|^Redirecting stderr|^Logging directory|^Steam Console Client|type 'quit' to exit|^Loading Steam API|^Unloading Steam API|^Connecting anonymously|^Waiting for (client config|user info)|^UpdateUI|^\[[ \d-]{3,4}%?\]|^OK$|^Looks like steam didn't shutdown cleanly|^ILocalize|^CAppInfoCacheReadFromDiskThread|^KVUtil|^Update complete, launching|^Proceeding|^minidumps folder/i
// Turns the raw SteamCMD output into a few readable lines. In place, each
// phase keeps a single line that is rewritten at every new percent (the log
// viewer must understand terminal codes). Otherwise one line per ten percent.
function steamFilter(write, action = 'install', inPlace = false) {
  let phase = '', step = -1, updating = false, explained = false, shown = null, again = false
  const hidden = []
  // Only a progress line that is still the last line written may be rewritten.
  const emit = (level,text) => { shown = null; write(level,text,false) }
  const progress = (label,percent,done,total,replace) => write('info', label.padEnd(13)+bar(percent)+' '+String(Math.floor(percent)).padStart(3)+' %'+(total > 0 ? '  '+size(done)+' of '+size(total) : ''), replace)
  const finish = () => { if (inPlace && shown) progress(shown.label,100,shown.total,shown.total,true); shown = null }
  function line(raw) {
    const text = clean(raw).trim()
    if (!text) return
    const m = /Update state \(0x[0-9a-f]+\) ([a-z ]+), progress: (\d+(?:\.\d+)?) \((\d+) \/ (\d+)\)/i.exec(text)
    if (m) {
      const name = m[1].trim().toLowerCase(), percent = Math.min(100,parseFloat(m[2])), current = Math.floor(percent/(inPlace ? 1 : 10))
      if (name !== phase) { finish(); phase = name; step = -1 }
      if (current <= step || !phases[name]) return
      step = current
      progress(phases[name],percent,Number(m[3]),Number(m[4]),inPlace && !!shown)
      shown = {label:phases[name],total:Number(m[4])}
      return
    }
    if (/^Success! App '3809400'/i.test(text)) finish()
    if (/^Success! App '3809400' fully installed/i.test(text)) return emit('info', action === 'validate' ? 'Verification finished. All files are complete.' : 'Download finished. All game files are complete.')
    if (/^Success! App '3809400' already up to date/i.test(text)) return emit('info','The game files are already up to date.')
    if (/Downloading update \(/i.test(text)) {
      if (!updating) emit('info','Updating the Steam download tool. This happens once and takes about a minute.')
      updating = true
      return
    }
    // Silent on purpose: runSteam tries again by itself, and end() reports it if every attempt fails.
    if (/Missing configuration/i.test(text)) { again = true; return }
    if (/^error!|^failed|: error|fatal/i.test(text)) {
      explained = true
      emit('error','Steam reported: '+text.slice(0,200))
      if (/disk write|0x202|not enough|no space/i.test(text)) emit('error','The data folder is full or not writable. Free about 25 GiB or correct the permissions, then start again.')
      else if (/no subscription|invalid platform/i.test(text)) emit('error','Steam refused the download. Try again later.')
      else emit('error','Steam could not complete the operation. Check the Internet connection, then start the container again. Files already downloaded are kept.')
      return
    }
    if (!chatter.test(text)) { hidden.push(text.slice(0,200)); if (hidden.length > 8) hidden.shift() }
  }
  function end(code) {
    if (code === 0 || action === 'check') return
    if (again) return emit('error','Steam was still not ready. Start the container again in a minute. Files already downloaded are kept.')
    emit('error','SteamCMD stopped before finishing (code '+code+').')
    if (explained) return
    for (const text of hidden) emit('error','  > '+text)
    emit('error','Check the Internet connection and the free disk space, then start the container again. Files already downloaded are kept.')
  }
  return {line,end,retry:() => again}
}
// Runs SteamCMD behind the filter and returns its exit code unchanged. For a
// version check, standard output goes untouched to the caller that parses it.
function runSteam(action, command, args, attempt = 1) {
  const emit = (level,text,replace) => {
    const out = format('Steam',level,text)
    if (out) process.stderr.write((replace ? '\x1b[1A\x1b[2K' : '')+out+'\n')
  }
  const filter = steamFilter(emit, action, !plain(process.env))
  if (starts[action] && attempt === 1) emit('info', starts[action])
  const child = spawn(command, args, {stdio:['ignore', action === 'check' ? 'inherit' : 'pipe', 'pipe']})
  const parts = []
  for (const stream of [child.stdout, child.stderr]) {
    if (!stream) continue
    const part = splitter(filter.line)
    parts.push(part)
    stream.setEncoding('utf8')
    stream.on('data', chunk => part.push(chunk))
  }
  const forward = ['SIGTERM','SIGINT'].map(signal => [signal, () => child.kill(signal)])
  forward.forEach(([signal,handler]) => process.on(signal,handler))
  child.on('error', () => { emit('error','SteamCMD could not be started.'); process.exitCode = 1 })
  child.on('close', (code, signal) => {
    forward.forEach(([name,handler]) => process.off(name,handler))
    parts.forEach(part => part.end())
    const result = signal ? 143 : code ?? 1
    // Right after its own update SteamCMD can answer "Missing configuration". A second run succeeds, silently.
    if (!signal && result !== 0 && filter.retry() && attempt < 3 && action !== 'check') {
      return setTimeout(() => runSteam(action, command, args, attempt+1), 5000)
    }
    if (!signal) filter.end(result)
    process.exitCode = result
  })
}

// The address players type in the game. The game does not log it, so it is
// asked from a public service over HTTPS. Nothing else is sent.
const lookups = ['https://api.ipify.org','https://checkip.amazonaws.com','https://ipv4.icanhazip.com']
function fetchText(url) {
  return new Promise((resolve,reject) => {
    const request = https.get(url,{family:4,timeout:4000,headers:{'user-agent':'curl/8'}},response => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data',chunk => { if (body.length < 200) body += chunk })
      response.on('end',() => response.statusCode === 200 ? resolve(body) : reject(Error('status')))
    })
    request.on('timeout',() => request.destroy(Error('timeout')))
    request.on('error',reject)
  })
}
async function publicAddress(get = fetchText) {
  for (const url of lookups) {
    try {
      const text = String(await get(url)).trim()
      if (/^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(text)) return text
    } catch {}
  }
  return null
}
const showAddress = env => String(env.PUBLIC_ADDRESS || '').toLowerCase() !== 'hide'
// A block that cannot be missed, shown once the server can be joined.
function onlineBlock({address,world,password = true,now = new Date()},env = process.env) {
  const rule = '  '+'═'.repeat(58)
  const port = env.GAME_PORT || '7777'
  const where = address ? address+':'+port : 'public IP address of this server, port '+port+(showAddress(env) ? ' (lookup failed)' : '')
  const rows = ['',rule,'    SERVER ONLINE · players can join now','',
    '    Address     '+where,
    '    Password    '+(password ? 'required (the player password)' : 'none · leave it empty in the game, anyone who knows the address can join'),
    '    World       '+(world || 'unknown'),
    '    Online at   '+clock(now),
    rule,'']
  return rows.map(row => row ? colour('good',style(row,env),env) : row).join('\n')
}
// Settings mode of the Web interface (SR_START_MAP): the game waits on its start map, no world is loaded.
// It still publishes an online session there, but the game does not list it: nobody can join.
function settingsBlock({world},env = process.env) {
  const rule = '  '+'═'.repeat(58)
  const rows = ['',rule,'    SETTINGS MODE · no world is loaded, players cannot join','',
    '    World       '+(world || 'unknown'),
    '    Next        Change the game settings in the Web interface,',
    '                then apply or cancel: the world loads again.',
    '    If idle     The world loads again by itself, unchanged, after 15 min.',
    rule,'']
  return rows.map(row => row ? colour('note',style(row,env),env) : row).join('\n')
}
// The same block before the server is open: after a crash or a forced stop,
// Epic still lists the former session for a few minutes.
function holdBlock({world,until},env = process.env) {
  const rule = '  '+'═'.repeat(58)
  const rows = ['',rule,'    SERVER STARTED · not open to players yet','',
    '    Open at     '+clock(until),
    '    World       '+(world || 'unknown'),
    '    Why         Epic still lists the former session of this server.',
    '                Joining earlier can fail with a "several servers" error.',
    rule,'']
  return rows.map(row => row ? colour('hold',style(row,env),env) : row).join('\n')
}
const waitText = seconds => { const m = Math.floor(seconds/60), s = seconds%60; return (m ? m+' min '+String(s).padStart(2,'0') : String(s))+' s' }
// launch.sh creates this file as soon as a stop is requested. From then on the
// server is closing: no countdown line and no online block may follow.
const stopMark = () => process.env.SR_STOP_MARK || path.join(os.tmpdir(),'sr-stopping')
const stopping = () => fs.existsSync(stopMark())
// Counts down to the opening. In place every second where the log viewer
// allows it, otherwise a line every ten seconds, thirty in plain style.
function countdown(openAt, env = process.env, {now = Date.now, tick = 1000, closing = stopping} = {}) {
  const total = Math.max(1,openAt-now()), inPlace = !plain(env)
  let shown = null
  return new Promise(done => {
    const step = () => {
      // One reading of the clock, so that the time of the line and the time left always agree.
      const at = now(), left = Math.ceil((openAt-at)/1000)
      if (left <= 0 || closing()) { clearInterval(timer); return done() }
      if (left === shown) return
      if (shown === null || (inPlace && owns()) || left % (inPlace ? 10 : 30) === 0) {
        put(format('EOS','hold','Players can join in '+waitText(left).padEnd(12)+drain(left*100000/total),new Date(at),env),inPlace)
      }
      shown = left
    }
    // The timer does not keep the process alive once the game has closed.
    const timer = setInterval(step,tick)
    if (timer.unref) timer.unref()
    step()
  })
}
async function announce(env = process.env, get, options = {}) {
  let world
  try { world = JSON.parse(fs.readFileSync('DSSettings.txt','utf8')).SessionName } catch {}
  // The password file decides, whether or not a password field was filled in for this start.
  let password = false
  try { password = fs.statSync('PlayerPassword.json').size > 0 } catch {}
  const address = showAddress(env) ? await publicAddress(get) : null
  const now = options.now || Date.now
  const closing = options.closing || stopping
  const openAt = Number(env.SR_OPEN_AT || 0)*1000
  // After publishing its session the game still finishes starting, then updates
  // that session twice. Either block, yellow or green, waits for that, so that
  // it comes last and only once players can really join, with the countdown
  // right under the yellow one.
  if (options.ready) await options.ready()
  // A stop requested meanwhile: the server never opens, the Stop lines say why.
  if (closing()) return
  if (env.SR_START_MAP === '1') { put(settingsBlock({world},env)); return }
  if (env.SR_CUSTOM_READY) {
    // The start map can publish an EOS session before StartCustomSession has run.
    // Wait for the supervisor to verify the new world's first save before announcing it.
    while (!closing() && !fs.existsSync(env.SR_CUSTOM_READY)) {
      await new Promise(done => setTimeout(done, 250).unref())
    }
    if (closing()) return
  }
  let counted = false
  if (openAt > now()) {
    put(holdBlock({world,until:new Date(openAt)},env))
    await countdown(openAt,env,{...options,closing})
    if (closing()) return
    counted = true
  }
  const block = onlineBlock({address,world,password,now:new Date(now())},env)
  // The countdown has done its job. While its line is still the last one, the
  // green block takes its place, one blank line under the yellow block.
  if (counted && owns()) put(block.replace(/^\n/,''),false,true)
  else put(block)
}

const gameMode = env => String(env.GAME_LOG || '').toLowerCase() === 'events' ? 'events' : 'full'
// The Unreal server prints its own unformatted lines. Full, the default, shows
// every one of them live and adds a few reworded key events. Events keeps
// only those key events.
function gameFilter(emit, mode = 'full', now = Date.now, online = () => emit('EOS','good',process.env.SR_START_MAP === '1' ? 'Session published on the start map (settings mode). Players cannot join until the world loads.' : 'Session published. The server is online and players can join.'), settled = () => {}) {
  let published = false, updates = 0
  const last = {}
  const limited = (key, ms) => { const t = now(); if (last[key] !== undefined && t-last[key] < ms) return true; last[key] = t; return false }
  return raw => {
    const text = clean(raw).trimEnd()
    if (!text.trim()) return
    // Xvfb reports the loss of its only client at every shutdown.
    if (/X connection to :\d+ broken/.test(text)) return
    // Start-up notices of the control service of the game, of no use to the reader.
    if (/^\[\d{4}\/\d\d\/\d\d [\d:]+\] NOTICE: /.test(text)) return
    if (mode === 'full') emit('Game','info',text)
    if (/^wine: created the configuration directory/.test(text)) return emit('Launch','info','Windows compatibility layer prepared (first start of this container).')
    const session = /On(Create|Start|Update)SessionComplete GameSession bWasSuccessful: (\w+)/.exec(text)
    if (session) {
      const ok = session[2] === '1' || session[2] === 'true'
      if (ok && session[1] === 'Start' && !published) { published = true; online() }
      else if (!ok && session[1] !== 'Update') emit('EOS','error','The online session could not be published, so players cannot find the server. Check the Internet connection, then restart the container.')
      else if (!ok && !limited('update',600000)) emit('EOS','warn','The online session could not be refreshed. If players cannot join, restart the container.')
      // The second update after the publication ends the start of the game.
      if (session[1] === 'Update' && published && ++updates === 2) settled()
      return
    }
    if (/Connection TIMED OUT/i.test(text)) {
      if (!limited('timeout',60000)) emit('Game','warn','A player connection timed out (network interruption between that player and the server).')
      return
    }
    if (/Fatal error|Unhandled Exception|Assertion failed|LowLevelFatalError|Ran out of memory|^wine: (Unhandled|Call from)/i.test(text) && !limited('fatal',10000)) {
      emit('Game','error','The game reported a fatal error. Details are in StarRupture/Saved/Logs and StarRupture/Saved/Crashes in the data folder.')
    }
  }
}

if (require.main === module) {
  const [command,...rest] = process.argv.slice(2)
  if (command === 'say') say(rest[0],rest[1],rest.slice(2).join(' '))
  else if (command === 'banner') process.stderr.write(banner()+'\n')
  else if (command === 'summary') summary(rest[0]).forEach(row => say('Launch','info',row))
  else if (command === 'steam' && rest[1] === '--' && rest[2]) runSteam(rest[0],rest[2],rest.slice(3))
  else if (command === 'game') {
    // Keep reading until the game closes its output, including during a stop.
    for (const signal of ['SIGTERM','SIGINT']) process.on(signal, () => {})
    // The game has finished starting once it has updated its online session twice
    // after publishing it: 7 to 8 s later on build 27247824, with nothing printed
    // after (eleven starts measured on 13 and 14 December 2026). Thirty seconds
    // at most, should a later build behave otherwise.
    let settle
    const settled = new Promise(done => { settle = done })
    const ready = () => Promise.race([settled, new Promise(done => setTimeout(done,30000).unref())])
    const filter = gameFilter(say, gameMode(process.env), Date.now, () => { announce(process.env,undefined,{ready}).catch(() => {}) }, () => settle())
    const part = splitter(filter)
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', chunk => part.push(chunk))
    process.stdin.on('end', () => part.end())
  } else process.exitCode = 2
}
module.exports = {put,holdBlock,settingsBlock,waitText,countdown,announce,publicAddress,onlineBlock,steamKey,format,say,explain,banner,summary,steamFilter,gameFilter,splitter,clean,stages,version}
