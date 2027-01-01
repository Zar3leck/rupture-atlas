'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const {slot,surplus,migrate,localName,legacyDate,format} = require('../../supervisor/snapshots.cjs')
const {stat} = require('../../supervisor/files.cjs')
const root = process.cwd()
const temp = fs.mkdtempSync(path.join(os.tmpdir(),'sr-rotation-'))
const src = 'StarRupture/Saved/SaveGames/World/'
const file = src+'AutoSave0.sav'
const meta = src+'AutoSave0.met'
const start=Date.UTC(2026,11,12,12,0,0)
let sequence=0
const now=()=>new Date(start+1000*++sequence)
const immediate = async()=>{}
async function test(){
  process.chdir(temp)
  assert.match(localName(new Date()),format)
  assert.equal(localName(new Date(2026,11,13,1,36,29)),'2026-12-13_01-36-29')
  assert.equal(legacyDate('20261213-003629-320865342').toISOString(),'2026-12-13T00:36:29.320Z')
  fs.writeFileSync('DSSettings.txt',JSON.stringify({SessionName:'World',SaveGameName:'AutoSave0.sav'}))
  fs.mkdirSync(src,{recursive:true})
  const active = slot(3,0,0)
  assert.equal(active.dir,'Backups/Worlds/World')
  for(const n of [0,51,-1,'abc']) assert.throws(()=>slot(n))
  for(const n of [61,-1,'abc']) assert.throws(()=>slot(3,n),/daily/)
  fs.writeFileSync(file,'v0')
  await assert.rejects(active.snapshot(immediate,now),/not ready/)
  fs.writeFileSync(meta,'meta')
  await assert.rejects(active.snapshot(async()=>fs.appendFileSync(meta,'changed'),now),/stabilization/)
  assert.deepEqual(active.ids(),[])
  const save = async text=>{fs.writeFileSync(file,text);return active.snapshot(immediate,now)}
  const first = await save('v1')
  assert.match(first,format)
  assert.deepEqual(fs.readdirSync(active.dir+'/'+first).sort(),['AutoSave0.met','AutoSave0.sav','SHA256SUMS','created-utc.txt'])
  assert.equal(await save('v1'),null)
  fs.writeFileSync(meta,'new')
  assert(await active.snapshot(immediate,now))
  await save('v2')
  await save('v3')
  assert.equal(active.ids().length,3)
  assert(!stat(active.dir+'/'+first))
  const damaged=active.ids()[1]
  fs.appendFileSync(active.dir+'/'+damaged+'/AutoSave0.sav','corrupt')
  await save('v4')
  assert.equal(active.ids().length,4)
  assert.equal(active.verified(damaged),null)
  assert.equal(active.ids().filter(active.verified).length,3)
  const prior = active.ids()
  fs.writeFileSync(file,'v5')
  await assert.rejects(active.snapshot(immediate,()=>new Date(start)),/clock/)
  assert.deepEqual(active.ids(),prior)
  const originalCopy = fs.copyFileSync
  try {
    fs.copyFileSync=(...args)=>{originalCopy(...args);fs.appendFileSync(meta,'update')}
    await assert.rejects(active.snapshot(immediate,now),/changed during copy/)
  } finally { fs.copyFileSync=originalCopy }
  assert(!fs.readdirSync(active.dir).some(n=>n.startsWith('.pending')))
  assert.deepEqual(active.ids(),prior)
  await slot(1,0,0).snapshot(immediate,now)
  assert.equal(active.ids().filter(active.verified).length,1)
  assert.equal(fs.readFileSync(file,'utf8'),'v5')
  assert(stat(active.dir+'/'+damaged))
  // Two archives within the same second get distinct names, and the newest stays first.
  const same=new Date(start+3600000)
  fs.writeFileSync(file,'v6')
  const one=await slot(5,0,0).snapshot(immediate,()=>same)
  fs.writeFileSync(file,'v7')
  const two=await slot(5,0,0).snapshot(immediate,()=>new Date(same.getTime()+1))
  assert.equal(two,one+'_2')
  assert.equal(active.ids()[0],two)
  // An idle stop after restoring the older pair must leave both archive IDs intact.
  const beforeRestore = active.ids()
  for (const saved of ['AutoSave0.sav','AutoSave0.met']) fs.copyFileSync(active.dir+'/'+one+'/'+saved,src+saved)
  assert.equal(await active.snapshot(immediate,()=>new Date(same.getTime()+2)),null)
  assert.deepEqual(active.ids(),beforeRestore)
  // A matching manifest cannot hide a corrupt copy.
  fs.appendFileSync(active.dir+'/'+one+'/AutoSave0.sav','corrupt')
  assert(await active.snapshot(immediate,()=>new Date(same.getTime()+2)))
  fs.copyFileSync(file,active.dir+'/'+one+'/AutoSave0.sav')
  // An archive chosen for a restore carries a marker until it is copied: the rotation never removes it.
  fs.writeFileSync(active.dir+'/'+one+'/.sr-restore-pending','2026-12-14T17:30:57.000Z')
  fs.writeFileSync(file,'v8')
  await slot(1,0,0).snapshot(immediate,()=>new Date(same.getTime()+3))
  assert(stat(active.dir+'/'+one),'the archive chosen for a restore stays')
  assert(!stat(active.dir+'/'+two),'the others follow the rotation')
  fs.rmSync(active.dir+'/'+one+'/.sr-restore-pending')
  // Former archives move once to the new tree, verified ones only.
  const former='SR-Backups/versions/World/AutoSave0.sav/'
  const sums=text=>['AutoSave0.sav','AutoSave0.met'].map(f=>require('node:crypto').createHash('sha256').update(text+f).digest('hex')+'  '+f+'\n').join('')
  for(const [id,text,good] of [['20261201-100000-000000001','a',true],['20261202-100000-000000002','b',false],['20261203-100000-000000003','c',true]]){
    fs.mkdirSync(former+id,{recursive:true})
    for(const f of ['AutoSave0.sav','AutoSave0.met']) fs.writeFileSync(former+id+'/'+f,text+f)
    fs.writeFileSync(former+id+'/SHA256SUMS',good?sums(text):sums('other'))
  }
  fs.mkdirSync('SR-Backups/config/kept',{recursive:true})
  const count=active.ids().length, refused=[]
  assert.equal(migrate('World','AutoSave0.sav',id=>refused.push(id)),2)
  assert.deepEqual(refused,['20261202-100000-000000002'])
  assert.deepEqual(fs.readdirSync(former),['20261202-100000-000000002'])
  assert.equal(active.ids().length,count+2)
  const moved=localName(legacyDate('20261203-100000-000000003'))
  assert(active.verified(moved) && active.ids().at(-1)===localName(legacyDate('20261201-100000-000000001')))
  assert.equal(fs.readFileSync(active.dir+'/'+moved+'/created-utc.txt','utf8'),'2026-12-03T10:00:00.000Z')
  assert.equal(migrate('World','AutoSave0.sav'),0)
  assert(stat('SR-Backups/config/kept'))
  fs.rmSync(former+'20261202-100000-000000002',{recursive:true})
  assert.equal(migrate('World','AutoSave0.sav'),0)
  assert(!stat('SR-Backups/versions') && stat('SR-Backups/config/kept'))
  fs.writeFileSync('DSSettings.txt',JSON.stringify({SessionName:'World',SaveGameName:'Manual1.sav'}))
  assert.equal(slot(3).dir,'Backups/Worlds/World/Manual1')
  fs.writeFileSync('DSSettings.txt',JSON.stringify({SessionName:'World',SaveGameName:'AutoSave0.sav'}))
  // Which archives go. Instants are given newest first, in minutes on a local day.
  const min=60000, at=(day,hour,minute=0)=>new Date(2026,11,day,hour,minute).getTime()
  const gone=(times,keep,days)=>surplus(times,keep,days,15*min).sort((a,b)=>a-b)
  assert.deepEqual(gone([at(13,12)],5,7),[])
  assert.deepEqual(gone([at(13,12,1),at(13,12)],5,7),[])
  // A burst: the previous archive goes when it closely follows its elder, the newest stays.
  assert.deepEqual(gone([at(13,12,3),at(13,12,2),at(13,12)],5,7),[1])
  assert.deepEqual(gone([at(13,12,30),at(13,12,15),at(13,12)],5,7),[])
  // Players coming and going every minute for an hour leave a spread history, not sixty archives.
  let history=[]
  for(let m=0;m<=60;m++){ history.unshift(at(13,12,m)); const out=surplus(history,5,7,15*min); history=history.filter((t,i)=>!out.includes(i)) }
  assert.deepEqual(history.map(t=>new Date(t).getMinutes()),[0,45,30,15,0])
  assert.equal(new Date(history[0]).getHours(),13)
  // Beyond the recent ones, the last archive of each day stays, for the days asked.
  const week=[at(13,12),at(13,11),at(13,10),at(12,22),at(12,21),at(11,23),at(11,9),at(10,18),at(9,7)]
  assert.deepEqual(gone(week,3,0),[3,4,5,6,7,8])
  assert.deepEqual(gone(week,3,3),[4,6,7,8])
  assert.deepEqual(gone(week,3,7),[4,6])
  assert.deepEqual(gone(week,1,2),[1,2,4,5,6,7,8])
  // On disk: a burst then a quiet day. Today counts as the first of the days kept.
  fs.rmSync(active.dir,{recursive:true})
  const paced=slot(2,2,15*min)
  const made=[]
  for(const [text,when] of [['p1',at(14,10)],['p2',at(14,10,1)],['p3',at(14,10,2)],['p4',at(14,10,40)],['p5',at(15,9)],['p6',at(15,9,30)]]){
    fs.writeFileSync(file,text); made.push(await paced.snapshot(immediate,()=>new Date(when)))
  }
  assert.deepEqual(paced.ids(),[made[5],made[4],made[3]])
  assert(paced.ids().every(paced.verified))
  if(process.platform!=='win32'){
    fs.symlinkSync('AutoSave0.sav',src+'link')
    assert.throws(()=>stat(src+'link'),/symbolic/)
  }
  console.log('PASS: retention, spacing, daily archives, metadata, deduplication, interrupted writes, corruption, clock rollback, readable names and migration')
}
test().finally(()=>{process.chdir(root);fs.rmSync(temp,{recursive:true,force:true})})
