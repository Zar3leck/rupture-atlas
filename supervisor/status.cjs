'use strict'
const fs = require('node:fs')
const {selected,installed} = require('./maintenance.cjs')
const {stat,present,check} = require('./files.cjs')
const {slot} = require('./snapshots.cjs')
const {valid,openJoin} = require('./passwords.cjs')
function logEvents(file,started) {
  const events={lastSessionSuccessUTC:null,lastSaveUTC:null,lastTimeoutUTC:null}
  if(!present(file) || !started) return events
  const size=stat(file).size
  const buf=Buffer.alloc(Math.min(size,2*1024*1024))
  const fd=fs.openSync(file,'r')
  try { fs.readSync(fd,buf,0,buf.length,size-buf.length) } finally { fs.closeSync(fd) }
  for(const line of buf.toString('utf8').split('\n')) {
    // Unreal writes [YYYY.MM.DD-HH.MM.SS:mmm] in UTC.
    const m=/^\[(\d{4})\.(\d\d)\.(\d\d)-(\d\d)\.(\d\d)\.(\d\d):(\d{3})\]/.exec(line)
    if(!m) continue
    const utc=m[1]+"-"+m[2]+"-"+m[3]+"T"+m[4]+":"+m[5]+":"+m[6]+"."+m[7]+"Z"
    if(!(Date.parse(utc)>=started)) continue
    if(/GameSession.*bWasSuccessful: (true|1)\b/.test(line)) events.lastSessionSuccessUTC=utc
    if(/Save finished.*Success: true/.test(line)) events.lastSaveUTC=utc
    if(/Connection TIMED OUT/i.test(line)) events.lastTimeoutUTC=utc
  }
  return events
}
function memory(file) {
  try {
    const raw=fs.readFileSync('/sys/fs/cgroup/'+file,'utf8').trim()
    return /^\d+$/.test(raw)?Math.round(Number(raw)/1048576):null
  } catch { return null }
}
// Run by hand, this report does not get the settings of the interface from the supervisor: it reads them.
function settingsOf(dir) {
  if(!fs.existsSync(dir+'/Web/settings.json')) return {}
  try { const settings=require('../web/server/settings.cjs'); return settings.toEnv(settings.load(dir,null).settings) } catch { return {} }
}
function report(all=false) {
  const here=process.cwd()
  const env={...process.env,...settingsOf(here)}
  const dir=selected(env.SERVER_RELEASE)
  const marker='.sr-session-state'
  const started=present(marker) && fs.readFileSync(marker,'utf8')==='running' ? stat(marker).mtimeMs : null
  try {
    process.chdir(dir)
    const result={release:dir==='.'?'original':dir.split('/')[1],build:null}
    try {result.build=installed('.')} catch {}
    result.events=logEvents('StarRupture/Saved/Logs/StarRupture.log',started)
    result.memoryMiB={current:memory('memory.current'),peak:memory('memory.peak'),limit:memory('memory.max'),swap:memory('memory.swap.current')}
    result.passwordFileFormat={}
    for(const f of ['Password.json','PlayerPassword.json']) {
      const okay=present(f) && stat(f).size<16384 && valid(fs.readFileSync(f,'utf8'),f)
      result.passwordFileFormat[f]=okay?'valid':f==='PlayerPassword.json' && !stat(f) && openJoin(env)?'absent':'invalid'
    }
    const interval=JSON.parse(fs.readFileSync('DSSettings.txt','utf8')).SaveGameInterval
    result.requestedIntervalSeconds=/^-?\d{1,6}$/.test(interval)?Number(interval):null
    const active=slot()
    const ids=active.ids()
    result.snapshotCount=ids.length
    result.checkedSnapshots=(all?ids:ids.slice(0,1)).map(id=>({id,verified:!!active.verified(id)}))
    return result
  } finally {process.chdir(here)}
}
if(require.main===module) {
  try {
    check(process.argv.length===2 || (process.argv.length===3 && process.argv[2]==='--all'),'Invalid argument')
    const result=report(process.argv[2]==='--all')
    console.log(JSON.stringify(result,null,2))
    if(result.checkedSnapshots.some(s=>!s.verified) || Object.values(result.passwordFileFormat).includes('invalid')) process.exitCode=2
  } catch { console.error('Status unavailable. Check the selected release and configuration.'); process.exitCode=1 }
}
module.exports={report,logEvents}
