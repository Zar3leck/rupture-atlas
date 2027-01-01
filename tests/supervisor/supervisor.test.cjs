'use strict'
// Tests of the supervisor without the game: launch.sh and the Web interface are
// replaced by fake processes. Run with: node tests/run.cjs supervisor.test
const assert = require('node:assert/strict')
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')
const zlib = require('node:zlib')
const net = require('node:net')
const {EventEmitter} = require('node:events')
const {PassThrough} = require('node:stream')
process.env.SR_SUPERVISOR_SOCKET = process.platform === 'win32'
  ? '\\\\?\\pipe\\sr-supervisor-test-' + process.pid : path.join(os.tmpdir(), 'sr-supervisor-test-' + process.pid + '.sock')
const {createSupervisor, readState} = require('../../supervisor/supervisor.cjs')
const {onlineBlock, holdBlock, settingsBlock, format} = require('../../supervisor/log.cjs')

const tick = () => new Promise(done => setImmediate(done))
function fakeSpawn() {
  const runs = []
  const spawn = (cmd, args, options) => {
    const child = new EventEmitter()
    child.stdout = new PassThrough(); child.stderr = new PassThrough()
    child.signals = []
    child.kill = signal => { child.signals.push(signal); if (child.onKill) child.onKill(signal) }
    child.end = code => { child.emit('exit', code, null) }
    runs.push({cmd, args, env: options.env, child})
    return child
  }
  return {spawn, runs}
}
const quiet = () => {}

