'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const {spawnSync} = require('node:child_process')
const {put,holdBlock,waitText,countdown,announce,publicAddress,onlineBlock,format,explain,banner,summary,steamFilter,gameFilter,splitter,stages,version,clean} = require('../../supervisor/log.cjs')

const shape = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d \| (Setup|Steam|Verify|Launch|EOS|Archive|Players|Server|Web|Stop|Game) {0,5} \| \S/
const at = new Date(2026,11,13,1,48,34)

// One shape for every line, whatever the stage and level.
for (const stage of stages) for (const level of ['info','warn','error']) {
  const line = clean(format(stage,level,'Message',at,{}))
  assert.match(line,shape)
  assert.equal(line.indexOf('|',25),30)
}
assert.equal(format('Steam','info','Ready',at,{}),'2026-12-13 01:48:34 | Steam   | Ready')
assert.equal(format('EOS','warn','Slow',at,{}),'\x1b[33m2026-12-13 01:48:34 | EOS     | WARNING · Slow\x1b[0m')
assert.equal(format('EOS','good','Online',at,{}),'\x1b[1;32m2026-12-13 01:48:34 | EOS     | Online\x1b[0m')
assert.equal(format('EOS','good','Online',at,{LOG_STYLE:'Plain'}),'2026-12-13 01:48:34 | EOS     | Online')
assert.equal(format('Stop','error','Bad',at,{}),'\x1b[1;31m2026-12-13 01:48:34 | Stop    | ERROR · Bad\x1b[0m')
assert.match(format('Nonsense','loud','x',at,{}),/\| Setup   \| x$/)
// Colour codes, carriage returns and empty lines never reach the log.
assert.equal(format('Steam','info','\x1b[1mBold\x1b[0m\r text\x07',at,{}),'2026-12-13 01:48:34 | Steam   | Bold text')
assert.equal(format('Steam','info','\n \n',at,{}),'')
assert.equal(format('Steam','info','a\nb',at,{}).split('\n').length,2)
// A password present in the environment is masked even if a message carried it.
const secret = 'S3cret-'+'value'
assert(!format('Setup','error','refused '+secret,at,{ADMIN_PASSWORD:secret}).includes(secret))
// Plain style is pure ASCII.
assert.match(format('EOS','warn','Slow · wait…',at,{LOG_STYLE:'Plain'}),/^[\x20-\x7e]+$/)
assert.match(banner({LOG_STYLE:'plain'}),/^[\x0a\x20-\x7e]+$/)

