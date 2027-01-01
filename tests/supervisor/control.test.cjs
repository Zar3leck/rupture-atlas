'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const {listeners,state,save,saveIfNeeded,guard,savePair,players,tracker,watch} = require('../../supervisor/control.cjs')

const head = '  sl  local_address rem_address   st tx_queue\n'
const row = (address,port,st) => '   0: '+address+':'+port.toString(16).toUpperCase().padStart(4,'0')+' 00000000:0000 '+st+' 00000000:00000000\n'
const proc = (v4,v6 = '') => file => file.endsWith('tcp6') ? head+v6 : head+v4
;(async () => {
  // Reading /proc. Only LISTEN rows count, IPv4 and IPv6, loopback or not.
  assert.deepEqual(listeners(proc(row('0100007F',7777,'0A')+row('020011AC',40036,'01'))),[{port:7777,local:true}])
  assert.deepEqual(listeners(proc(row('00000000',7777,'0A'))),[{port:7777,local:false}])
  assert.deepEqual(listeners(proc('',row('00000000000000000000000001000000',7777,'0A'))),[{port:7777,local:true}])
  assert.deepEqual(listeners(() => { throw Error('no proc') }),[])
  const {port} = require('../../supervisor/control.cjs')
  assert.deepEqual([port({}), port({GAME_PORT:'7790'})], [7777, 7790], 'the service follows the port of the game')
  assert.equal(state(proc(row('0100007F',7790,'0A')+row('00000000',8780,'0A')),{GAME_PORT:'7790'}),'local')
  const env = {SR_CONTROL_PORT:'7777'}
  assert.equal(state(proc(''),env),'absent')
  assert.equal(state(proc(row('0100007F',30020,'0A')),env),'absent')
  assert.equal(state(proc(row('0100007F',7777,'0A')+row('0100007F',30020,'0A')),env),'local')
  // One listener beyond the container is enough to refuse everything, whatever its port.
  assert.equal(state(proc(row('0100007F',7777,'0A')+row('00000000',30020,'0A')),env),'exposed')
  assert.equal(state(proc(row('0100007F',7777,'0A'),row('00000000000000000000000000000000',7777,'0A')),env),'exposed')
  assert.equal(state(proc(row('020011AC',7777,'0A')),env),'exposed')
  // The Web interface listens on its own port beyond 127.0.0.1, and only there.
  const web = {SR_CONTROL_PORT:'7777',WEB_PORT:'8780'}
  assert.equal(state(proc(row('0100007F',7777,'0A')+row('00000000',8780,'0A')),web),'local')
  assert.equal(state(proc(row('0100007F',7777,'0A')+row('00000000',8780,'0A')),{SR_CONTROL_PORT:'7777'}),'local')
  assert.equal(state(proc(row('0100007F',7777,'0A')+row('00000000',8781,'0A')),web),'exposed')
  // Never the port of the control service itself, whatever WEB_PORT says.
  assert.equal(state(proc(row('00000000',7777,'0A')),{SR_CONTROL_PORT:'7777',WEB_PORT:'7777'}),'exposed')

  // The wait ends as soon as the service shows up, safe or not, or at the time limit.
  let turn = 0
  const later = text => file => (file.endsWith('tcp6') ? head : head+(++turn > 2 ? text : ''))
  assert.equal(await guard({wait:2000,pause:10,env,read:later(row('0100007F',7777,'0A'))}),'local')
  turn = 0
  assert.equal(await guard({wait:2000,pause:10,env,read:later(row('00000000',7777,'0A'))}),'exposed')
  assert.equal(await guard({wait:50,pause:10,env,read:proc('')}),'absent')

  // A stand-in for the game. It resolves the save service, then writes the pair a moment after SaveGame.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'sr-control-'))
  fs.writeFileSync(dir+'/DSSettings.txt',JSON.stringify({SessionName:'MyWorld',SaveGameName:'AutoSave0.sav'}))
  const [sav,met] = savePair(dir)
  assert(sav.endsWith('/StarRupture/Saved/SaveGames/MyWorld/AutoSave0.sav') && met.endsWith('/AutoSave0.met'))
  fs.mkdirSync(path.dirname(sav),{recursive:true})
  fs.writeFileSync(sav,'old'); fs.writeFileSync(met,'old')
  const past = new Date(Date.now()-60000)
  fs.utimesSync(sav,past,past); fs.utimesSync(met,past,past)
  const seen = []
  let mode = 'write', online = 0, unready = 0, saveServicePending = 0
  const game = http.createServer((request,response) => {
    let body = ''
    request.on('data',chunk => body += chunk).on('end',() => {
      const ask = JSON.parse(body)
      seen.push(request.method+' '+request.url+' '+ask.functionName)
      if (mode === 'refuse') { response.statusCode = 400; return response.end('{}') }
      if (request.url === '/remote/object/property') {
        assert.deepEqual([ask.objectPath,ask.propertyName,ask.access],['/Game/Map.Map:PersistentLevel.GS_3','PlayerArray','READ_ACCESS'])
        return response.end(JSON.stringify({PlayerArray:Array(online).fill('/Game/Map.Map:PersistentLevel.PlayerState')}))
      }
      if (ask.functionName === 'GetGameState') {
        const ReturnValue = unready > 0 ? 'None' : '/Game/Map.Map:PersistentLevel.GS_3'
        if (unready > 0) unready--
        return response.end(JSON.stringify({ReturnValue}))
      }
      if (ask.functionName === 'GetGameInstanceSubsystem') {
        assert.equal(ask.parameters.Class,'/Script/Chimera.CrSaveSubsystem')
        const ReturnValue = mode === 'missing' || saveServicePending > 0 ? '' : '/Engine/Transient.GameEngine_7:CrGameInstance_8.CrSaveSubsystem_9'
        if (saveServicePending > 0) saveServicePending--
        return response.end(JSON.stringify({ReturnValue}))
      }
      assert.equal(ask.objectPath,'/Engine/Transient.GameEngine_7:CrGameInstance_8.CrSaveSubsystem_9')
      if (mode === 'write') setTimeout(() => { fs.writeFileSync(sav,'new'); setTimeout(() => fs.writeFileSync(met,'new'),100) },150)
      response.end('{}')
    })
  })
  await new Promise(done => game.listen(0,'127.0.0.1',done))
  const live = {SR_CONTROL_PORT:String(game.address().port)}
  const local = proc(row('0100007F',game.address().port,'0A'))
  try {
    assert.equal(await save({dir,env:live,read:local,wait:5000}),sav)
    assert.equal(fs.readFileSync(sav,'utf8')+fs.readFileSync(met,'utf8'),'newnew')
    assert.deepEqual(seen,['PUT /remote/object/call GetGameInstanceSubsystem','PUT /remote/object/call SaveGame'])
    // Never used when it is exposed or absent, and no request leaves.
    seen.length = 0
    await assert.rejects(save({dir,env:live,read:proc(row('00000000',game.address().port,'0A'))}),/not available/)
    await assert.rejects(save({dir,env:live,read:proc('')}),/not available/)
    assert.equal(seen.length,0)
    // The game answers but writes nothing, refuses, or has no save service.
    mode = 'silent'
    await assert.rejects(save({dir,env:live,read:local,wait:400}),/wrote no save in time/)
    mode = 'missing'
    await assert.rejects(save({dir,env:live,read:local,wait:400}),/no save service/)
    mode = 'refuse'
    await assert.rejects(save({dir,env:live,read:local,wait:400}),/refused the request \(400\)/)

    // Player count, then the decisions drawn from successive counts.
    mode = 'write'; online = 2
    assert.equal(await players(live),2)
    const t = tracker(1000)
    ;(({events,save})=>assert.deepEqual({events,save},{events:[],save:false}))(t.step(0,0))
    ;(({events,save})=>assert.deepEqual({events,save},{events:['A player joined · 1 online'],save:false}))(t.step(1,10))
    ;(({events,save})=>assert.deepEqual({events,save},{events:['2 players joined · 3 online'],save:false}))(t.step(3,20))
    ;(({events,save})=>assert.deepEqual({events,save},{events:['A player left · 2 online'],save:false}))(t.step(2,30))
    ;(({events,save})=>assert.deepEqual({events,save},{events:['2 players left · 0 online'],save:true}))(t.step(0,40))
    t.saved(40)
    ;(({events,save})=>assert.deepEqual({events,save},{events:[],save:false}))(t.step(0,50))
    // A second departure too close to the last such save waits for the gap, unless someone joins.
    t.step(1,100)
    assert.equal(t.step(0,200).save,false)
    assert.equal(t.step(0,900).save,false)
    assert.equal(t.step(0,1040).save,true)
    t.saved(1040)
    t.step(1,1100); t.step(0,1200)
    assert.equal(t.step(1,1300).save,false)
    assert.equal(t.step(1,5000).save,false)
    // The game saved by itself at a departure: nothing stays owed, even after the gap.
    t.step(1,6000)
    assert.equal(t.step(0,6100).emptied,true)
    t.settled()
    assert.equal(t.step(0,9000).save,false)
    // A server that starts empty never triggers a save by itself.
    const idle = tracker(0)
    assert.equal(idle.step(0,0).save || idle.step(0,10).save,false)

    // The watch loop against the stand-in: join, leave, save, then a save that fails.
    const told = []
    const sequence = [0,1,1,0,0,1,0]
    let turnAt = 0, clockAt = 0
    const feed = file => { if (!file.endsWith('tcp6')) online = sequence[Math.min(turnAt++,sequence.length-1)]; return local(file) }
    fs.writeFileSync(sav,'old'); fs.utimesSync(sav,past,past); fs.utimesSync(met,past,past)
    await watch({env:live,read:feed,dir,pause:5,gap:0,fresh:0,rounds:4,now:() => clockAt += 1000,report:(level,text) => told.push(level+' '+text)})
    assert.deepEqual(told,['info A player joined · 1 online','info A player left · 0 online','info The last player left. Asking the game to save.','good Game saved after the last player left.'])
    assert.equal(fs.readFileSync(sav,'utf8'),'new')
    // The game has just saved by itself: nothing more is asked.
    told.length = 0; seen.length = 0; turnAt = 5
    await watch({env:live,read:feed,dir,pause:5,gap:0,rounds:2,now:() => clockAt += 1000,report:(level,text) => told.push(level+' '+text)})
    assert.deepEqual(told,['info A player left · 0 online','note The last player left. The game has just saved, no extra save is needed.'])
    assert(!seen.some(line => /SaveGame/.test(line)))
    fs.utimesSync(sav,past,past); fs.utimesSync(met,past,past)
    told.length = 0; mode = 'silent'; turnAt = 5
    await watch({env:live,read:feed,dir,wait:600,pause:5,gap:0,rounds:3,now:() => clockAt += 1000,report:(level,text) => told.push(level+' '+text)})
    assert(told.some(line => /^warn The game did not save after the last player left/.test(line)))
    // Nothing is asked while the service is exposed or absent.
    seen.length = 0
    await watch({env:live,read:proc(row('00000000',game.address().port,'0A')),dir,pause:5,rounds:2,report:() => assert.fail('no report expected')})
    assert.equal(seen.length,0)

    // A watch and a stop are separate processes. The stop uses the shared observation
    // even if the optional extra save after the last departure is switched off.
    const presence = path.join(dir,'presence')
    const observe = overrides => watch({env:{...live,SAVE_ON_EMPTY:'Off'},read:local,dir,presence,
      pause:5,rounds:1,report:() => {},...overrides})
    const stopLog = []
    const stop = overrides => saveIfNeeded({env:live,read:local,dir,presence,wait:10000,
      report:(level,message) => stopLog.push([level,message]),...overrides})
    const requests = () => seen.filter(line => line.endsWith(' SaveGame')).length
    const setTimes = (saveTime,metaTime = saveTime) => {
      fs.utimesSync(sav,saveTime,saveTime)
      fs.utimesSync(met,metaTime,metaTime)
    }
    mode = 'write'; online = 0; seen.length = 0
    setTimes(past)
    const beforeIdleStop = [sav,met].map(file => fs.statSync(file).mtimeMs)
    await observe()
    assert.equal(await stop(),'skipped')
    assert.match(stopLog.at(-1)[1],/last game save at \d\d:\d\d/)
    assert.equal(requests(),0)
    assert.deepEqual([sav,met].map(file => fs.statSync(file).mtimeMs),beforeIdleStop)

    // The pair is missing on a new world, and no player has joined it yet.
    fs.unlinkSync(sav); fs.unlinkSync(met)
    assert.equal(await stop(),'skipped')
    assert.match(stopLog.at(-1)[1],/No player activity in this world yet/)
    assert.equal(requests(),0)
    // A player joining between observations is caught by the final count.
    online = 1
    assert.equal(await stop(),'saved')
    assert.equal(requests(),1)

    // Players were seen after the save, but have already left when stop checks.
    setTimes(past)
    const observeAt = Date.now()-5000
    await observe({now:() => observeAt})
    online = 0; seen.length = 0
    assert.equal(await stop(),'saved')
    assert.equal(requests(),1)
    // A saved .sav without a matching recent .met still needs a save.
    setTimes(new Date(observeAt+1000),past)
    assert.equal(await stop(),'saved')
    assert.equal(requests(),2)
    // A complete save at a player's departure covers the observed activity.
    setTimes(new Date(observeAt+1000))
    assert.equal(await stop(),'skipped')
    assert.equal(requests(),2)

    // A read failure after an idle observation is treated conservatively,
    // even if the player count reads zero again after the gap.
    let poll = 0
    const intermittent = file => {
      if (file.endsWith('tcp6')) return local(file)
      return ++poll === 2 ? head : local(file)
    }
    setTimes(past)
    await observe({read:intermittent,rounds:3})
    assert.equal(await stop(),'saved')
    assert.equal(requests(),3)
    await observe({now:() => Date.now()-31000})
    assert.equal(await stop(),'saved') // Stale watch
    assert.equal(requests(),4)
    fs.writeFileSync(presence,'{')
    assert.equal(await stop(),'saved') // Unreadable state
    assert.equal(requests(),5)
    fs.unlinkSync(presence)
    assert.equal(await stop(),'saved') // A new launch has no observation yet
    assert.equal(requests(),6)

    // A new world saves after it answers, even with no players and with SAVE_ON_EMPTY off.
    fs.unlinkSync(sav); fs.unlinkSync(met)
    seen.length = 0; unready = 1
    await observe({initialSave:true})
    assert.equal(requests(),0,'no save before the world answers')
    saveServicePending = 1
    await observe({initialSave:true,rounds:3})
    assert.equal(requests(),1,'one request produces the first complete pair')
    assert.equal(fs.readFileSync(sav,'utf8')+fs.readFileSync(met,'utf8'),'newnew')
    await observe({initialSave:true})
    assert.equal(await stop({initialSave:true}),'skipped')
    assert.equal(requests(),1,'a complete pair does not cause a second save')

    // A stop after loading, before the watch gets to the save, still keeps the world.
    fs.unlinkSync(sav); fs.unlinkSync(met)
    await observe()
    unready = 1
    await assert.rejects(stop({initialSave:true}),/game state is not ready/)
    assert.equal(requests(),1)
    assert.equal(await stop({initialSave:true}),'saved')
    assert.equal(requests(),2)
  } finally {
    game.close()
    fs.rmSync(dir,{recursive:true,force:true})
  }
  console.log('PASS: listening addresses, exposure refusal, wait for the service, save request and its failures, player count and save after the last departure')
})().catch(error => { console.error(error); process.exit(1) })