const until = async ok => { for (let i = 0; i < 250 && !ok(); i++) await new Promise(done => setTimeout(done, 20)) } // a busy computer takes longer
;(async () => {
  // The markers match the lines this image really prints (log.cjs).
  const plain = {LOG_STYLE: 'Plain'}
  assert.deepEqual(readState(format('Launch', 'info', 'Starting the game server. Loading the world usually takes one to two minutes.', new Date(), plain)), {game: 'loading'})
  assert.deepEqual(readState('\x1b[36m[EOS] The world loads now, and players can join in 180 s, once the previous session has closed\x1b[0m', 1000), {openAt: 181000})
  assert.ok(holdBlock({world: 'W', until: new Date()}, plain).split('\n').some(line => (readState(line) || {}).game === 'waiting'))
  const block = onlineBlock({address: '203.0.113.7', world: 'W', password: true}, plain).split('\n').map(line => readState(line)).filter(Boolean)
  assert.ok(block.some(x => x.address === '203.0.113.7:7777'))
  assert.ok(block.some(x => x.passwordRequired === true))
  assert.ok(onlineBlock({address: null, world: 'W', password: false}, plain).split('\n').map(line => readState(line)).some(x => x && x.passwordRequired === false))
  assert.ok(!onlineBlock({address: null, world: 'W', password: true}, plain).split('\n').map(line => readState(line)).some(x => x && x.address), 'no address when the log does not show one')
  assert.deepEqual(readState(format('Launch', 'info', 'Game build     27247824', new Date(), plain)), {build: '27247824'})
  assert.ok(onlineBlock({address: null, world: 'W', password: true}, plain).split('\n').some(line => (readState(line) || {}).game === 'online'))
  assert.ok(onlineBlock({address: null, world: 'W', password: true}, {}).split('\n').some(line => (readState(line) || {}).game === 'online'))
  // Settings mode: its own block on the start map, never the online block (the game does not list that session).
  const sb = settingsBlock({world: 'W'}, plain)
  assert.ok(!/SERVER ONLINE/.test(sb) && sb.split('\n').some(line => (readState(line) || {}).game === 'online'))
  assert.deepEqual(readState('Stop requested. Asking the game to save before closing.'), {game: 'stopping'})
  assert.equal(readState('Game saved.'), null)

  // A normal run: preparing, loading, online, stop asked, stopped. The output reaches the container log unchanged.
  {
    const f = fakeSpawn(), out = []
    const sup = createSupervisor({env: {SESSION_NAME: 'Base', PATH: '/bin'}, spawnImpl: f.spawn, write: c => out.push(String(c)), say: quiet,
      loadSettings: () => ({env: {SESSION_NAME: 'FromSettings', SAVE_ON_STOP: 'On'}, warnings: ['a warning']})})
    assert.equal(sup.startGame(), true)
    assert.equal(sup.state.game, 'preparing')
    const run = f.runs[0]
    assert.equal(run.cmd, 'bash')
    assert.equal(run.env.SR_SUPERVISED, '1')
    assert.equal(run.env.SESSION_NAME, 'FromSettings', 'the settings of the interface come before the container variables')
    assert.equal(sup.startGame(), false, 'one game at a time')
    run.child.stdout.write('[Launch] Starting the game server. Loading the world usually takes one to two minutes.\n')
    assert.equal(sup.state.game, 'loading')
    run.child.stdout.write(onlineBlock({address: null, world: 'FromSettings', password: true}, plain) + '\n')
    assert.equal(sup.state.game, 'online')
    assert.ok(out.join('').includes('SERVER ONLINE'))
    const status = await sup.handle({cmd: 'status'})
    assert.equal(status.ok, true); assert.equal(status.game, 'online'); assert.equal(status.world, 'FromSettings'); assert.equal(status.port, 7777)
    assert.equal((await sup.handle({cmd: 'port-check', port: 80})).ok, false)
    run.child.onKill = () => { run.child.stdout.write('[Stop] Stop requested. Asking the game to save before closing.\n'); setImmediate(() => run.child.end(0)) }
    const code = await sup.stopGame()
    assert.deepEqual(run.child.signals, ['SIGTERM'])
    assert.equal(code, 0)
    assert.equal(sup.state.game, 'stopped')
    const log = await sup.handle({cmd: 'log', lines: 5})
    assert.ok(log.lines.length <= 5 && log.lines.some(l => /Stop requested/.test(l)))
    assert.ok(!log.lines.some(l => /\x1b/.test(l)), 'colours are removed from the lines kept for the interface')
  }

  // The lines kept for the interface look like the console: a countdown rewritten in place
  // stays one line, each line keeps its colour level, and a line cut between two chunks is whole.
  {
    const f = fakeSpawn()
    const sup = createSupervisor({env: {}, spawnImpl: f.spawn, write: quiet, say: quiet})
    sup.startGame()
    const out = f.runs[0].child.stdout
    out.write('\x1b[1;32m2026-12-14 10:00:00 | EOS     | Session published.\x1b[0m\n')
    out.write('2026-12-14 10:00:01 | EOS     | Players can join in 3 min 00 s\n')
    for (const s of ['59', '58', '57']) out.write('\x1b[1A\x1b[2K2026-12-14 10:00:02 | EOS     | Players can join in 2 min ' + s + ' s\n')
    out.write('\x1b[33m2026-12-14 10:00:03 | Game    | WARNING · A player conn')
    out.write('ection timed out.\x1b[0m\n')
    const log = await sup.handle({cmd: 'log', lines: 10})
    assert.deepEqual(log.lines, ['2026-12-14 10:00:00 | EOS     | Session published.', '2026-12-14 10:00:02 | EOS     | Players can join in 2 min 57 s',
      '2026-12-14 10:00:03 | Game    | WARNING · A player connection timed out.'])
    assert.deepEqual(log.levels, ['good', '', 'warn'])
    f.runs[0].child.onKill = () => setImmediate(() => f.runs[0].child.end(0))
    await sup.shutdown()
  }

  // Restarts: asked for later by hand, or automatic; the soonest wins, the one shown can be cancelled, ten minutes online at least.
  {
    const MIN = 60000, T = Date.parse('2027-01-04T10:00:00Z'), R = require('../../web/server/restart-plan.cjs')
    const f = fakeSpawn(); let t = T, restarts = R.defaults()
    const sup = createSupervisor({env: {}, spawnImpl: f.spawn, write: quiet, say: quiet, now: () => t, planMs: 3, loadSettings: () => ({env: {TZ: 'UTC'}, warnings: [], restarts})})
    const wait = () => new Promise(done => setTimeout(done, 40)), status = async () => { await wait(); const s = await sup.handle({cmd: 'status'}); return [s.restartAt, s.restartAuto] }
    const later = minutes => sup.handle({cmd: 'restart-later', minutes}), iso = m => new Date(T + m * MIN).toISOString()
    const online = async () => { const c = f.runs.at(-1).child; c.onKill = () => setImmediate(() => c.end(0)); c.stdout.write(onlineBlock({LOG_STYLE: 'Plain'}) + '\n'); await wait() }
    sup.startGame(); assert.equal((await later(5)).ok, false, 'not online yet'); await online()
    assert.deepEqual(await status(), [null, false]); for (const bad of [0, 61, 1.5, '5', undefined]) assert.equal((await later(bad)).ok, false)
    await later(30); assert.deepEqual(await status(), [iso(30), false])
    restarts = R.change(restarts, {mode: 'times', times: ['10:05', '10:20', '12:00']}); await sup.handle({cmd: 'restarts-changed'}); assert.deepEqual(await status(), [iso(20), true], '10:05 is less than ten minutes after the start')
    await later(null); assert.deepEqual(await status(), [iso(30), false], 'only the automatic one is skipped'); await later(null); assert.deepEqual(await status(), [iso(120), true])
    t = T + 120 * MIN + 4000; await wait(); await wait(); assert.equal(f.runs.length, 2, 'restarted at noon'); assert.deepEqual(await status(), [null, false])
    await online(); assert.deepEqual(await status(), [new Date(Date.parse('2027-01-05T10:05:00Z')).toISOString(), true])
    await later(10); t += 20 * MIN; await wait(); await wait(); assert.equal(f.runs.length, 2, 'missed by more than five minutes: dropped'); assert.equal((await status())[1], true)
    f.runs.at(-1).child.onKill = () => setImmediate(() => f.runs.at(-1).child.end(0)); await sup.shutdown()
  }

  // An import validates the staged pair and leaves an active game running on its world.
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(),'sr-world-import-'))
    const fake = fakeSpawn()
    const sup = createSupervisor({env:{SR_SERVER_FILES:root,SESSION_NAME:'RunningWorld'},spawnImpl:fake.spawn,write:quiet,say:quiet})
    sup.startGame()
    fake.runs[0].child.onKill = () => setImmediate(() => fake.runs[0].child.end(0))
    try {
      const release = '27247824-abcDEF'
      const installation = path.join(root,'SR-Releases',release)
      fs.mkdirSync(path.join(installation,'steamapps'),{recursive:true})
      fs.writeFileSync(path.join(root,'.sr-current'),release)
      fs.writeFileSync(path.join(installation,'.sr-ready'),release)
      fs.writeFileSync(path.join(installation,'steamapps/appmanifest_3809400.acf'),'"appid" "3809400"\n"buildid" "27247824"')
      const request = {cmd:'import-world',name:'Imported',import:'Web/import-Pair12345678'}
      const stage = path.join(root,request.import)
      fs.mkdirSync(stage,{recursive:true})
      const meta = {timestamp:'20261212220910',worldTimeSeconds:12,gameVersion:{major:0,minor:4,pATCH:1},customGameSettings:{}}
      const json = Buffer.from(JSON.stringify({...meta,itemData:{},level:'ChimeraMain'}))
      const size = Buffer.alloc(4)
      size.writeUInt32LE(json.length)
      const sav = Buffer.concat([size,zlib.deflateSync(json)])
      fs.writeFileSync(path.join(stage,'AutoSave0.sav'),sav)
      fs.writeFileSync(path.join(stage,'AutoSave0.met'),JSON.stringify(meta))
      assert.equal((await sup.handle({...request,name:'RunningWorld'})).ok,false)
      assert.deepEqual(await sup.handle(request),{ok:true,world:'Imported'})
      assert.deepEqual(fs.readFileSync(path.join(installation,'StarRupture/Saved/SaveGames/Imported/AutoSave0.sav')),sav)
      assert.equal((await sup.handle(request)).ok,false)
      assert.equal((await sup.handle({cmd:'status'})).world,'RunningWorld')
      assert.equal((await sup.handle({cmd:'worlds'})).worlds[0].name,'Imported')
      assert.equal(fake.runs.length,1)
      assert.deepEqual(fake.runs[0].child.signals,[])
    } finally {
      await sup.shutdown()
      fs.rmSync(root,{recursive:true,force:true})
    }
  }

  // A crash after the launch: the game starts again by itself, three times an hour at most.
  {
    const f = fakeSpawn()
    const sup = createSupervisor({env: {}, spawnImpl: f.spawn, write: quiet, say: quiet, restartDelay: 5})
    sup.startGame()
    for (let i = 0; i < 4; i++) {
      assert.equal(f.runs.length, i + 1)
      f.runs[i].child.stdout.write('Starting the game server.\n')
      f.runs[i].child.end(3)
      assert.equal(sup.state.game, 'crashed')
      await new Promise(done => setTimeout(done, 20))
    }
    assert.equal(f.runs.length, 4, 'no fifth start after three crashes within the hour')
    assert.equal(sup.state.game, 'crashed')
    await sup.handle({cmd: 'stop'})
    assert.equal(sup.state.game, 'stopped')
  }

  // A setting to correct: launch.sh ends before the game starts. No restart loop.
  {
    const f = fakeSpawn()
    const sup = createSupervisor({env: {}, spawnImpl: f.spawn, write: quiet, say: quiet, restartDelay: 5})
    sup.startGame()
    f.runs[0].child.stdout.write('[Setup] The server was not started. Correct the point above, then start the container again.\n')
    f.runs[0].child.end(1)
    assert.equal(sup.state.game, 'error')
    await new Promise(done => setTimeout(done, 20))
    assert.equal(f.runs.length, 1)
    assert.deepEqual(await sup.handle({cmd: 'start'}), {ok: true})
    assert.equal(f.runs.length, 2)
  }

  // Restart, passwords used once, unknown commands, save refused while not online.
  {
    const f = fakeSpawn()
    const sup = createSupervisor({env: {}, spawnImpl: f.spawn, write: quiet, say: quiet})
    assert.deepEqual(await sup.handle({cmd: 'password', kind: 'player', value: 'secret-1'}), {ok: true})
    assert.equal((await sup.handle({cmd: 'password', kind: 'other', value: 'x'})).ok, false)
    sup.startGame()
    assert.equal(f.runs[0].env.PLAYER_PASSWORD, 'secret-1')
    f.runs[0].child.onKill = () => setImmediate(() => f.runs[0].child.end(0))
    await sup.restartGame()
    assert.equal(f.runs.length, 2)
    assert.equal(f.runs[1].env.PLAYER_PASSWORD, undefined, 'a password is passed to one start only')
    assert.equal((await sup.handle({cmd: 'save'})).ok, false)
    assert.equal((await sup.handle({cmd: 'restore', archive: 'x'})).ok, false)
    assert.equal((await sup.handle({cmd: 'nope'})).ok, false)
    f.runs[1].child.onKill = () => setImmediate(() => f.runs[1].child.end(0))
    assert.equal(await sup.shutdown(), 0)
    assert.equal(sup.startGame(), false, 'nothing starts once the container stops')
  }

  // The Web interface starts again when it stops, and always starts (WEB_UI removed).
  {
    const f = fakeSpawn()
    const sup = createSupervisor({env: {}, spawnImpl: f.spawn, write: quiet, say: quiet, webDelay: 5})
    sup.startWeb()
    assert.equal(f.runs.length, 1)
    assert.ok(f.runs[0].args[0].endsWith('main.cjs'))
    f.runs[0].child.end(1)
    await new Promise(done => setTimeout(done, 30))
    assert.equal(f.runs.length, 2)
    await sup.shutdown()
    assert.deepEqual(f.runs[1].child.signals, ['SIGTERM'])
    // Restart asked from the interface: at once (not after webDelay), the game untouched.
    {
      const g = fakeSpawn()
      const s2 = createSupervisor({env: {}, spawnImpl: g.spawn, write: quiet, say: quiet, webDelay: 60000})
      s2.startWeb()
      const r = await s2.handle({cmd: 'web-restart'})
      assert.equal(r.ok, true)
      await until(() => g.runs[0].child.signals.length)
      assert.deepEqual(g.runs[0].child.signals, ['SIGTERM'])
      g.runs[0].child.end(0)
      await until(() => g.runs.length > 1)
      assert.equal(g.runs.length, 2)
      await s2.shutdown()
    }
    // Watch: an interface that stops answering is restarted (here after 2 missed answers), never while the watch is Off.
    {
      const g = fakeSpawn(), said = []
      const s3 = createSupervisor({env: {}, spawnImpl: g.spawn, write: quiet, say: (stage, level, text) => said.push(text), webCheckMs: 20, webGraceMs: 0, webFailLimit: 2, webProbe: async () => false})
      s3.startWeb()
      await until(() => g.runs[0].child.signals.length && said.length)
      assert.deepEqual(g.runs[0].child.signals, ['SIGTERM'])
      assert.ok(said.some(x => /does not answer/.test(x)))
      g.runs[0].child.end(0)
      await until(() => g.runs.length > 1 && said.some(x => /starts again/.test(x)))
      assert.equal(g.runs.length, 2)
      assert.ok(said.some(x => /starts again after it stopped answering/.test(x)))
      await s3.shutdown()
      const h = fakeSpawn()
      const s4 = createSupervisor({env: {SR_WEB_WATCHDOG: 'Off'}, spawnImpl: h.spawn, write: quiet, say: quiet, webCheckMs: 20, webGraceMs: 0, webFailLimit: 1, webProbe: async () => false})
      s4.startWeb()
      await new Promise(done => setTimeout(done, 100))
      assert.deepEqual(h.runs[0].child.signals, [])
      await s4.shutdown()
    }
    const off = fakeSpawn()
    createSupervisor({env: {WEB_UI: 'Off'}, spawnImpl: off.spawn, write: quiet, say: quiet}).startWeb()
    assert.equal(off.runs.length, 1, 'a former WEB_UI=Off is ignored: the interface is required')
    off.runs[0].child.end(0)
  }

  // Worlds and archives on a data folder: list, restore, new world, a restored world set aside.
  {
    const fs = require('node:fs')
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-sup-data-'))
    for (const w of ['Main', 'R-2026-12-13_01-36-29']) fs.mkdirSync(path.join(data, 'StarRupture/Saved/SaveGames', w), {recursive: true})
    for (const id of ['2026-12-14_10-23-58', '2026-12-14_10-37-54']) {
      const d = path.join(data, 'Backups/Worlds/Main', id); fs.mkdirSync(d, {recursive: true})
      fs.writeFileSync(path.join(d, 'AutoSave0.sav'), 'x'.repeat(10)); fs.writeFileSync(path.join(d, 'SHA256SUMS'), 'sums')
    }
    fs.mkdirSync(path.join(data, 'Backups/Worlds/Main/not-an-archive'))
    let configured = 'Main'
    const f = fakeSpawn()
    const sup = createSupervisor({env: {SR_SERVER_FILES: data}, spawnImpl: f.spawn, write: quiet, say: quiet,
      loadSettings: () => ({env: {SESSION_NAME: configured}, warnings: []})})
    sup.startGame()
    const list = await sup.handle({cmd: 'archives', world: 'Main'})
    assert.deepEqual(list.archives.map(a => a.name), ['2026-12-14_10-37-54', '2026-12-14_10-23-58'], 'newest first, other folders ignored')
    assert.ok(list.archives[0].sizeBytes > 0 && list.archives[0].verified)
    assert.equal((await sup.handle({cmd: 'archives', world: '../etc'})).ok, false)
    assert.equal((await sup.handle({cmd: 'restore', archive: '2026-01-01_00-00-00'})).ok, false, 'unknown archive')
    f.runs[0].child.onKill = () => setImmediate(() => f.runs[0].child.end(0))
    // The answer waits for the copy (the launch line of prepare.cjs); meanwhile the chosen archive is protected from the rotation.
    const asked = sup.handle({cmd: 'restore', archive: '2026-12-14_10-23-58'})
    await new Promise(done => setTimeout(done, 20))
    assert.ok(fs.existsSync(path.join(data, 'Backups/Worlds/Main/2026-12-14_10-23-58/.sr-restore-pending')), 'archive protected')
    f.runs[1].child.stdout.write(format('Launch', 'info', 'Starting the game server. Loading the world usually takes one to two minutes.', new Date(), plain) + '\n')
    assert.deepEqual(await asked, {ok: true, world: 'Main'}, 'restored in place, no new world')
    assert.equal((await sup.handle({cmd: 'status'})).world, 'Main', 'the same world is played')
    assert.equal(f.runs.length, 2)
    assert.equal(f.runs[1].env.SR_RESTORE, '2026-12-14_10-23-58')
    assert.equal(f.runs[1].env.SESSION_NAME, 'Main', 'the restore starts from the source world')
    f.runs[1].child.onKill = () => setImmediate(() => f.runs[1].child.end(0))
    assert.equal((await sup.handle({cmd: 'new-world', name: 'Main'})).ok, false, 'existing world')
    assert.deepEqual(await sup.handle({cmd: 'new-world', name: 'Fresh'}), {ok: true})
    await new Promise(done => setTimeout(done, 20))
    assert.equal(f.runs[2].env.SESSION_NAME, 'Fresh'); assert.equal(f.runs[2].env.WORLD_MISSING, 'Create it')
    assert.equal(f.runs[2].env.SR_RESTORE, undefined, 'a restore applies to one start only')
    configured = 'Fresh'
    f.runs[2].child.stdout.write('SERVER ONLINE\n')
    const main = 'Main', archived = '2026-12-15_12-00-00'
    const extra = path.join(data,'Backups/Worlds',main,'Manual',archived)
    fs.mkdirSync(extra,{recursive:true})
    fs.writeFileSync(path.join(extra,'Manual.sav'),'manual')
    fs.writeFileSync(path.join(extra,'Manual.met'),'metadata')
    const entry = (await sup.handle({cmd:'archives',world:main})).archives.find(x=>x.saveName==='Manual.sav')
    assert.equal(entry.name,archived)
    assert.equal((await sup.handle({cmd:'delete-archive',world:main,archive:archived,saveName:entry.saveName,revision:'stale'})).code,'archive_changed')
    assert.deepEqual(await sup.handle({cmd:'delete-archive',world:main,archive:archived,saveName:entry.saveName,revision:entry.revision}),{ok:true})
    assert.ok(!fs.existsSync(extra))
    assert.ok(fs.existsSync(path.join(data,'Backups/Worlds/Main/2026-12-14_10-37-54')))
    assert.equal((await sup.handle({cmd:'delete-world',name:main})).ok,false,'confirmation required')
    assert.equal((await sup.handle({cmd:'delete-world',name:'Fresh',confirm:'Fresh'})).code,'world_in_use')
    const legacy = path.join(data,'SR-Backups/versions/Main/AutoSave0.sav')
    fs.mkdirSync(legacy,{recursive:true})
    fs.writeFileSync(path.join(legacy,'kept'),'legacy')
    assert.deepEqual(await sup.handle({cmd:'delete-world',name:main,confirm:main}),{ok:true})
    assert.ok(!fs.existsSync(path.join(data,'StarRupture/Saved/SaveGames/Main')))
    assert.ok(!fs.existsSync(path.join(data,'Backups/Worlds/Main')))
    assert.ok(!fs.existsSync(legacy))
    assert.ok(fs.existsSync(path.join(data,'StarRupture/Saved/SaveGames/R-2026-12-13_01-36-29')))
    const bin = path.join(data,'Backups/Removed worlds')
    const removals = fs.readdirSync(bin)
    assert.equal(removals.length,2,'world and individual archive kept separately')
    assert.ok(removals.some(name=>fs.existsSync(path.join(bin,name,'SR-Backups/versions/Main/AutoSave0.sav/kept'))))
    assert.ok(removals.some(name=>{
      const file = path.join(bin,name,'Backups/Worlds/Main/Manual',archived,'Manual.sav')
      return fs.existsSync(file) && fs.readFileSync(file,'utf8')==='manual'
    }))
    f.runs[2].child.onKill = () => setImmediate(() => f.runs[2].child.end(0))
    await sup.shutdown()
    fs.rmSync(data, {recursive: true, force: true})
  }

  // Settings mode: start map for one start only, never "online", other world actions held, applied or
  // cancelled back to a normal start, automatic return when nothing is applied, a crash leaves the mode.
  {
    const f = fakeSpawn()
    const sup = createSupervisor({env: {SESSION_NAME: 'W'}, spawnImpl: f.spawn, write: quiet, say: quiet, settingsTimeout: 40, applyTimeout: 40, restartDelay: 5})
    const online = run => run.child.stdout.write('Starting the game server.\n' + onlineBlock({address: null, world: 'W', password: true}, plain) + '\n')
    const ends = run => { run.child.onKill = () => setImmediate(() => run.child.end(0)) }
    sup.startGame(); online(f.runs[0]); ends(f.runs[0])
    assert.equal(f.runs[0].env.SR_START_MAP, undefined)
    const entered = await sup.handle({cmd: 'settings-mode'})
    assert.equal(entered.ok, true); assert.ok(entered.settingsUntil)
    assert.equal((await sup.handle({cmd: 'settings-mode'})).ok, false, 'once only')
    await new Promise(done => setTimeout(done, 5))
    assert.equal(f.runs.length, 2); assert.equal(f.runs[1].env.SR_START_MAP, '1')
    online(f.runs[1]); ends(f.runs[1])
    let st = await sup.handle({cmd: 'status'})
    assert.equal(st.game, 'settings'); assert.equal(st.mode, 'settings'); assert.equal(st.players, 0); assert.ok(st.settingsUntil)
    for (const cmd of ['start', 'restart', 'restore', 'new-world']) assert.deepEqual(await sup.handle({cmd}), {ok: false, error: 'Settings mode in progress'})
    assert.deepEqual(await sup.handle({cmd: 'save'}), {ok: false, error: 'No world is loaded'})
    assert.deepEqual(await sup.handle({cmd: 'settings-applying'}), {ok: true})
    st = await sup.handle({cmd: 'status'})
    assert.equal(st.mode, 'applying'); assert.equal(st.game, 'online', 'the world loads with its new settings'); assert.equal(st.settingsUntil, null)
    assert.deepEqual(await sup.handle({cmd: 'settings-leave'}), {ok: true})
    await new Promise(done => setTimeout(done, 5))
    assert.equal(f.runs.length, 3); assert.equal(f.runs[2].env.SR_START_MAP, undefined, 'a normal start after the settings')
    assert.equal(sup.state.mode, null)
    await new Promise(done => setTimeout(done, 60))
    assert.equal(f.runs.length, 3, 'the timer of the applied settings is gone')
    // Nothing applied: the world loads again by itself, unchanged.
    online(f.runs[2]); ends(f.runs[2])
    await sup.handle({cmd: 'settings-mode'}); await new Promise(done => setTimeout(done, 5))
    assert.equal(f.runs[3].env.SR_START_MAP, '1'); online(f.runs[3]); ends(f.runs[3])
    await new Promise(done => setTimeout(done, 70))
    assert.equal(f.runs.length, 5); assert.equal(f.runs[4].env.SR_START_MAP, undefined); assert.equal(sup.state.mode, null)
    // Cancelled, then a crash in the mode: the next start is a normal one.
    online(f.runs[4]); ends(f.runs[4])
    await sup.handle({cmd: 'settings-mode'}); await new Promise(done => setTimeout(done, 5))
    online(f.runs[5]); f.runs[5].child.end(3)
    assert.equal(sup.state.mode, null); assert.equal(sup.state.game, 'crashed')
    await new Promise(done => setTimeout(done, 20))
    assert.equal(f.runs[6].env.SR_START_MAP, undefined)
    // A stop ends the mode too.
    online(f.runs[6]); ends(f.runs[6])
    await sup.handle({cmd: 'settings-mode'}); await new Promise(done => setTimeout(done, 5))
    ends(f.runs[7])
    assert.deepEqual(await sup.handle({cmd: 'stop'}), {ok: true})
    assert.equal(sup.state.mode, null)
    await new Promise(done => setTimeout(done, 60))
    assert.equal(f.runs.length, 8, 'no automatic return after a stop')
    await sup.shutdown()
  }

  // A custom creation keeps the old selection until the game has written a valid pair, with no second launch.
  {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-sup-custom-'))
    const f = fakeSpawn()
    const {savePair} = require('../../supervisor/control.cjs')
    const {worldDefaults} = require('../../web/server/gamesettings.cjs')
    const settings = {...worldDefaults(), bDisableBuildingCosts:true}
    let attempts = 0, authenticated = 0, saved = 0, fail = false, started = false, selection = 'Main'
    let edited = 0
    function writePair(sav, met, values) {
      const fixture = {itemData:{},timestamp:'20261215122345',gameVersion:{major:0},worldTimeSeconds:1,customGameSettings:values}
      const bytes = Buffer.from(JSON.stringify(fixture))
      const size = Buffer.alloc(4); size.writeUInt32LE(bytes.length)
      fs.mkdirSync(path.dirname(sav), {recursive:true})
      fs.writeFileSync(sav, Buffer.concat([size,zlib.deflateSync(bytes)]))
      fs.writeFileSync(met, JSON.stringify({...fixture,bCustomGame:values.bDisableBuildingCosts}))
    }
    const sup = createSupervisor({env:{SR_SERVER_FILES:data, SESSION_NAME:'Main'}, spawnImpl:f.spawn, write:quiet, say:quiet, customPollMs:1,
      loadSettings: () => ({env:{SESSION_NAME:selection, SAVE_GAME_NAME:'AutoSave0.sav'}}),
      managementFor: () => ({
        authenticate: () => { if (++authenticated === 1) throw Error('Not ready'); return 'token' },
        startCustom: (name, overrides, token) => {
          assert.equal(name, fail ? 'Refused' : 'Custom')
          assert.equal(token, 'token')
          assert.deepEqual(JSON.parse(overrides), settings)
          attempts++
          started = !fail
          return fail ? 'REFUSED' : 'SESSIONSTARTING'
        },
        apply: (name, saveName, overrides, token) => {
          assert.deepEqual([name,saveName,token],['Existing','Manual.sav','token'])
          assert.deepEqual(JSON.parse(overrides),settings)
          edited++; started = true
          return 'SESSIONSTARTING'
        },
        liveSettings: () => started ? settings : null
      }),
      control: {state: () => 'local', savePair, save({dir}) {
        saved++
        writePair(...savePair(dir),settings)
      }}
    })
    const attach = (run) => {
      run.child.onKill = () => setImmediate(() => run.child.end(0))
      if (run.env.SESSION_NAME) fs.writeFileSync(path.join(data, 'DSSettings.txt'), JSON.stringify({
        SessionName:run.env.SESSION_NAME, SaveGameName:run.env.SAVE_GAME_NAME
      }))
      run.child.stdout.write('Starting the game server.\n')
    }
    const waitRun = async count => {
      for (let i=0; i<100 && f.runs.length < count; i++) await tick()
      assert.equal(f.runs.length,count)
      attach(f.runs[count-1])
    }
    sup.startGame(); attach(f.runs[0])
    const created = sup.handle({cmd:'new-world', name:'Custom', settings})
    assert.equal((await sup.handle({cmd:'restart'})).ok,false)
    await waitRun(2)
    await new Promise(done => setTimeout(done,20))
    assert.deepEqual(await created,{ok:true})
    assert.equal(f.runs.length,2,'only one new game process')
    assert.equal(attempts,1); assert.equal(saved,1)
    assert.ok(fs.existsSync(f.runs[1].env.SR_CUSTOM_READY))
    assert.equal((await sup.handle({cmd:'worlds'})).worlds[0].hasSave,true)
    assert.equal((await sup.handle({cmd:'status'})).game,'loading','EOS must still announce the world')
    selection = 'Custom'
    fail = true
    const refused = sup.handle({cmd:'new-world', name:'Refused', settings})
    await waitRun(3)
    assert.equal((await refused).ok,false)
    await waitRun(4)
    assert.equal(attempts,2,'one request per attempt')
    assert.equal(saved,1,'no save is requested after a refusal')
    assert.equal(f.runs[3].env.SESSION_NAME,'Custom','previous persisted selection restarts normally')
    assert.equal(f.runs[3].env.SR_CUSTOM_CREATE,undefined)
    f.runs[3].child.stdout.write('SERVER ONLINE\n')
    const existing = path.join(data,'StarRupture','Saved','SaveGames','Existing','Manual')
    writePair(existing+'.sav',existing+'.met',worldDefaults())
    const original = await sup.handle({cmd:'world-settings',name:'Existing'})
    assert.deepEqual(original.settings,worldDefaults())
    const request = {cmd:'load-world-settings',name:'Existing',settings:{bDisableBuildingCosts:true}}
    assert.equal((await sup.handle({...request,revision:'0'.repeat(64)})).code,'world_save_changed')
    assert.equal(f.runs.length,4,'a stale draft never stops the server')
    const loading = sup.handle({...request,revision:original.revision})
    await waitRun(5)
    assert.equal(f.runs[4].env.SR_WORLD_EDIT_REVISION,original.revision)
    assert.equal(f.runs[4].env.SR_CUSTOM_CREATE,undefined)
    assert.deepEqual(await loading,{ok:true,saveName:'Manual.sav'})
    assert.equal(edited,1); assert.equal(attempts,2,'existing world was loaded without creating a world')
    assert.equal(saved,2)
    assert.equal(JSON.parse(fs.readFileSync(existing+'.met','utf8')).customGameSettings.bDisableBuildingCosts,true)
    await sup.shutdown()
    fs.rmSync(data,{recursive:true,force:true})
  }

  // The socket: one JSON request per line, one answer per line, garbage refused.
  {
    const f = fakeSpawn()
    const sup = createSupervisor({env: {}, spawnImpl: f.spawn, write: quiet, say: quiet})
    const server = sup.listen()
    await new Promise(done => server.once('listening', done))
    const answers = await new Promise((done, fail) => {
      const got = []
      const c = net.connect(process.env.SR_SUPERVISOR_SOCKET)
      let buf = ''
      c.setEncoding('utf8')
      c.on('data', d => { buf += d; const parts = buf.split('\n'); buf = parts.pop(); got.push(...parts.map(p => JSON.parse(p))); if (got.length === 2) { c.end(); done(got) } })
      c.on('error', fail)
      c.write('{"cmd":"status"}\nnot json\n')
    })
    assert.equal(answers[0].ok, true); assert.equal(answers[0].game, 'stopped')
    assert.deepEqual(answers[1], {ok: false, error: 'Unreadable request'})
    server.close()
  }
  await tick()
  // A restore whose copy fails (archive gone): the answer says why, the world played before starts again unchanged.
  {
    const fs = require('node:fs')
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-sup-fail-'))
    fs.mkdirSync(path.join(data, 'StarRupture/Saved/SaveGames/Main'), {recursive: true})
    const d = path.join(data, 'Backups/Worlds/Main/2026-12-14_18-26-16'); fs.mkdirSync(d, {recursive: true}); fs.writeFileSync(path.join(d, 'SHA256SUMS'), 'sums')
    const f = fakeSpawn()
    const sup = createSupervisor({env: {SR_SERVER_FILES: data}, spawnImpl: f.spawn, write: quiet, say: quiet,
      loadSettings: () => ({env: {SESSION_NAME: 'Main'}, warnings: []})})
    sup.startGame()
    f.runs[0].child.onKill = () => setImmediate(() => f.runs[0].child.end(0))
    const asked = sup.handle({cmd: 'restore', archive: '2026-12-14_18-26-16'})
    await new Promise(done => setTimeout(done, 20))
    f.runs[1].child.stdout.write(format('Setup', 'error', 'Missing restore archive', new Date(), plain) + '\n')
    f.runs[1].child.end(1)
    assert.deepEqual(await asked, {ok: false, error: 'Missing restore archive'})
    assert.equal(f.runs.length, 3, 'started again')
    assert.equal(f.runs[2].env.RESTORE_VERSION, undefined); assert.equal(f.runs[2].env.SESSION_NAME, 'Main', 'the world played before')
    f.runs[2].child.onKill = () => setImmediate(() => f.runs[2].child.end(0))
    await sup.shutdown()
    fs.rmSync(data, {recursive: true, force: true})
  }
  // Map discovery: given to one start only; a failed change starts the world again unchanged and is not tried a second time.
  {
    const f = fakeSpawn()
    const sup = createSupervisor({env: {PATH: '/bin'}, spawnImpl: f.spawn, write: quiet, say: quiet, loadSettings: () => ({env: {SESSION_NAME: 'Main'}, warnings: []})})
    sup.startGame()
    const request = {cmd: 'discovery', mode: 'reveal', players: ['A']}
    assert.equal((await sup.handle(request)).code, 'busy', 'refused while the game prepares')
    assert.equal((await sup.handle({...request, players: []})).error, 'Invalid map discovery request')
    f.runs[0].child.end(0)
    const failed = sup.handle(request)
    await new Promise(done => setTimeout(done, 20))
    assert.deepEqual(JSON.parse(f.runs[1].env.SR_SAVE_EDIT), {kind: 'discovery', mode: 'reveal', players: ['A']})
    f.runs[1].child.stdout.write(format('Setup', 'error', 'A chosen player has no map discovery in this save', new Date(), plain) + '\n')
    f.runs[1].child.end(1)
    assert.deepEqual(await failed, {ok: false, error: 'A chosen player has no map discovery in this save'})
    assert.equal(f.runs.length, 3, 'started again'); assert.equal(f.runs[2].env.SR_SAVE_EDIT, undefined)
    // World progress takes the same way, with its own rules.
    assert.equal((await sup.handle({cmd: 'progress', dataPoints: -1})).error, 'Invalid world progress request')
    f.runs[2].child.end(0)
    const changed = sup.handle({cmd: 'progress', dataPoints: 500})
    await new Promise(done => setTimeout(done, 20))
    assert.deepEqual(JSON.parse(f.runs[3].env.SR_SAVE_EDIT), {kind: 'progress', dataPoints: 500})
    f.runs[3].child.end(1); assert.equal((await changed).ok, false)
    const last = f.runs.at(-1); last.child.onKill = () => setImmediate(() => last.child.end(0))
    await sup.shutdown()
  }
  // Saved settings not used yet by the running game: the supervisor says so, a page reloaded keeps the warning.
  {
    const f = fakeSpawn()
    let saved = {SESSION_NAME: 'Main', BACKUP_COUNT: '5', SR_WEB_WATCHDOG: 'On'}
    const sup = createSupervisor({env: {PATH: '/bin'}, spawnImpl: f.spawn, write: quiet, say: quiet, loadSettings: () => ({env: saved, warnings: []})})
    assert.equal((await sup.handle({cmd: 'status'})).restartNeeded, false, 'nothing runs')
    sup.startGame()
    assert.equal((await sup.handle({cmd: 'status'})).restartNeeded, false, 'started with the saved settings')
    saved = {...saved, SR_WEB_WATCHDOG: 'Off'}
    assert.equal((await sup.handle({cmd: 'status'})).restartNeeded, false, 'the watch of the interface needs no restart')
    saved = {...saved, BACKUP_COUNT: '9'}
    assert.equal((await sup.handle({cmd: 'status'})).restartNeeded, true, 'a game setting changed since the start')
    f.runs[0].child.onKill = () => setImmediate(() => f.runs[0].child.end(0))
    await sup.restartGame()
    assert.equal((await sup.handle({cmd: 'status'})).restartNeeded, false, 'applied by the restart')
    await sup.handle({cmd: 'password', kind: 'player', value: 'p'})
    assert.equal((await sup.handle({cmd: 'status'})).restartNeeded, true, 'a password waits for the next start')
    f.runs[1].child.onKill = () => setImmediate(() => f.runs[1].child.end(0))
    await sup.shutdown()
  }

  // First setup: exit code 3 of launch.sh is "setup required", never an error; the setup command
  // brings the passwords and the imported save to one start; a preparation that stops gives a typed problem.
  {
    const f = fakeSpawn()
    const sup = createSupervisor({env: {PATH: '/bin'}, spawnImpl: f.spawn, write: quiet, say: quiet, restoreWaitMs: 2000})
    assert.equal((await sup.handle({cmd: 'setup', admin: 'a'})).ok, false, 'nothing to set up while the game has not said so')
    sup.startGame()
    f.runs[0].child.stdout.write(format('Setup', 'note', 'SETUP REQUIRED · The game is installed.', new Date(), plain) + '\n')
    f.runs[0].child.end(3)
    await tick()
    const status = await sup.handle({cmd: 'status'})
    assert.equal(status.game, 'setup'); assert.equal(status.problem, null)
    assert.equal((await sup.handle({cmd: 'setup'})).ok, false, 'the administrator password is required')
    assert.equal((await sup.handle({cmd: 'setup', admin: 'a', import: '../x'})).ok, false, 'only a staging folder of the interface')
    const asked = sup.handle({cmd: 'setup', admin: 'admin-secret', player: 'player-secret', import: 'Web/import-abcdef12'})
    await tick()
    assert.equal(f.runs[1].env.ADMIN_PASSWORD, 'admin-secret'); assert.equal(f.runs[1].env.PLAYER_PASSWORD, 'player-secret')
    assert.equal(f.runs[1].env.SR_IMPORT, 'Web/import-abcdef12')
    f.runs[1].child.stdout.write(format('Launch', 'info', 'Starting the game server. Loading the world usually takes one to two minutes.', new Date(), plain) + '\n')
    assert.deepEqual(await asked, {ok: true})
    assert.equal((await sup.handle({cmd: 'setup', admin: 'b'})).ok, false, 'done once')
    f.runs[1].child.onKill = () => setImmediate(() => f.runs[1].child.end(0))
    await sup.stopGame()
    // A missing player password: a typed problem, not a generic error.
    sup.startGame()
    f.runs[2].child.stdout.write(format('Setup', 'error', 'ERROR · Missing or invalid PlayerPassword.json', new Date(), plain) + '\n')
    f.runs[2].child.end(1)
    await tick()
    const failed = await sup.handle({cmd: 'status'})
    assert.equal(failed.game, 'error'); assert.equal(failed.problem.code, 'player-password-missing')
    await sup.shutdown()
  }

  console.log('PASS: game states from the log lines, stop and restart without the container, crash restarts with a limit, setting errors without a loop, log lines as in the console, one-time passwords, archives, restore, new world, removed worlds set aside, Web interface restarts, socket protocol')
})().catch(error => { console.error(error); process.exit(1) })