assert.match(banner({}),/times below are in (UTC \(set the Time zone setting|[A-Z][a-z]+\/)/)
const art = banner({TZ:'set'}).split('\n')
assert(art.some(l=>l.includes('Zar3leck')) && art.some(l=>l.includes('Version '+version())))
assert.equal(art.filter(l=>l.includes('\u2588')).length,5)
assert(art.every(l=>l.length<=60 && l===l.trimEnd()))
if (fs.existsSync(path.join(__dirname,'..','..','Dockerfile'))) {
  assert(fs.readFileSync(path.join(__dirname,'..','..','Dockerfile'),'utf8').includes('image.version="'+version()+'"'))
}

assert.match(explain('Missing save or metadata for world "Typo". This world does not exist, and nothing was created. Existing worlds: MyWorld.'),/MyWorld\. In the Web interface, open Administration: select Use/)
assert.match(explain('Empty volume. Set both passwords to install the server and create its first world.'),/world\. Fill in/)
assert.equal(explain('Something else'),'Something else')

// SteamCMD. Hundreds of raw progress lines become one line per ten percent.
const out = []
const steam = steamFilter((level,text,replace)=>{ assert(!replace); out.push(level+' '+text) })
const total = 22765432109
const raw = ["WARNING: setlocale('en_US.UTF-8') failed, using locale: 'C'. International characters may not work.",
  "Redirecting stderr to '/home/steam/Steam/logs/stderr.txt'",'[  0%] Checking for available updates...',
  '[  0%] Downloading update (0 of 60,012 KB)...','[ 50%] Downloading update (30,000 of 60,012 KB)...','[----] Verifying installation...',
  'Steam Console Client (c) Valve Corporation - version 1700000000',"-- type 'quit' to exit --",'Loading Steam API...\x1b[0mOK','',
  'Connecting anonymously to Steam Public...OK','Waiting for client config...OK','Waiting for user info...OK']
for (let i=0;i<=400;i++) raw.push('\x1b[0m Update state (0x61) downloading, progress: '+(i/4).toFixed(2)+' ('+Math.round(total*i/400)+' / '+total+')')
for (let i=0;i<=50;i++) raw.push(' Update state (0x81) verifying update, progress: '+(i*2).toFixed(2)+' ('+Math.round(total*i/50)+' / '+total+')')
raw.push(' Update state (0x101) committing, progress: 0.00 (0 / 0)',"Success! App '3809400' fully installed.")
const feed = splitter(steam.line)
feed.push(raw.join('\r\n').slice(0,900)); feed.push(raw.join('\r\n').slice(900)+'\n'); feed.end()
steam.end(0)
assert.equal(out.filter(l=>/Downloading  /.test(l)).length,11)
assert.equal(out.filter(l=>/Verifying {4}[━┄]/.test(l)).length,11)
assert.equal(out.filter(l=>/download tool/.test(l)).length,1)
// The committing phase jumps from 0 to 100 % and is not shown.
assert(out.every(l=>!/Finalizing|committing/i.test(l)))
assert.equal(out.length,24)
assert.equal(out[1],'info Downloading  ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄   0 %  0.0 GiB of 21.2 GiB')
assert(out.includes('info Downloading  ━━━━━━━━━━┄┄┄┄┄┄┄┄┄┄  50 %  10.6 GiB of 21.2 GiB'))
assert(out.includes('info Downloading  ━━━━━━━━━━━━━━━━━━━━ 100 %  21.2 GiB of 21.2 GiB'))
assert.equal(out.at(-1),'info Download finished. All game files are complete.')
assert(out.every(l=>!/\x1b|setlocale|Redirecting|quit/.test(l)))

// In place. One line per phase, rewritten at each percent and closed at 100 %.
const live = []
const inPlace = steamFilter((level,text,replace)=>live.push((replace?'R ':'N ')+text),'install',true)
raw.forEach(inPlace.line)
inPlace.end(0)
assert.deepEqual(live.filter(l=>l.startsWith('N ')).map(l=>l.split(' ')[1]),['Updating','Downloading','Verifying','Download'])
assert(live.every(l=>!/Finalizing/.test(l)))
// A bar is full only at 100 %.
const nearly = []
steamFilter((level,text)=>nearly.push(text)).line(' Update state (0x61) downloading, progress: 97.50 (975 / 1000)')
assert.match(nearly[0],/^Downloading  ━{19}┄  97 %/)
assert.equal(live.filter(l=>/^R Downloading/.test(l)).length,101)
assert.match(live.filter(l=>/Downloading/.test(l)).at(-1),/100 %  21\.2 GiB of 21\.2 GiB$/)
assert.match(live.filter(l=>/Verifying/.test(l)).at(-1),/^R Verifying +━{20} 100 %/)
// "Missing configuration" right after the tool update asks for another run, silently.
const early = []
const notReady = steamFilter((level,text)=>early.push(level+' '+text))
notReady.line("ERROR! Failed to install app '3809400' (Missing configuration)")
assert(notReady.retry() && early.length===0)
notReady.end(8)
assert.equal(early.length,1)
assert.match(early.at(-1),/^error Steam was still not ready/)
assert(!steam.retry())

// A failure says what happened and what to do, once.
const failed = []
const broken = steamFilter((level,text)=>failed.push(level+' '+text))
broken.line("Error! App '3809400' state is 0x202 after update job.")
broken.end(8)
assert.equal(failed.length,3)
assert(failed.every(l=>l.startsWith('error ')) && /Free about 25 GiB/.test(failed[1]))
const silent = []
const cut = steamFilter((level,text)=>silent.push(text))
cut.line('Something unexpected happened'); cut.end(5)
assert(silent.some(l=>l.includes('> Something unexpected happened')) && /start the container again/.test(silent.at(-1)))
// A failed version check stays quiet here. The caller reports it as a warning.
const check = []
steamFilter((level,text)=>check.push(text),'check').end(1)
assert.equal(check.length,0)

// Game output. Events keeps a handful of reworded lines.
const game = []
let time = 0
const events = gameFilter((stage,level,text)=>game.push(stage+' '+level+' '+text),'events',()=>time)
const lines = ["wine: created the configuration directory '/home/steam/.wine'",
  'LogPakFile: Display: Mounted Pak file',"LogOnline: Warning: EOS: Unable to Login() user (0) due to missing auth parameters",
  'LogCrOnlineSessionSubsystem: Display: UCrSessionSubsystem::OnCreateSessionComplete GameSession 1',
  'LogCrOnlineSessionSubsystem: Display: UCrSessionSubsystem::OnStartSessionComplete GameSession bWasSuccessful: 1',
  'LogCrOnlineSessionSubsystem: Display: UCrSessionSubsystem::OnUpdateSessionComplete GameSession bWasSuccessful: 1',
  'LogCrOnlineSessionSubsystem: Display: UCrSessionSubsystem::OnUpdateSessionComplete GameSession bWasSuccessful: 1',
  'LogTemp: Error: UCrIvySubsystem::FindIvyByGuid missing object with Guid 0123456789ABCDEF',
  'LogNet: Warning: UNetConnection::Tick: Connection TIMED OUT. Closing connection. RemoteAddr: 203.0.113.7:50000',
  'LogNet: Warning: UNetConnection::Tick: Connection TIMED OUT. Closing connection. RemoteAddr: 203.0.113.7:50000',
  'X connection to :99 broken (explicit kill or server shutdown).']
lines.forEach(events)
const quiet = []
const noticeFree = gameFilter((stage,level,text)=>quiet.push(text),'full')
;["[2026/12/13 12:08:46:9118] NOTICE: Creating Vhost 'default' port 30020, 1 protocols, IPv6 off",'LogInit: Display: kept'].forEach(noticeFree)
assert.deepEqual(quiet,['LogInit: Display: kept'])
assert.deepEqual(game.map(l=>l.split(' ').slice(0,2).join(' ')),['Launch info','EOS good','Game warn'])
assert(game.every(l=>!/203\.0\.113|Guid|:99/.test(l)))
events('LogCrOnlineSessionSubsystem: Display: UCrSessionSubsystem::OnStartSessionComplete GameSession bWasSuccessful: 0')
events('LogWindows: Error: Fatal error!')
assert.equal(game.length,5)
assert(game[3].startsWith('EOS error') && game[4].startsWith('Game error'))
// The start of the game ends with the second session update after the publication, signalled once.
const ends = []
const ender = gameFilter(()=>{},'events',()=>0,()=>ends.push('online'),()=>ends.push('settled'))
const update = 'LogCrOnlineSessionSubsystem: Display: UCrSessionSubsystem::OnUpdateSessionComplete GameSession bWasSuccessful: 1'
ender(update); ender(update)
assert.deepEqual(ends,[])
ender('LogCrOnlineSessionSubsystem: Display: UCrSessionSubsystem::OnStartSessionComplete GameSession bWasSuccessful: 1')
ender(update)
assert.deepEqual(ends,['online'])
ender(update); ender(update)
assert.deepEqual(ends,['online','settled'])
const everything = []
const full = gameFilter((stage,level,text)=>everything.push(stage+' '+text),'full',()=>0)
lines.forEach(full)
assert.equal(everything.filter(l=>l.startsWith('Game LogPakFile')).length,1)
assert(everything.every(l=>!l.includes(':99')))

// Online block. Large, green, with the address players need.
const block = onlineBlock({address:'203.0.113.7',world:'MyWorld',now:at},{})
assert.equal(block.split('\n').length,10)
assert(block.includes('SERVER ONLINE') && block.includes('Address     203.0.113.7:7777') && block.includes('Password    required') && block.includes('World       MyWorld'))
assert(block.split('\n').filter(Boolean).every(l=>l.startsWith('\x1b[1;32m') && l.endsWith('\x1b[0m')))
assert(onlineBlock({address:'203.0.113.7',world:'W',now:at},{GAME_PORT:'7790'}).includes('203.0.113.7:7790'))
assert.match(onlineBlock({address:null,world:'W',now:at},{LOG_STYLE:'Plain',PUBLIC_ADDRESS:'Hide'}),/^[\x0a\x20-\x7e]+$/)
assert(/Password    required/.test(block) && /Password    none . leave it empty in the game, anyone who knows the address can join/.test(onlineBlock({address:null,password:false,now:at},{})))
assert.match(onlineBlock({address:null,password:false,now:at},{LOG_STYLE:'Plain'}),/^[\x0a\x20-\x7e]+$/)
// Started but not open yet: a yellow block, a countdown, then the green block.
const held = holdBlock({world:'MyWorld',until:at},{})
assert(/SERVER STARTED . not open to players yet/.test(held) && /Open at     \d{4}-\d\d-\d\d \d\d:\d\d:\d\d/.test(held) && /several servers/.test(held))
assert(held.split('\n').filter(Boolean).every(row => row.startsWith('\x1b[1;33m') && row.endsWith('\x1b[0m')))
assert.match(holdBlock({world:'W',until:at},{LOG_STYLE:'plain'}),/^[\x0a\x20-\x7e]+$/)
assert.deepEqual([180,61,60,59,5].map(waitText),['3 min 00 s','1 min 01 s','1 min 00 s','59 s','5 s'])
const captured = []
const realWrite = process.stderr.write
const capture = async run => { captured.length = 0; process.stderr.write = text => { captured.push(String(text)); return true }; try { await run() } finally { process.stderr.write = realWrite } }
process.env.SR_LOG_MARK = require('node:path').join(require('node:os').tmpdir(),'sr-log-mark-test-'+process.pid)
const held2 = (async () => {
  // A rewritable line replaces itself, until any other line is written after it.
  await capture(() => { put('a',true); put('b',true); put('other'); put('c',true); put('d',true) })
  assert.deepEqual(captured,['a\n','\x1b[1A\x1b[2Kb\n','other\n','c\n','\x1b[1A\x1b[2Kd\n'])
  // In place: one line per second, each replacing the last.
  let t = 0
  const clockAt = () => t
  await capture(async () => { put('before'); const run = countdown(3000,{}, {now:clockAt,tick:2}); for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r,25)); t += 1000 } await run })
  const lines = captured.slice(1)
  assert.equal(lines.length,3)
  assert(/Players can join in 3 s/.test(lines[0]) && !lines[0].startsWith('\x1b[1A') && lines[1].startsWith('\x1b[1A\x1b[2K') && /join in 1 s/.test(lines[2]))
  // The bar shows the time left: full at the start, never empty before the end.
  assert.match(clean(lines[0]).trimEnd(),/━{20}$/)
  assert.match(clean(lines[1]).trimEnd(),/ ━{14}┄{6}$/)
  assert.match(clean(lines[2]).trimEnd(),/ ━{7}┄{13}$/)
  // Plain style: no terminal code, a line at the start then every thirty seconds.
  t = 0
  await capture(async () => { const run = countdown(65000,{LOG_STYLE:'plain'},{now:clockAt,tick:1}); for (let i = 0; i < 70; i++) { await new Promise(r => setTimeout(r,3)); t += 1000 } await run })
  assert.deepEqual(captured.map(l => /join in ([^#.]*s)/.exec(l)[1].trim()),['1 min 05 s','1 min 00 s','30 s'])
  assert(captured.every(l => /^[\x0a\x20-\x7e]+$/.test(l)))
  // The whole announcement: held, counted down, then online. Without a wait, online at once.
  t = 0
  await capture(async () => { const run = announce({SR_OPEN_AT:'2',PUBLIC_ADDRESS:'Hide'},null,{now:clockAt,tick:2}); for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r,25)); t += 1000 } await run })
  assert(/SERVER STARTED/.test(captured[0]) && /SERVER ONLINE/.test(captured.at(-1)) && captured.length >= 3)
  // The green block takes the place of the last countdown line, one blank line under the yellow block.
  assert(captured.at(-1).startsWith('\x1b[1A\x1b[2K') && clean(captured.at(-1)).startsWith('  ═'))
  assert(captured[0].endsWith('\n\n') && /join in/.test(captured.at(-2)))
  // Plain style: the countdown lines stay and the block comes under them.
  t = 0
  await capture(async () => { const run = announce({SR_OPEN_AT:'2',PUBLIC_ADDRESS:'Hide',LOG_STYLE:'plain'},null,{now:clockAt,tick:2}); for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r,25)); t += 1000 } await run })
  assert(/SERVER ONLINE/.test(captured.at(-1)) && captured.at(-1).startsWith('\n') && captured.every(l => !l.includes('\x1b')))
  // Both blocks wait for the game to finish starting, before anything is printed.
  t = 0
  const order = []
  await capture(async () => { const run = announce({SR_OPEN_AT:'2',PUBLIC_ADDRESS:'Hide'},null,{now:clockAt,tick:2,ready:async () => { order.push('ready:'+captured.length) }}); for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r,25)); t += 1000 } await run })
  assert.deepEqual(order,['ready:0'])
  order.length = 0
  await capture(() => announce({PUBLIC_ADDRESS:'Hide'},null,{now:clockAt,ready:async () => { order.push('ready:'+captured.length) }}))
  assert.deepEqual(order,['ready:0'])
  assert(captured.length === 1 && /SERVER ONLINE/.test(captured[0]))
  await capture(() => announce({PUBLIC_ADDRESS:'Hide'},null,{now:clockAt}))
  assert(captured.length === 1 && /SERVER ONLINE/.test(captured[0]) && captured[0].startsWith('\n'))
  // A stop requested during the countdown ends it, and the server is never announced as open.
  t = 0
  let closing = false
  await capture(async () => { const run = announce({SR_OPEN_AT:'5',PUBLIC_ADDRESS:'Hide'},null,{now:clockAt,tick:2,closing:() => closing}); for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r,25)); t += 1000; if (i === 1) closing = true } await run })
  assert(/SERVER STARTED/.test(captured[0]) && captured.length >= 2 && captured.length <= 3)
  assert(captured.every(l => !/SERVER ONLINE/.test(l)) && captured.slice(1).every(l => /join in [45] s/.test(l)))
  // Requested before the game fell silent: neither block.
  t = 0
  await capture(() => announce({SR_OPEN_AT:'5',PUBLIC_ADDRESS:'Hide'},null,{now:clockAt,ready:async () => {},closing:() => true}))
  assert.equal(captured.length,0)
  await capture(() => announce({PUBLIC_ADDRESS:'Hide'},null,{now:clockAt,closing:() => true}))
  assert.equal(captured.length,0)
  require('node:fs').rmSync(process.env.SR_LOG_MARK,{force:true})
})()
assert(!/lookup failed/.test(onlineBlock({address:null,now:at},{PUBLIC_ADDRESS:'Hide'})) && /lookup failed/.test(onlineBlock({address:null,now:at},{})))

