'use strict'
// Talks to the remote control service of the game, from inside the container
// only. The game is started with that service bound to 127.0.0.1. Nothing here
// is used unless /proc confirms that no TCP port listens on another address.
const fs = require('node:fs')
const {setTimeout: waitForPoll} = require('node:timers/promises')
const world = '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain'
// The game opens this service on the number of its own port, in TCP (measured with 7790).
const port = (env = process.env) => Number(env.SR_CONTROL_PORT || env.GAME_PORT || 7777)
const sleep = ms => new Promise(done => setTimeout(done,ms))
const loopback = ['0100007F','00000000000000000000000001000000','0000000000000000FFFF00000100007F']

// /proc/net/tcp writes an IPv4 address as little-endian hex. State 0A is LISTEN.
function listeners(read = file => fs.readFileSync(file,'utf8')) {
  const found = []
  for (const file of ['/proc/net/tcp','/proc/net/tcp6']) {
    let text = ''
    try { text = read(file) } catch { continue }
    for (const line of text.split('\n').slice(1)) {
      const cols = line.trim().split(/\s+/)
      if (cols.length < 4 || cols[3] !== '0A') continue
      const cut = cols[1].lastIndexOf(':')
      found.push({port:parseInt(cols[1].slice(cut+1),16), local:loopback.includes(cols[1].slice(0,cut).toUpperCase())})
    }
  }
  return found
}
// The Web interface of this image is the one listener allowed beyond 127.0.0.1,
// on its own port, never the port of the control service.
const webPort = (env = process.env) => {
  const value = Number(env.WEB_PORT || 8780)
  return Number.isInteger(value) && value > 0 && value < 65536 && value !== port(env) ? value : null
}
// exposed: something listens beyond the container itself. local: the service
// answers on 127.0.0.1 only. absent: the service is not started.
function state(read, env = process.env) {
  const all = listeners(read), web = webPort(env)
  if (all.some(l => !l.local && l.port !== web)) return 'exposed'
  return all.some(l => l.port === port(env)) ? 'local' : 'absent'
}
async function put(path, body, env = process.env) {
  const answer = await fetch('http://127.0.0.1:'+port(env)+path,{method:'PUT',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body),signal:AbortSignal.timeout(8000)})
  const text = await answer.text()
  if (!answer.ok) throw Error('The game refused the request ('+answer.status+')')
  try { return text ? JSON.parse(text) : {} } catch { throw Error('The game sent an unreadable answer') }
}
const call = (objectPath, functionName, parameters = {}, env) => put('/remote/object/call',{objectPath,functionName,parameters},env)
// Object names carry a number that changes at every start, so they are resolved each time.
async function saveService(env) {
  const {ReturnValue} = await call('/Script/Engine.Default__SubsystemBlueprintLibrary','GetGameInstanceSubsystem',
    {ContextObject:world,Class:'/Script/Chimera.CrSaveSubsystem'},env)
  if (!ReturnValue || ReturnValue === 'None') throw Error('This game build has no save service at the expected place')
  return ReturnValue
}
function savePair(dir = '.') {
  const settings = JSON.parse(fs.readFileSync(dir+'/DSSettings.txt','utf8'))
  const base = dir+'/StarRupture/Saved/SaveGames/'+settings.SessionName+'/'+settings.SaveGameName
  return [base, base.slice(0,-4)+'.met']
}
function hasSaveFile(file) {
  const info = fs.statSync(file,{throwIfNoEntry:false})
  return info?.isFile() && info.size > 0
}
const hasCompleteSave = dir => savePair(dir).every(hasSaveFile)
const changed = file => { try { return fs.statSync(file).mtimeMs } catch { return 0 } }
const maxObservationAge = 30000
function recordPresence(file, observation) {
  // The stop command must see a complete observation even if the watch process is interrupted.
  fs.writeFileSync(file+'.tmp',JSON.stringify(observation),{mode:0o600})
  fs.renameSync(file+'.tmp',file)
}
function coveredActivity(dir, presence, now) {
  try {
    const {observedAt,lastActivity} = JSON.parse(fs.readFileSync(presence,'utf8'))
    if (!Number.isFinite(observedAt) || observedAt > now || now-observedAt > maxObservationAge
        || !Number.isFinite(lastActivity) || lastActivity < 0 || lastActivity > observedAt) return null
    // Both files must cover the observed activity. An incomplete pair cannot do so.
    const times = savePair(dir).map(file => {
      try {
        const info = fs.statSync(file)
        return info.isFile() && info.size > 0 ? info.mtimeMs : NaN
      } catch (error) {
        if (error.code === 'ENOENT') return 0
        throw error
      }
    })
    if (times.some(time => !Number.isFinite(time) || time > now) || (!!times[0] !== !!times[1])) return null
    const savedAt = Math.min(...times)
    if (lastActivity === 0 || savedAt > lastActivity) return {savedAt}
  } catch {}
  return null
}
// SaveGame answers at once, the file comes a moment later. Stopping the game
// before both files are written would be the same as not saving.
async function save({dir = '.', wait = 20000, read, env = process.env, service} = {}) {
  if (state(read,env) !== 'local') throw Error('The game control service is not available')
  const pair = savePair(dir)
  const before = pair.map(changed)
  await call(service || await saveService(env),'SaveGame',{},env)
  const end = Date.now()+wait
  while (Date.now() < end) {
    if (pair.every((file,i) => changed(file) > before[i] && hasSaveFile(file))) {
      // Let the game finish the second file before anything closes it.
      await sleep(500)
      return pair[0]
    }
    await sleep(200)
  }
  throw Error('The game accepted the save request but wrote no save in time')
}
// Number of connected players, read from the game state. No name or identifier is read.
async function players(env) {
  const {ReturnValue} = await call('/Script/Engine.Default__GameplayStatics','GetGameState',{WorldContextObject:world},env)
  if (!ReturnValue || ReturnValue === 'None') throw Error('The game state is not ready')
  const answer = await put('/remote/object/property',{objectPath:ReturnValue,propertyName:'PlayerArray',access:'READ_ACCESS'},env)
  if (!Array.isArray(answer.PlayerArray)) throw Error('The game did not list its players')
  return answer.PlayerArray.length
}
async function saveIfNeeded({presence, dir = '.', env = process.env, read, wait, initialSave = false, report = () => {}} = {}) {
  if (state(read,env) !== 'local') throw Error('The game control service is not available')
  if (initialSave && !hasCompleteSave(dir)) {
    // The launcher has stopped the watch and waited for any pending save to finish.
    await players(env)
    if (!hasCompleteSave(dir)) {
      report('info','Asking the game to save this new world before closing.')
      await save({dir,env,read,wait})
      return 'saved'
    }
  }
  const covered = coveredActivity(dir,presence,Date.now())
  if (covered) {
    // Close the gap between the last poll and the stop request before skipping a save.
    let count
    try { count = await players(env) } catch {}
    if (count === 0) {
      const time = new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit'})
      report('note',covered.savedAt
        ? 'No player activity since the last game save at '+time.format(covered.savedAt)+'. No new save is needed.'
        : 'No player activity in this world yet. No new save is needed.')
      return 'skipped'
    }
  }
  report('info','Asking the game to save before closing.')
  await save({dir,env,read,wait})
  return 'saved'
}
// Decides what to report and when to save, from successive player counts.
// The save follows the departure of the last player. When another such save
// is too recent it waits for the gap to pass, and is dropped if someone joins:
// the game saves by itself at every arrival.
function tracker(gap = 120000) {
  let last = null, pending = false, lastSave = -Infinity
  return {
    step(count, now) {
      const events = []
      if (last !== null && count !== last) {
        const moved = Math.abs(count-last)
        events.push((moved === 1 ? 'A player ' : moved+' players ')+(count > last ? 'joined' : 'left')+' · '+count+' online')
      }
      const emptied = last > 0 && count === 0
      if (emptied) pending = true
      if (count > 0) pending = false
      last = count
      return {events, emptied, save:pending && now-lastSave >= gap}
    },
    // The game saved by itself at the departure: nothing is owed.
    settled() { pending = false },
    saved(now) { lastSave = now; pending = false },
    failed() { pending = false },
  }
}
// Runs beside the game. On stop, let a save that has already started finish.
async function watch({env = process.env, read, dir = '.', wait, pause = 10000, gap, fresh = 30000, report, initialSave = false,
  presence, signal, rounds = Infinity, now = () => Date.now()} = {}) {
  const track = tracker(gap)
  let observedAt, lastActivity = 0, missed = false, firstSaveWaitReported = false
  for (let round = 0; round < rounds; round++) {
    if (round > 0) {
      try { await waitForPoll(pause,undefined,{signal}) } catch (error) {
        if (signal?.aborted) return
        throw error
      }
    }
    if (signal?.aborted) return
    let count
    if (state(read,env) === 'local') {
      try { count = await players(env) } catch {}
    }
    if (presence) {
      const time = now()
      if (count === undefined) {
        // Once the world has answered, a gap may have hidden activity.
        if (observedAt !== undefined) missed = true
      } else {
        if (count > 0 || missed || time-observedAt > maxObservationAge) lastActivity = time
        observedAt = time
        missed = false
      }
      recordPresence(presence,{observedAt:missed ? null : observedAt,lastActivity})
    }
    if (count === undefined || signal?.aborted) continue
    if (initialSave) {
      try {
        if (!hasCompleteSave(dir)) {
          const service = await saveService(env)
          if (signal?.aborted) return
          initialSave = false
          if (!hasCompleteSave(dir)) {
            report('info','The new world is loaded. Asking the game to save it for the first time.')
            await save({dir,read,env,service,wait})
            report('good','The new world has been saved.')
          }
        }
        initialSave = false
      } catch (error) {
        // Only retry readiness checks. Once a save was requested, an uncertain response can still
        // result in a pair on disk, so the watch does not send another request.
        if (!initialSave) report('warn','The first save of the new world could not be confirmed ('+error.message+').')
        else if (!firstSaveWaitReported) {
          firstSaveWaitReported = true
          report('note','Waiting to save the new world ('+error.message+').')
        }
      }
    }
    if (signal?.aborted) return
    const {events, emptied, save:due} = track.step(count,now())
    for (const text of events) report('info',text)
    if (env.SAVE_ON_EMPTY?.toLowerCase() === 'off') continue
    // The game usually saves by itself when a player leaves. A second save would only use up an archive.
    // This is judged when the departure is seen, not later when a delayed save comes due.
    if (emptied) {
      let age = Infinity
      try { age = Date.now()-Math.min(...savePair(dir).map(changed)) } catch {}
      if (age < fresh) {
        track.settled()
        report('note','The last player left. The game has just saved, no extra save is needed.')
        continue
      }
    }
    if (!due) continue
    report('info','The last player left. Asking the game to save.')
    try {
      await save({dir,read,env,wait})
      track.saved(now())
      report('good','Game saved after the last player left.')
    } catch (error) {
      track.failed()
      report('warn','The game did not save after the last player left ('+error.message+'). The next game save will catch up.')
    }
  }
}
// Waits for the service after the game starts. Any listener beyond 127.0.0.1 ends the wait at once.
async function guard({wait = 600000, read, env = process.env, pause = 1000} = {}) {
  const end = Date.now()+wait
  for (;;) {
    const now = state(read,env)
    if (now !== 'absent' || Date.now() >= end) return now
    await sleep(pause)
  }
}
// Does the game still answer? One static call (no world needed, so also on the start map), answered by the game thread: a frozen
// game does not answer it (crash watch of launch.sh).
async function ping(env) {
  await call('/Script/Engine.Default__KismetSystemLibrary','GetEngineVersion',{},env)
  return 'ok'
}
module.exports = {port,listeners,state,save,saveIfNeeded,guard,savePair,players,tracker,watch,webPort,ping}
if (require.main === module) {
  const action = process.argv[2]
  const presence = process.argv[3]
  const initialSave = ['create','new','retry'].includes(process.argv[4])
  const {say} = require('./log.cjs')
  const stop = new AbortController()
  if (action === 'watch') process.once('SIGTERM',() => stop.abort())
  const run = action === 'save' ? save().then(() => 'saved')
    : action === 'save-if-needed' ? saveIfNeeded({presence,initialSave,report:(level,text) => say('Stop',level,text)})
    : action === 'watch' ? watch({presence,initialSave,signal:stop.signal,report:(level,text) => say('Players',level,text)})
    : action === 'players' ? players().then(String)
    : action === 'guard' ? guard({wait:Number(process.env.SR_CONTROL_WAIT || 600)*1000})
    : action === 'state' ? Promise.resolve(state())
    : action === 'ping' ? ping()
    : Promise.reject(Error('Unknown action'))
  run.then(result => { if (result !== undefined) console.log(result); process.exitCode = result === 'exposed' ? 3 : result === 'absent' ? 4 : 0 },
    error => { console.log(error.message); process.exitCode = 1 })
}
