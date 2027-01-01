'use strict'
const fs = require('node:fs')
const path = require('node:path')
const {execFileSync} = require('node:child_process')
const {createHash,createPublicKey} = require('node:crypto')
const {stat,present,check,validateNames,manifest,copyVerified,restoreMark} = require('./files.cjs')
const {checkPair,readMet} = require('./savepair.cjs')
const {fromGame,worldDefaults} = require('../web/server/gamesettings.cjs')
const {passwords, valid, openJoin, keptJoin} = require('./passwords.cjs')
const {say,explain} = require('./log.cjs')
const {migrate,archiveDir,localName,legacyDate,format:archiveName,legacy,freeName,created} = require('./snapshots.cjs')
const executable = 'StarRupture/Binaries/Win64/StarRuptureServerEOS-Win64-Shipping.exe'
const saves = 'StarRupture/Saved/SaveGames'
// CL131596 stores the little-endian RSA modulus as Base64 in UTF-16LE.
// Check for that byte sequence without relying on a fixed executable offset.
function checkKey(file) {
  const key = createPublicKey(fs.readFileSync(path.join(__dirname,'public.pem')))
  const modulus = Buffer.from(key.export({format:'jwk'}).n,'base64url')
  const marker = Buffer.from(modulus.reverse().toString('base64'),'utf16le')
  const block = Buffer.alloc(1024*1024)
  const fd = fs.openSync(file,'r')
  try {
    let tail = 0
    for (;;) {
      const count = fs.readSync(fd,block,tail,block.length-tail,null)
      if (!count) throw Error('Cannot confirm the server public key. Check game build before continuing.')
      const used = tail+count
      if (block.subarray(0,used).includes(marker)) return
      tail = Math.min(used,marker.length-1)
      block.copy(block,0,used-tail,used)
    }
  } finally { fs.closeSync(fd) }
}
function number(value, min, max) {
  check(/^(0|[1-9][0-9]{0,5})$/.test(value) && +value >= min && +value <= max, 'Invalid numeric setting')
  return String(value)
}
function saveInterval(request, previous) {
  // Preserve existing installations when the operator supplies no override.
  if (!request) {
    if (previous == null || previous === '') return '900'
    if (String(previous) === '-1') return '-1'
    return number(previous,60,86400)
  }
  const choices = new Map([
    ['15 min','900'], ['30 min','1800'], ['60 min','3600'], ['off','-1'],
    ['900','900'], ['1800','1800'], ['3600','3600'], ['-1','-1']
  ])
  const selected = choices.get(String(request).trim().toLowerCase())
  check(selected, 'SAVE_GAME_INTERVAL must be 15 min, 30 min, 60 min or Off (900, 1800, 3600 or -1)')
  return selected
}
const firstLaunch = '.sr-first-launch'
function emptyTree(dir) {
  if (!stat(dir)) return true
  if (!stat(dir).isDirectory()) return false
  return fs.readdirSync(dir).every(name => emptyTree(dir+'/'+name))
}
// Restore in place: the chosen archive replaces the current save of the same
// world, no other world is created. The current save is first kept as an archive (or its archive found),
// marked so that the rotation never removes it: the player can always come back to it.
const keptMark = 'kept-before-restore.txt'
function settingsOfMeta(met) {
  return met.customGameSettings == null && met.bCustomGame === false ? worldDefaults() : fromGame(met.customGameSettings)
}
function worldSaveSlot(root, session, preferred = 'AutoSave0.sav') {
  validateNames(session,preferred)
  const world = saves+'/'+session
  check(stat(world,root)?.isDirectory(),'Unknown world')
  const complete = save => present(world+'/'+save,root) && present(world+'/'+save.slice(0,-4)+'.met',root)
  const candidates = complete(preferred) ? [preferred] : fs.readdirSync(path.join(root,world),{withFileTypes:true})
    .filter(f => f.isFile() && /^[a-zA-Z0-9_][a-zA-Z0-9_ .-]{0,100}\.sav$/.test(f.name) && complete(f.name)).map(f => f.name)
  check(candidates.length === 1,'Choose a world with an unambiguous save pair')
  return candidates[0]
}
function worldEditSnapshot(root, session, preferred) {
  const saveName = worldSaveSlot(root,session,preferred)
  const world = saves+'/'+session, files = [saveName,saveName.slice(0,-4)+'.met']
  const content = manifest(world,files,root)
  const revision = createHash('sha256').update(content).digest('hex')
  const met = readMet(fs.readFileSync(path.join(root,world,files[1])))
  return {saveName, revision, settings:settingsOfMeta(met), customGame:met.bCustomGame === true}
}
function keepCurrent(dir, world, files, chosen = null, revision = '', why = '') {
  const content = manifest(world,files)
  if (revision) check(createHash('sha256').update(content).digest('hex') === revision,'The save changed during preparation')
  let id = (stat(dir) ? fs.readdirSync(dir) : []).filter(n => archiveName.test(n))
    .find(n => {
      const candidate = dir+'/'+n
      try { return manifest(candidate,files) === content && fs.readFileSync(candidate+'/SHA256SUMS','utf8') === content }
      catch { return false }
    })
  if (!id) {
    fs.mkdirSync(dir,{recursive:true})
    const when = new Date()
    id = freeName(dir,when)
    const temp = fs.mkdtempSync(dir+'/.pending-')
    try {
      for (const f of files) fs.copyFileSync(world+'/'+f,temp+'/'+f,fs.constants.COPYFILE_EXCL)
      check(manifest(temp,files) === content,'Save changed during copy')
      fs.writeFileSync(temp+'/SHA256SUMS',content,{flag:'wx'})
      fs.writeFileSync(temp+'/'+created,when.toISOString(),{flag:'wx'})
      fs.renameSync(temp,dir+'/'+id)
    } catch (error) {
      fs.rmSync(temp,{recursive:true,force:true})
      throw error
    }
  }
  const reason = why || chosen && 'before archive '+chosen+' was restored' || 'before the world settings were changed'
  fs.writeFileSync(dir+'/'+id+'/'+keptMark,'Save of this world '+reason+'. Kept out of the rotation.\n')
  say('Archive','info','The current save of this world is kept as archive '+id+', '+reason+'.')
}
function restorePair(session, save, id) {
  check(archiveName.test(id) || legacy.test(id), 'Invalid restore ID')
  // A former UTC ID designates the same archive under its new local name.
  const name = legacy.test(id) ? localName(legacyDate(id)) : id
  const dir = archiveDir(session,save)
  const origin = dir+'/'+name
  check(present(origin+'/SHA256SUMS'), 'Missing restore archive')
  const files = [save,save.slice(0,-4)+'.met']
  const expected = fs.readFileSync(origin+'/SHA256SUMS','utf8')
  check(manifest(origin,files) === expected,'Archive checksum mismatch')
  const world = saves+'/'+session
  const current = files.every(f => present(world+'/'+f))
  // Already in place, for example a start interrupted right after the copy.
  if (!(current && manifest(world,files) === expected)) {
    if (current) keepCurrent(dir,world,files,name)
    fs.mkdirSync(world,{recursive:true})
    const temp = fs.mkdtempSync(saves+'/.sr-restore-')
    try {
      for (const f of files) fs.copyFileSync(origin+'/'+f,temp+'/'+f,fs.constants.COPYFILE_EXCL)
      check(manifest(temp,files) === expected,'Archive checksum mismatch')
      for (const f of files) fs.renameSync(temp+'/'+f,world+'/'+f)
      check(manifest(world,files) === expected,'Archive checksum mismatch')
    } finally { fs.rmSync(temp,{recursive:true,force:true}) }
    say('Archive','info','Archive '+name+' restored in place: it is now the save of the world '+session+'.')
  }
  // Copied and checked: the archive goes back to the normal rotation.
  fs.rmSync(origin+'/'+restoreMark,{force:true})
  // The archive just restored is a point the players came back to: it is kept out of the rotation, so the following
  // archives never push it out (an archive restored twice on 16 December 2026 was removed by the rotation afterwards).
  if (!present(origin+'/'+keptMark)) {
    fs.writeFileSync(origin+'/'+keptMark,'Archive restored on '+new Date().toISOString()+' as the save of this world. Kept out of the rotation.\n')
    say('Archive','info','Archive '+name+' is kept out of the rotation, as the point this world was restored to.')
  }
  return session
}
// Change of the save asked in the web interface (SR_SAVE_EDIT, one start only; kind: map discovery, world progress, inventory or storage): the save of the
// stopped game is kept as an archive, then its new version, already checked, takes its place in one move. On any error it stays as it was.
const saveEdits = {discovery: require('./discovery.cjs'), progress: require('./progress.cjs'), inventory: require('./inventory.cjs'), storage: require('./storage.cjs'), ...require('./building.cjs')}
function changeSave(session, save, text) {
  let request
  try { request = JSON.parse(text) } catch { request = null }
  check(request && Object.hasOwn(saveEdits,request.kind),'Invalid change of the save')
  const {valid,edit,label,told} = saveEdits[request.kind], Label = label[0].toUpperCase()+label.slice(1)
  check(valid(request),'Invalid '+label+' request')
  const world = saves+'/'+session, files = [save,save.slice(0,-4)+'.met']
  check(files.every(f => present(world+'/'+f)),'This world has no complete save yet')
  const source = fs.readFileSync(world+'/'+save)
  checkPair(source,fs.readFileSync(world+'/'+files[1]))
  const {data,changed} = edit(source,request)
  if (!changed) return say('Setup','note',Label+': nothing to change, the save stays as it is.')
  keepCurrent(archiveDir(session,save),world,files,null,'','before the '+label+' was changed')
  const temp = fs.mkdtempSync(saves+'/.sr-edit-')
  try {
    fs.writeFileSync(temp+'/'+save,data,{flag:'wx'})
    check(fs.readFileSync(temp+'/'+save).equals(data) && fs.readFileSync(world+'/'+save).equals(source),'The save changed during preparation')
    fs.renameSync(temp+'/'+save,world+'/'+save)
  } finally { fs.rmSync(temp,{recursive:true,force:true}) }
  say('Setup','info',Label+' changed'+told(request,changed))
}
// Import of a save sent from the web interface (SR_IMPORT, staging folder Web/import-<id>): into a world
// that does not exist yet, never over a world. The pair is checked again here before anything is copied.
const importDir = /^Web\/import-[A-Za-z0-9]{6,32}$/
function importWorld(from, session, save, installation = '.') {
  validateNames(session,save)
  check(importDir.test(from) && present(from+'/AutoSave0.sav') && present(from+'/AutoSave0.met'),'Invalid import folder')
  check(save === 'AutoSave0.sav','Use AutoSave0.sav for an imported world')
  const saveRoot = installation+'/'+saves
  const world = saveRoot+'/'+session
  check(emptyTree(world) && emptyTree(installation+'/'+archiveDir(session,save)),'A world named "'+session+'" already exists. Choose another name for the imported save.')
  const files = ['AutoSave0.sav','AutoSave0.met']
  checkPair(fs.readFileSync(from+'/AutoSave0.sav'),fs.readFileSync(from+'/AutoSave0.met'))
  const expected = manifest(from,files)
  fs.mkdirSync(saveRoot,{recursive:true})
  const temp = fs.mkdtempSync(saveRoot+'/.sr-import-')
  try {
    for (const f of files) fs.copyFileSync(from+'/'+f,temp+'/'+f,fs.constants.COPYFILE_EXCL)
    check(manifest(temp,files) === expected,'The imported save changed during the copy')
    if (stat(world)) fs.rmdirSync(world)
    fs.renameSync(temp,world)
  } catch (error) {
    fs.rmSync(temp,{recursive:true,force:true})
    throw error
  }
  fs.rmSync(from,{recursive:true,force:true})
  say('Setup','info','Save imported as the world '+session+'.')
}
// One-time move of the former SR-Backups tree into Backups. Folders are
// renamed as a whole, nothing is copied or deleted.
function relocate(session, save) {
  const kept = []
  const moved = migrate(session,save,id=>kept.push(id))
  if (moved) say('Archive','info',moved+' existing save archive'+(moved>1?'s':'')+' moved to '+archiveDir(session,save)+' and renamed by date and time.')
  if (kept.length) say('Archive','warn',kept.length+' former archive'+(kept.length>1?'s':'')+' did not pass verification and stayed in SR-Backups/versions for inspection.')
  const old = 'SR-Backups/config'
  if (!stat(old)?.isDirectory()) return
  stat('Backups/Settings')
  fs.mkdirSync('Backups/Settings',{recursive:true})
  for (const name of fs.readdirSync(old)) {
    if (!stat('Backups/Settings/'+name)) fs.renameSync(old+'/'+name,'Backups/Settings/'+name)
  }
  for (const empty of [old,'SR-Backups']) { try { fs.rmdirSync(empty) } catch { break } }
}
// Worlds that hold at least one save file.
function worlds() {
  if (!stat(saves)?.isDirectory()) return []
  return fs.readdirSync(saves,{withFileTypes:true})
    .filter(d => d.isDirectory() && fs.readdirSync(saves+'/'+d.name).some(f => f.endsWith('.sav')))
    .map(d => d.name).sort()
}
const journal = '.sr-config-incomplete'
const installing = '.sr-installing'
// The game is installed, the first setup of the web interface is not finished yet.
const pending = '.sr-setup-pending'
// An empty volume, or a first installation interrupted before any setting,
// password, save or snapshot was written. Only then may SteamCMD run in place.
// The web interface keeps its own files in Web/ and starts before the game is
// installed: they never make a data folder look used.
const interfaceOnly = new Set(['Web'])
function pristine() {
  if (!fs.readdirSync('.').filter(name => !interfaceOnly.has(name)).length) return true
  return !!stat(installing)
    && !['DSSettings.txt','Password.json','PlayerPassword.json',firstLaunch,journal,'.sr-current','SR-Releases'].some(f=>stat(f))
    && emptyTree(saves) && emptyTree('SR-Backups') && emptyTree('Backups')
}
function commitSettings(changes) {
  stat('Backups/Settings')
  fs.mkdirSync('Backups/Settings',{recursive:true})
  const backup = fs.mkdtempSync('Backups/Settings/'+localName(new Date())+'-')
  const stage = fs.mkdtempSync('./.sr-stage-')
  const applied = []
  let started = false
  try {
    for (const f of ['DSSettings.txt','Password.json','PlayerPassword.json']) {
      if (!stat(f)) continue
      check(stat(f).isFile(),'Invalid configuration path')
      copyVerified(f,backup+'/'+f)
      if(changes.has(f)) copyVerified(f,stage+'/old-'+f)
    }
    for (const [f,data] of changes) {
      if (data === null) continue
      fs.writeFileSync(stage+'/'+f,data,{flag:'wx',mode:0o600})
      check(fs.readFileSync(stage+'/'+f,'utf8')===data,'Staged settings mismatch')
    }
    fs.writeFileSync(journal,backup,{flag:'wx',mode:0o600})
    started = true
    for(const [f,data] of changes){
      // A removed file stays in the backup made above, and in the stage until this commit ends.
      if (data === null) fs.unlinkSync(f)
      else fs.renameSync(stage+'/'+f,f)
      applied.push(f)
    }
    fs.unlinkSync(journal)
    started = false
  } catch(error) {
    if(started) {
      for (const f of applied.reverse()) {
        if(stat(stage+'/old-'+f)) fs.renameSync(stage+'/old-'+f,f)
        else if (stat(f)) fs.unlinkSync(f)
      }
      fs.unlinkSync(journal)
      started = false
    }
    throw error
  } finally {
    if (!started) fs.rmSync(stage,{recursive:true,force:true})
  }
}
function prepare(env, install) {
  check(!stat(journal),'Interrupted configuration. Inspect .sr-config-incomplete and its backup before restarting.')
  const changes = passwords(env)
  // Without a join password the game needs no PlayerPassword.json. An existing one is
  // saved under Backups/Settings and removed, and the password field is ignored. Required again, the one kept there comes back.
  const open = openJoin(env)
  if (open) changes.delete('PlayerPassword.json')
  const fresh = pristine()
  const custom = env.SR_CUSTOM_CREATE === '1'
  const editRevision = env.SR_WORLD_EDIT_REVISION || ''
  const setupRetry = !fresh && present(pending) && fs.readFileSync(pending, 'utf8') === 'custom'
  if (setupRetry && env.SR_SETUP_FINISH !== '1') {
    throw Object.assign(Error('Open the web interface to finish creating the first world.'), {setup:true})
  }
  const missing = String(env.WORLD_MISSING || 'Stop').trim().toLowerCase()
  check(['stop','create','create it'].includes(missing),'WORLD_MISSING must be Stop or Create it')
  number(env.EOS_DELAY || '0',0,120)
  number(env.GAME_PORT || '7777',1024,65535)
  check(!['8780','30020'].includes(env.GAME_PORT),'GAME_PORT cannot be 8780 or 30020, both used inside the container')
  check(['0','100'].includes(env.SR_ENSURE_PERCENT || '0'), 'SR_ENSURE_PERCENT must be 0 or 100')
  number(env.BACKUP_COUNT || '5',1,50)
  number(env.BACKUP_DAYS || '7',0,60)
  check(['on','off'].includes((env.SAVE_ON_STOP || 'On').toLowerCase()),'SAVE_ON_STOP must be On or Off')
  check(['on','off'].includes((env.SAVE_ON_EMPTY || 'On').toLowerCase()),'SAVE_ON_EMPTY must be On or Off')
  check(['events','full'].includes((env.GAME_LOG || 'Full').toLowerCase()),'GAME_LOG must be Full or Events')
  check(['show','hide'].includes((env.PUBLIC_ADDRESS || 'Show').toLowerCase()),'PUBLIC_ADDRESS must be Show or Hide')
  check(['unicode','plain'].includes((env.LOG_STYLE || 'Unicode').toLowerCase()),'LOG_STYLE must be Unicode or Plain')
  let settings = {}
  if (!fresh) {
    check(present(executable) && present('DSSettings.txt'),'Incomplete installation. Use an empty directory or a complete copy.')
    try { settings = JSON.parse(fs.readFileSync('DSSettings.txt','utf8')) }
    catch { throw Error('Invalid DSSettings.txt') }
    check(settings && typeof settings === 'object' && !Array.isArray(settings),'Invalid settings')
  }
  let session = env.SESSION_NAME || settings.SessionName || (fresh ? 'MyWorld' : '')
  const save = env.SAVE_GAME_NAME || settings.SaveGameName || (fresh ? 'AutoSave0.sav' : '')
  const seconds = saveInterval(env.SAVE_GAME_INTERVAL,settings.SaveGameInterval)
  validateNames(session,save)
  // SR_RESTORE: a restore asked in the web interface, for one start. A RESTORE_VERSION left in the container
  // settings restores in place once only, not at every start (it would write over the progress made since).
  let restore = env.SR_RESTORE || ''
  const restoredOnce = '.sr-restored'
  const fromContainer = !restore && !!env.RESTORE_VERSION
  if (fromContainer) {
    if ((stat(restoredOnce) ? fs.readFileSync(restoredOnce,'utf8') : '') === session+'/'+env.RESTORE_VERSION)
      say('Setup','note','Archive '+env.RESTORE_VERSION+' was already restored. Clear the RESTORE_VERSION setting of the container.')
    else restore = env.RESTORE_VERSION
  }
  check(!fresh || !restore,'First install cannot restore')
  if (env.SR_SAVE_EDIT) check(!fresh && !custom && !restore && !editRevision && !env.SR_IMPORT,'The save changes alone')
  if (custom) check(!restore && !env.SR_IMPORT && save === 'AutoSave0.sav','Custom creation requires a new world')
  if (editRevision) {
    check(!fresh && !custom && !restore && !env.SR_IMPORT && /^[a-f0-9]{64}$/.test(editRevision),'Invalid world settings change')
    const basedOn = worldEditSnapshot('.',session,save)
    check(basedOn.saveName === save && basedOn.revision === editRevision,'The save changed after the world settings were prepared')
    const files = [save,save.slice(0,-4)+'.met']
    const world = saves+'/'+session
    checkPair(...files.map(file => fs.readFileSync(world+'/'+file)))
    keepCurrent(archiveDir(session,save),world,files,null,editRevision)
  }
  const untouched = () => emptyTree(saves+'/'+session) && emptyTree(archiveDir(session,save))
    && emptyTree('SR-Backups/versions/'+session) && !restore
  let create = fresh, added = false
  if (fresh) {
    check(save === 'AutoSave0.sav','Use AutoSave0.sav for a new world')
    // An empty volume is installed at once, while the first setup is filled in the web interface
    //. Downloaded once: a setup still pending finds the game in place.
    if (!(stat(pending) && present(executable))) {
      fs.writeFileSync(installing,'',{mode:0o600})
      install()
      check(present(executable) && (!stat(saves) || (stat(saves).isDirectory() && !fs.readdirSync(saves).length)),'Unexpected installation contents. Inspect before continuing.')
    }
    // The world is created only once its passwords are known.
    if (!(changes.has('Password.json') && (open || changes.has('PlayerPassword.json')))) {
      if (!stat(pending)) fs.writeFileSync(pending,'',{mode:0o600})
      throw Object.assign(Error('The game is installed. Open the web interface and finish the first setup to create the first world.'),{setup:true})
    }
  }
  checkKey(executable)
  let back = false
  if (!open && !changes.has('PlayerPassword.json') && !stat('PlayerPassword.json')) {
    const text = keptJoin()
    if (text) { changes.set('PlayerPassword.json',text); back = true }
  }
  for (const f of ['Password.json','PlayerPassword.json']) {
    if (open && f === 'PlayerPassword.json') continue
    if (!changes.has(f)) check(present(f) && valid(fs.readFileSync(f,'utf8'), f),'Missing or invalid ' + f)
  }
  if (open && stat('PlayerPassword.json')) changes.set('PlayerPassword.json',null)
  if (setupRetry && !env.SR_IMPORT) check(untouched(),'World "'+session+'" already exists. Choose another name.')
  if (!fresh && !custom && !editRevision && !setupRetry) relocate(session,save)
  check(!(restore && env.SR_IMPORT),'Import and restore cannot run together')
  if (restore) {
    session = restorePair(session,save,restore)
    if (fromContainer) fs.writeFileSync(restoredOnce,session+'/'+restore,{mode:0o600})
  }
  if (env.SR_SAVE_EDIT) changeSave(session,save,env.SR_SAVE_EDIT)
  if (env.SR_IMPORT) { importWorld(env.SR_IMPORT,session,save); create = false }
  if (custom) {
    check(untouched(),'World "'+session+'" already exists. Choose another name.')
    create = false
  } else if (!fresh) {
    const slot = saves + '/' + session + '/' + save
    const complete = present(slot) && present(slot.slice(0,-4)+'.met')
    if (!complete) {
      // Nothing exists for this world. No file in its save folder, no archive.
      const empty = untouched()
      const started = present(firstLaunch) && fs.readFileSync(firstLaunch,'utf8') === JSON.stringify([session,save])
        && settings.SessionName === session && settings.SaveGameName === save
        && String(settings.StartNewGame) === 'true' && String(settings.LoadSavedGame) === 'false'
      // A world that was created but never saved is simply created again.
      if (empty && started) create = true
      // A new world next to the existing ones, only on request.
      else if (empty && (setupRetry || missing !== 'stop') && save === 'AutoSave0.sav') create = added = true
      else {
        const others = worlds().filter(name => name !== session)
        check(false,'Missing save or metadata for world "'+session+'". '
          + (empty ? 'This world does not exist' : 'Its folder is not empty but holds no complete save')
          + ', and nothing was created. '+(others.length ? 'Existing worlds: '+others.join(', ')+'.' : 'No other world exists.'))
      }
    }
  }
  // Settings mode of the Web interface (SR_START_MAP, set by the supervisor for one start only): the game stays on
  // its start map (DedicatedServerStart, where the official server management of the game lives) and loads no world.
  // Only for an existing world that loads; the world itself is not touched.
  const startMap = !fresh && !create && env.SR_START_MAP === '1'
  if (startMap) say('Setup','note','Settings mode: the game waits on its start map, without a world, for the game settings of "'+session+'". The world loads again once they are applied or cancelled.')
  const updated = {...settings,SessionName:session,SaveGameName:save,SaveGameInterval:seconds,
    StartNewGame:String(create),LoadSavedGame:String(!create && !startMap && !custom && !editRevision)}
  if (custom && (fresh || setupRetry)) fs.writeFileSync(pending,'custom',{mode:0o600})
  if (custom || editRevision) say('Setup','note','The game waits on its start map to '+(custom ? 'create' : 'load')+' "'+session+'" with its custom settings.')
  if (JSON.stringify(updated) !== JSON.stringify(settings)) changes.set('DSSettings.txt', JSON.stringify(updated,null,2))
  if (changes.size) commitSettings(changes)
  // Said without any value. A field left filled in rewrites its file at every start.
  if (!fresh) for (const [f,data] of changes) {
    if (f === 'PlayerPassword.json' && data === null) say('Setup','info','Join password removed. The server is now open, its former password is kept and comes back when a password is required again.')
    else if (f === 'PlayerPassword.json' && back) say('Setup','info','Join password required again. The former one is back.')
    else if (f !== 'DSSettings.txt') say('Setup','info',(f === 'Password.json' ? 'Administrator' : 'Player')+' password set from the container settings. You can now clear that field, the password is kept.')
  }
  if (added) fs.writeFileSync(firstLaunch,JSON.stringify([session,save]),{mode:0o600})
  if (fresh) {
    if (create) fs.writeFileSync(firstLaunch,JSON.stringify([session,save]),{flag:'wx',mode:0o600})
    fs.unlinkSync(installing)
    if (!custom) fs.rmSync(pending,{force:true})
    // The first-launch marker stays until a real save loads, so a world that
    // was never saved can be created again. The empty-tree checks above remain the safeguard.
  } else if (!create && !custom && stat(firstLaunch)) fs.unlinkSync(firstLaunch)
  // Earlier builds kept each used marker in its own folder. Only those exact leftovers are removed.
  for (const name of fs.readdirSync('.')) {
    if (!/^\.sr-first-used-[A-Za-z0-9]{6}$/.test(name) || !stat(name).isDirectory()) continue
    const inside = fs.readdirSync(name)
    if (inside.length > 1 || (inside.length && (inside[0] !== 'marker' || !stat(name+'/marker').isFile()))) continue
    if (inside.length) fs.unlinkSync(name+'/marker')
    fs.rmdirSync(name)
  }
  if (setupRetry && !custom) fs.rmSync(pending,{force:true})
  return custom || editRevision ? 'custom' : fresh ? (create ? 'create' : 'load') : added ? 'new' : create ? 'retry' : 'load'
}
if (require.main === module) {
  process.umask(0o077)
  if (process.argv[2] === 'import') {
    const [, , , from, session, installation] = process.argv
    try {
      check(installation === '.' || /^SR-Releases\/[1-9]\d{0,14}-[a-zA-Z0-9]{6}$/.test(installation),'Invalid game installation')
      importWorld(from,session,'AutoSave0.sav',installation)
      console.log(JSON.stringify({ok:true,world:session}))
    } catch (error) {
      console.log(JSON.stringify({ok:false,error:error.code ? 'The save could not be copied ('+error.code+')' : error.message}))
    }
    return
  }
  const env = {...process.env}
  delete process.env.PLAYER_PASSWORD
  delete process.env.ADMIN_PASSWORD
  try {
    console.log(prepare(env,()=>execFileSync('/opt/sr/scripts/install.sh',[],{stdio:['ignore',2,2]})))
  } catch (e) {
    // A first setup still to finish is not an error: launch.sh and the supervisor read exit code 3.
    if (e.setup) { say('Setup','note','SETUP REQUIRED · '+e.message); process.exitCode = 3 }
    else { say('Setup','error',e.code ? 'Setup failed: '+e.code : explain(e.message)); process.exitCode = 1 }
  }
}
module.exports = {prepare,executable,saves,checkKey,saveInterval,pristine,worlds,pending,keptMark,worldEditSnapshot,settingsOfMeta,worldSaveSlot}