// Start summary, read from a game directory.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'sr-log-'))
try {
  fs.mkdirSync(path.join(tmp,'steamapps'))
  fs.writeFileSync(path.join(tmp,'steamapps/appmanifest_3809400.acf'),'"AppState" { "appid" "3809400" "buildid" "27247824" }')
  fs.writeFileSync(path.join(tmp,'DSSettings.txt'),JSON.stringify({SessionName:'MyWorld',SaveGameInterval:'900'}))
  const rows = summary('load',{BACKUP_COUNT:'7',PLAYER_PASSWORD:secret},tmp)
  assert(rows.includes('Game build     27247824') && rows.includes('World          MyWorld · loading the existing save'))
  const otherWorld = path.join(tmp,'StarRupture','Saved','SaveGames','AnotherWorld')
  fs.mkdirSync(otherWorld,{recursive:true})
  fs.writeFileSync(path.join(otherWorld,'AutoSave0.sav'),'save')
  assert(summary('load',{},tmp).some(r=>/^Other worlds\s+AnotherWorld \(in the Web interface, open Administration and select Use next to the world\)$/.test(r)))
  assert(rows.includes('Game autosave  every 15 min while players are online (requested)'))
  assert(summary('load',{},path.join(tmp,'missing')).includes('Game autosave  unknown'))
  assert(rows.some(r=>/^Game autosave  every 15 min/.test(r)) &&rows.some(r=>/up to 7 recent copies, about 15 min apart, plus one per day for 7 days/.test(r)))
  assert(summary('load',{BACKUP_DAYS:'0'},tmp).includes('Save archives  up to 5 recent copies, about 15 min apart') && summary('load',{BACKUP_DAYS:'1'},tmp).some(r=>/for 1 day$/.test(r)))
  assert(rows.every(r=>!r.includes(secret)))
  assert(rows.includes('Game update    No update (Steam is not contacted at startup)') && rows.every(r=>!/^Game output/.test(r)))
  assert(summary('load',{STEAM_MODE:'Verify files'},tmp).some(r=>/^Game update    Verify files/.test(r)))
  assert(summary('load',{STEAM_MODE:'Validate'},tmp).some(r=>/^Game update    Verify files/.test(r)))
  assert(summary('create',{},path.join(tmp,'missing')).includes('Game build     unknown'))
  assert(summary('load',{},tmp).some(r=>/^Save on stop   on /.test(r)) && summary('load',{SAVE_ON_STOP:'Off'},tmp).some(r=>/^Save on stop   off /.test(r)))
  assert(summary('load',{},tmp).some(r=>/^Save if empty  on /.test(r)) && summary('load',{SAVE_ON_EMPTY:'Off'},tmp).includes('Save if empty  off'))
  assert(summary('load',{SAVE_ON_STOP:'Off'},tmp).some(r=>/^Save if empty  on /.test(r)))
  assert.match(format('Players','info','A player joined · 1 online',new Date(2026,11,13,12,0,0),{}),/\| Players \| A player joined · 1 online$/)
  assert.equal(format('Players','note','Noted',new Date(2026,11,13,12,0,0),{}),'\x1b[35m2026-12-13 12:00:00 | Players | Noted\x1b[0m')
  assert.equal(format('Players','note','Noted',new Date(2026,11,13,12,0,0),{LOG_STYLE:'plain'}),'2026-12-13 12:00:00 | Players | Noted')
  assert(summary('load',{JOIN_PASSWORD:'None'},tmp).some(r=>/^Join password  none/.test(r)) && summary('load',{},tmp).every(r=>!/^Join password/.test(r)))
  fs.writeFileSync(path.join(tmp,'DSSettings.txt'),JSON.stringify({SessionName:'MyWorld',SaveGameInterval:'900'}))

  // The command line used by the shell scripts, and the SteamCMD wrapper.
  const cli = (...args)=>spawnSync(process.execPath,[path.join(__dirname,'..','..','supervisor','log.cjs'),...args],{encoding:'utf8',cwd:tmp})
  const said = cli('say','EOS','warn','Two','words')
  assert.equal(said.stdout,'')
  assert.match(clean(said.stderr),/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d \| EOS     \| WARNING · Two words\n$/)
  assert.equal(cli('banner').stdout,'')
  assert.equal(cli('unknown').status,2)
  const fake = "process.stdout.write('visible to the caller\\n');process.stderr.write(' Update state (0x61) downloading, progress: 42.00 (42 / 100)\\n');process.exit(7)"
  const run = cli('steam','install','--',process.execPath,'-e',fake)
  assert.equal(run.status,7)
  assert.equal(run.stdout,'')
  assert.match(run.stderr,/Downloading  ━━━━━━━━┄+  42 %/)
  const twice = "const fs=require('fs');if(fs.existsSync('second')){process.stdout.write(\"Success! App '3809400' fully installed.\\n\")}else{fs.writeFileSync('second','');process.stdout.write(\"ERROR! Failed to install app '3809400' (Missing configuration)\\n\");process.exit(8)}"
  const retried = cli('steam','install','--',process.execPath,'-e',twice)
  assert.equal(retried.status,0)
  assert.match(retried.stderr,/Download finished/)
  assert.doesNotMatch(retried.stderr,/Trying again|not ready|WARNING|ERROR/)
  assert.match(run.stderr,/ERROR · SteamCMD stopped before finishing \(code 7\)/)
  assert(run.stderr.split('\n').filter(Boolean).every(l=>shape.test(clean(l))))
  const info = cli('steam','check','--',process.execPath,'-e',fake)
  assert.equal(info.stdout,'visible to the caller\n')
  assert.equal(info.status,7)
  assert(!/ERROR/.test(info.stderr))
  const answers = [Promise.reject(Error('offline')),'<html>no</html>',' 203.0.113.7\n']
  const asked = []
  publicAddress(url=>{asked.push(url); return answers.shift()}).then(ip=>{ assert.equal(ip,'203.0.113.7'); assert.equal(asked.length,3); assert(asked.every(u=>u.startsWith('https://'))) })
  publicAddress(()=>'999.1.1.1').then(ip=>assert.equal(ip,null))
  const pipe = GAME_LOG=>spawnSync(process.execPath,[path.join(__dirname,'..','..','supervisor','log.cjs'),'game'],{encoding:'utf8',input:lines.join('\r\n')+'\r\n',cwd:tmp,env:{...process.env,GAME_LOG,PUBLIC_ADDRESS:'Hide'}}).stderr.split('\n').filter(Boolean)
  assert.equal(pipe('Events').length,2+7)
  // By default every game line stays visible, live, plus the three reworded events.
  const shown = pipe('')
  assert.equal(shown.length,lines.length-1+2+7)
  assert(shown.some(l=>/\| Game    \| LogPakFile: Display: Mounted Pak file$/.test(l)))
  assert(shown.some(l=>l.startsWith('\x1b[1;32m') && /SERVER ONLINE/.test(l)) && shown.some(l=>/World       MyWorld/.test(l)))
  // With the stop mark of launch.sh present, the game lines still pass, the online block does not.
  const mark = path.join(tmp,'stopping')
  fs.writeFileSync(mark,'')
  const closed = spawnSync(process.execPath,[path.join(__dirname,'..','..','supervisor','log.cjs'),'game'],{encoding:'utf8',input:lines.join('\r\n')+'\r\n',cwd:tmp,env:{...process.env,PUBLIC_ADDRESS:'Hide',SR_STOP_MARK:mark}}).stderr.split('\n').filter(Boolean)
  assert.equal(closed.length,lines.length-1+2)
  assert(closed.every(l=>!/SERVER ONLINE|SERVER STARTED/.test(l)))
  // Game output that ends before the game has finished starting: no online block, and no wait.
  const cut = lines.slice(0,lines.indexOf(update)+1)
  const began = Date.now()
  const early = spawnSync(process.execPath,[path.join(__dirname,'..','..','supervisor','log.cjs'),'game'],{encoding:'utf8',input:cut.join('\r\n')+'\r\n',cwd:tmp,env:{...process.env,PUBLIC_ADDRESS:'Hide'}}).stderr.split('\n').filter(Boolean)
  assert(Date.now()-began < 10000)
  assert(early.length === cut.length+1 && early.every(l=>!/SERVER ONLINE/.test(l)))
  console.log('PASS: line format, banner, secrets, SteamCMD progress and failures, game events, summary and command line')
} finally {
  fs.rmSync(tmp,{recursive:true,force:true})
}
