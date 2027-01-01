'use strict'
const fs = require('node:fs')
const {check,stat,present,manifest,validateNames} = require('./files.cjs')
const {setTimeout: sleep} = require('node:timers/promises')
const {say} = require('./log.cjs')
// Archives live outside the game folders, named after the local date and time:
//   Backups/Worlds/<world>/2026-12-13_01-36-29/
// The exact UTC instant is kept in created-utc.txt, so the order survives a
// change of time zone or of daylight saving time.
const format = /^\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d(_\d{1,2})?$/
const legacy = /^\d{8}-\d{6}-\d{9}$/
const created = 'created-utc.txt'
function localName(date) {
  const p = n=>String(n).padStart(2,'0')
  return date.getFullYear()+'-'+p(date.getMonth()+1)+'-'+p(date.getDate())+'_'+p(date.getHours())+'-'+p(date.getMinutes())+'-'+p(date.getSeconds())
}
// Former archive IDs were UTC, as YYYYMMDD-HHMMSS-nanoseconds.
function legacyDate(id) {
  return new Date(Date.UTC(+id.slice(0,4),id.slice(4,6)-1,+id.slice(6,8),+id.slice(9,11),+id.slice(11,13),+id.slice(13,15),+id.slice(16,19)))
}
function archiveDir(session,save) {
  validateNames(session,save)
  return 'Backups/Worlds/'+session+(save==='AutoSave0.sav'?'':'/'+save.slice(0,-4))
}
function freeName(dir,date) {
  let id = localName(date)
  for (let n=2; stat(dir+'/'+id); n++) { check(n<100,'Snapshot ID collision'); id = localName(date)+'_'+n }
  return id
}
// Moves verified archives from the former SR-Backups/versions tree, once.
// Anything that does not pass verification stays where it is.
function migrate(session,save,report=()=>{}) {
  validateNames(session,save)
  const old = 'SR-Backups/versions/'+session+'/'+save
  if (!stat(old)?.isDirectory()) return 0
  const dir = archiveDir(session,save)
  const files = [save,save.slice(0,-4)+'.met']
  let moved = 0
  for (const id of fs.readdirSync(old).filter(name=>legacy.test(name)).sort()) {
    const folder = old+'/'+id
    let sound = false
    try {
      const names = fs.readdirSync(folder)
      sound = stat(folder).isDirectory() && names.every(name=>[...files,'SHA256SUMS',created].includes(name))
        && present(folder+'/SHA256SUMS') && fs.readFileSync(folder+'/SHA256SUMS','utf8')===manifest(folder,files)
    } catch {}
    if (!sound) { report(id); continue }
    const when = legacyDate(id)
    stat(dir)
    fs.mkdirSync(dir,{recursive:true})
    if (!stat(folder+'/'+created)) fs.writeFileSync(folder+'/'+created,when.toISOString(),{flag:'wx'})
    fs.renameSync(folder,dir+'/'+freeName(dir,when))
    moved++
  }
  // Remove the former folders only when nothing is left in them.
  for (const empty of [old,'SR-Backups/versions/'+session,'SR-Backups/versions','SR-Backups']) {
    try { fs.rmdirSync(empty) } catch { break }
  }
  return moved
}
// Which archives to remove, from their instants, newest first. The game saves
// at every arrival and departure of a player, so archives can come in bursts.
// - The newest archive always stays.
// - The one before it goes when it follows its elder by less than the gap:
//   a burst leaves one archive, and the history stays spread over time.
// - Then the newest "keep" archives stay, plus the last archive of each of the
//   "days" most recent days that have one.
function surplus(times, keep, days, gap) {
  const left = times.map((time,index)=>index)
  const gone = []
  if (left.length>2 && times[1]-times[2]<gap) gone.push(...left.splice(1,1))
  const seen = []
  left.forEach((index,rank)=>{
    const date = new Date(times[index])
    const day = date.getFullYear()+'-'+date.getMonth()+'-'+date.getDate()
    const last = !seen.includes(day)
    if (last) seen.push(day)
    if (rank>=keep && !(last && seen.length<=days)) gone.push(index)
  })
  return gone
}
const quarter = 15*60*1000
function slot(keep = process.env.BACKUP_COUNT || '5', days = process.env.BACKUP_DAYS || '7', gap = quarter) {
  check(/^(?:[1-9]|[1-4][0-9]|50)$/.test(keep),'Invalid retention')
  check(/^(?:[0-9]|[1-5][0-9]|60)$/.test(days),'Invalid daily retention')
  check(present('DSSettings.txt'),'No settings')
  const {SessionName:session,SaveGameName:save} = JSON.parse(fs.readFileSync('DSSettings.txt','utf8'))
  validateNames(session,save)
  const src = 'StarRupture/Saved/SaveGames/'+session
  const dir = archiveDir(session,save)
  const files = [save,save.slice(0,-4)+'.met']
  function stamp() {
    return files.map(f=>{
      check(present(src+'/'+f),'Save pair not ready')
      const s = fs.statSync(src+'/'+f,{bigint:true})
      return [s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':')
    }).join('|')
  }
  // When the archive was made. Falls back on the folder name, read as local time.
  function instant(id) {
    const file = dir+'/'+id+'/'+created
    if (present(file)) {
      const time = Date.parse(fs.readFileSync(file,'utf8').trim())
      if (!Number.isNaN(time)) return time
    }
    const m = /^(\d{4})-(\d\d)-(\d\d)_(\d\d)-(\d\d)-(\d\d)/.exec(id)
    return new Date(+m[1],m[2]-1,+m[3],+m[4],+m[5],+m[6]).getTime()
  }
  // Newest first.
  function ids() {
    if (!stat(dir)) return []
    return fs.readdirSync(dir,{withFileTypes:true}).filter(d=>d.isDirectory() && format.test(d.name))
      .map(d=>[instant(d.name),d.name]).sort((x,y)=>y[0]-x[0] || (x[1]<y[1]?1:-1)).map(x=>x[1])
  }
  function verified(id) {
    const folder = dir+'/'+id
    try {
      check(format.test(id) && present(folder+'/SHA256SUMS'),'Missing checksums')
      const text = manifest(folder,files)
      return fs.readFileSync(folder+'/SHA256SUMS','utf8')===text ? text : null
    } catch { return null }
  }
  async function snapshot(pause=sleep, clock=()=>new Date()) {
    const before = stamp()
    await pause(2000)
    check(stamp()===before,'Save changed during stabilization')
    const previous = ids()
    const content = manifest(src,files)
    // Restoring an older archive puts those same bytes back into the active save.
    // Check stored manifests first, and hash the archived pair only for a match.
    if (previous.some(id=>{
      let recorded
      const file = dir+'/'+id+'/SHA256SUMS'
      try { if (present(file)) recorded = fs.readFileSync(file,'utf8') } catch { return false }
      return recorded===content && verified(id)===content
    })) return null
    const when = clock()
    check(when instanceof Date && !Number.isNaN(when.getTime()) && (!previous.length || when.getTime() > instant(previous[0])),'Check system clock before snapshot rotation')
    stat(dir)
    fs.mkdirSync(dir,{recursive:true})
    const id = freeName(dir,when)
    const temp = fs.mkdtempSync(dir+'/.pending-')
    try {
      for (const f of files) fs.copyFileSync(src+'/'+f,temp+'/'+f,fs.constants.COPYFILE_EXCL)
      check(manifest(temp,files)===content && stamp()===before,'Save changed during copy')
      fs.writeFileSync(temp+'/SHA256SUMS',content,{flag:'wx'})
      check(fs.readFileSync(temp+'/SHA256SUMS','utf8')===content,'Manifest mismatch')
      fs.writeFileSync(temp+'/'+created,when.toISOString(),{flag:'wx'})
      fs.renameSync(temp,dir+'/'+id)
    } catch (error) {
      fs.rmSync(temp,{recursive:true,force:true})
      throw error
    }
    // Only verified pairs take part. Never prune an unknown or damaged folder.
    const sound = [id]
    for (const old of previous) {
      if (verified(old)) sound.push(old)
      else say('Archive','warn','Archive '+old+' did not pass verification. It is kept untouched for inspection.')
    }
    for (const index of surplus(sound.map(instant),+keep,+days,gap)) {
      const folder = dir+'/'+sound[index]
      const known = [...files,'SHA256SUMS',created]
      let names
      try { names = fs.readdirSync(folder) } catch (error) { if (error.code === 'ENOENT') continue; throw error }
      if (!names.every(name=>known.includes(name))) continue
      // Claim the whole archive first. A simultaneous manual removal can move it intact or lose the race.
      const staging = fs.mkdtempSync(dir+'/.rotation-')
      const claimed = staging+'/'+sound[index]
      try { fs.renameSync(folder,claimed) } catch (error) {
        fs.rmdirSync(staging)
        if (error.code === 'ENOENT') continue
        throw error
      }
      names = fs.readdirSync(claimed)
      if (names.every(name=>known.includes(name))) {
        for (const name of names) fs.unlinkSync(claimed+'/'+name)
        fs.rmdirSync(claimed)
      } else fs.renameSync(claimed,folder)
      fs.rmdirSync(staging)
    }
    return id
  }
  // False until the game has written anything for this save.
  const exists = () => files.some(f=>!!stat(src+'/'+f))
  return {stamp,snapshot,ids,verified,dir,exists}
}
async function run(action) {
  const active = slot()
  if (action==='--list') {
    for (const id of active.ids()) console.log(id,active.verified(id)?'OK':'DAMAGED')
    return
  }
  check(action==='--once' || action==='--watch','Unknown action')
  const archived = id=>say('Archive','info','Game save archived and verified · '+active.dir+'/'+id+' · '+active.ids().length+' kept')
  if (action==='--once') {
    if (!active.exists()) return say('Archive','info','No game save yet, nothing to archive. The game writes its first save after a player has joined.')
    const id = await active.snapshot()
    return id ? archived(id) : say('Archive','info','The current save already has a verified archive.')
  }
  let last, warned
  for (;;) {
    await sleep(5000)
    try {
      const current = active.stamp()
      if (last===current) continue
      const id = await active.snapshot()
      if (id) archived(id)
      last = current
      warned = undefined
    } catch (error) {
      // A missing or still changing pair is the game writing. Try again quietly.
      const reason = error.code || error.message
      if (/not ready|stabilization|during copy/.test(reason) || warned===reason) continue
      say('Archive','warn','The save could not be archived yet ('+reason+'). Trying again every few seconds.')
      warned = reason
    }
  }
}
if (require.main===module) {
  process.umask(0o077)
  run(process.argv[2]).catch(error=>{
    say('Archive','error','The save could not be archived ('+(error.code || error.message)+'). Check the save files, the system clock and the free disk space.')
    process.exitCode=1
  })
}
module.exports={slot,surplus,migrate,archiveDir,localName,legacyDate,format,legacy,freeName,created}
