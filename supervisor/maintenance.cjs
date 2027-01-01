'use strict'
const fs = require('node:fs')
const path = require('node:path')
const {execFileSync} = require('node:child_process')
const {check,stat,present,copyVerified,digest} = require('./files.cjs')
const {prepare,executable,saves,pristine} = require('./prepare.cjs')
const {say,explain,steamKey} = require('./log.cjs')
const {openJoin,keptJoin} = require('./passwords.cjs')

const pointer = '.sr-current'
const store = 'SR-Releases'
const acf = 'steamapps/appmanifest_3809400.acf'
const releaseID = /^[1-9]\d{0,14}-[a-zA-Z0-9]{6}$/
const data = ['DSSettings.txt','Password.json','PlayerPassword.json',saves]
function publicBuild(info) {
  const match = /"branches"\s*\{[^{}]*?(?:"[^"]+"\s*\{[^{}]*\}\s*)*?"public"\s*\{([^{}]*)\}/i.exec(info)
  const id = match && /"buildid"\s*"([1-9]\d{0,14})"/i.exec(match[1])
  check(id,'No public build in Steam response')
  return id[1]
}
function installed(dir, root = '.') {
  const file = dir+'/'+acf
  check(present(file,root),'Steam app manifest not found')
  const body = fs.readFileSync(path.join(root,file),'utf8')
  const id = /"buildid"\s*"([1-9]\d{0,14})"/i.exec(body)
  check(id && /"appid"\s*"3809400"/i.test(body),'Invalid Steam app manifest')
  return id[1]
}
function selected(request, root = '.') {
  if (request==='original') return '.'
  if (!request && !stat(pointer,root)) return '.'
  if (!request) {
    check(present(pointer,root) && stat(pointer,root).size<64,'Invalid release pointer')
    request = fs.readFileSync(path.join(root,pointer),'utf8').trim()
  }
  check(releaseID.test(request),'Invalid release ID')
  const dir = store+'/'+request
  check(present(dir+'/.sr-ready',root) && fs.readFileSync(path.join(root,dir,'.sr-ready'),'utf8')===request
    && installed(dir,root)===request.split('-')[0], 'Unknown or incomplete release')
  return dir
}
function steam(action,dir) {
  // Never send operator credentials to SteamCMD, including when a caller provides them.
  const env = {...process.env}
  delete env.PLAYER_PASSWORD
  delete env.ADMIN_PASSWORD
  return execFileSync('/opt/sr/scripts/install.sh',[action],{
    cwd:dir,env,encoding:'utf8',timeout:action==='check'?120000:7200000,
    maxBuffer:16*1024*1024,stdio:['ignore',action==='check'?'pipe':2,2]
  })
}
function inside(dir,fn) {
  const here=process.cwd()
  process.chdir(dir)
  try {return fn()} finally {process.chdir(here)}
}
function steamMode(env) {
  check(['false','true'].includes(env.UPDATE_ON_START||'false'),'Invalid UPDATE_ON_START')
  const mode = steamKey(env)
  check(mode,'Invalid STEAM_MODE')
  check(env.UPDATE_ON_START!=='true' || mode==='update','Conflicting Steam settings')
  check(!env.SERVER_RELEASE || ['manual','check'].includes(mode),'Pinned releases cannot be modified')
  return mode
}
function ensureSpace(src) {
  const body=fs.readFileSync(src+'/'+acf,'utf8')
  const size=Number(/"SizeOnDisk"\s*"(\d+)"/i.exec(body)?.[1]||0)
  const info=fs.statfsSync('.')
  check(info.bavail*info.bsize >= Math.max(size,22e9)+1024**3,'Not enough free space for a separate installation')
}
function assertStandalone() {
  if (process.platform !== 'linux') return
  const root = process.cwd()+'/'
  const nested = fs.readFileSync('/proc/self/mountinfo','utf8').split('\n').some(line=>line.split(' ')[4]?.startsWith(root))
  check(!nested,'Use a standalone writable data volume for maintenance. Nested mounts detected.')
}
// A start killed during a Steam operation leaves its private copy behind. That copy was
// never activated, the installed game and the saves live elsewhere. Only folders with the
// exact name this script gives them, and no activation mark, are removed.
function sweep(log) {
  if (!stat(store) || !stat(store).isDirectory()) return
  for (const name of fs.readdirSync(store)) {
    const dir=store+'/'+name
    if (!/^\.stage-[A-Za-z0-9]{6}$/.test(name) || !stat(dir).isDirectory() || stat(dir+'/.sr-ready')) continue
    fs.rmSync(dir,{recursive:true,force:true})
    log('Removed the temporary copy left by an interrupted Steam operation. The installed game and the saves were not affected.')
  }
}
function choose(env,run=steam,space=ensureSpace,log=(text,level='info')=>say('Steam',level,text)) {
  const mode=steamMode(env)
  const src=selected(env.SERVER_RELEASE)
  check(!stat(src+'/.sr-config-incomplete'),'Interrupted configuration. Inspect .sr-config-incomplete and its backup before restarting.')
  sweep(log)
  const start = dir=>inside(dir,()=>prepare(env,()=>run('install',process.cwd())))
  const ordinary = ()=>({dir:src,world:start(src)})
  if (mode==='manual' || (src==='.' && pristine())) return ordinary()
  check(present(src+'/'+executable),'Incomplete installation')
  const local=installed(src)
  let remote
  try { remote=publicBuild(run('check',src)) }
  catch {
    if (mode!=='check') throw Error('Steam check failed. Active files preserved. Choose No update to start without Steam.')
    log('Steam could not be reached for the version check. Starting the installed game as it is.','warn')
    return ordinary()
  }
  log('Installed game build '+local+' · latest public build '+remote+' · '+(local===remote?'up to date':'a different build is available, choose Update game to install it'))
  if (mode==='check' || (mode==='update' && local===remote)) return ordinary()
  check(mode!=='validate' || local===remote,'Validation would change build. Choose Update game instead.')
  check(mode!=='update' || BigInt(remote)>BigInt(local),'Refusing a Steam downgrade')
  check(!env.RESTORE_VERSION,'Run recovery separately from maintenance')
  assertStandalone()
  space(src)
  for(const name of data) check(stat(src+'/'+name) || (name === 'PlayerPassword.json' && (openJoin(env) || keptJoin(src))),'Missing game data for maintenance')
  check(stat(src+'/'+saves).isDirectory(),'Invalid save directory')
  stat(store)
  fs.mkdirSync(store,{recursive:true})
  const stage=fs.mkdtempSync(store+'/.stage-')
  const id=remote+'-'+path.basename(stage).slice(-6)
  const candidate=store+'/'+id
  check(!stat(candidate),'Release already exists')
  try {
    // The inactive installation is never passed to app_update. A validation
    // starts from a verified duplicate, excluding configuration and saves.
    if(mode==='validate') {
      for(const name of ['Engine','StarRuptureServerEOS.exe','Licenses','steamapps','StarRupture/Binaries','StarRupture/Content','StarRupture/Licenses','StarRupture/Plugins']) {
        if(!stat(src+'/'+name)) continue
        fs.mkdirSync(path.dirname(stage+'/'+name),{recursive:true})
        copyVerified(src+'/'+name,stage+'/'+name)
      }
    }
    run(mode==='validate'?'validate':'install',stage)
    check(installed(stage)===remote,'Steam build changed during download. Original preserved.')
    check(present(stage+'/'+executable),'Steam did not install the server')
    if(mode==='validate') {
      const {checkKey}=require('./prepare.cjs')
      checkKey(stage+'/'+executable)
      log('Steam validation completed on a temporary copy, which is now removed. Main executable '+(digest(stage+'/'+executable)===digest(src+'/'+executable)?'identical to the installed one.':'different from the installed one. The installed game was left untouched.'))
      return ordinary()
    }
    // Preserve all sessions, metadata and archive history. Steam cannot write
    // to the source during installation. Activation is the final operation.
    // A join password put aside follows too: the next start uses it, or puts it aside again when the server is open.
    const aside = stat(src+'/PlayerPassword.json') ? null : keptJoin(src)
    if(aside) fs.writeFileSync(stage+'/PlayerPassword.json',aside,{flag:'wx',mode:0o600})
    for(const name of [...data,'Backups/Worlds','SR-Backups/versions']) {
      if(!stat(src+'/'+name)) continue
      fs.mkdirSync(path.dirname(stage+'/'+name),{recursive:true})
      const dest=stage+'/'+name
      if(stat(dest)) {
        const empty=stat(dest).isDirectory() && !fs.readdirSync(dest).length
        check(empty || (data.slice(0,3).includes(name) && stat(dest).isFile()),'Unexpected Steam data')
        fs.renameSync(dest,stage+'/.steam-default-'+path.basename(name))
      }
      copyVerified(src+'/'+name,dest)
    }
    const world=start(stage)
    check(world==='load','No valid world in candidate')
    fs.writeFileSync(stage+'/.sr-ready',id,{flag:'wx'})
    fs.renameSync(stage,candidate)
    const tmp=store+'/.next-'+id
    fs.writeFileSync(tmp,id,{flag:'wx'})
    if(stat(pointer)) copyVerified(pointer,candidate+'/.sr-previous')
    fs.renameSync(tmp,pointer)
    log('New game build installed and selected: '+id+'. Previous one kept: '+(src==='.'?'original':path.basename(src)))
    return {dir:candidate,world}
  } finally {
    // Only the private staging directory created by this invocation is disposable.
    if (fs.existsSync(stage)) fs.rmSync(stage,{recursive:true,force:true})
  }
}
if(require.main===module) {
  process.umask(0o077)
  try {
    const {dir,world}=choose(process.env)
    console.log(dir+' '+world)
  } catch(e) {
    // A first setup still to finish is not an error: launch.sh and the supervisor read exit code 3.
    if (e.setup) { say('Setup','note','SETUP REQUIRED · '+e.message); process.exitCode=3 }
    else { say('Setup','error',e.code || e.status ? 'A Steam or storage operation did not complete. Your saves were not touched.' : explain(e.message)); process.exitCode=1 }
  }
}
module.exports={choose,publicBuild,selected,steamMode,installed,acf}
