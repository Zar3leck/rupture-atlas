'use strict'
// attack.cjs: values of getall and the following of an attack, on the readings of the three real attacks of 14 December 2026
// (20:42 to 20:51, one reading about every 2 s, only the readings where something changed).
const assert = require('node:assert/strict')
const A = require('../../web/server/attack.cjs')

// ---- Values -----------------------------------------------------------------------------------------------------------
assert.equal(A.entity('(NetID=(Value=0),Entity=(ID=4294967295,CachedHandle=(Index=0,SerialNumber=0)))'), null, 'no core')
assert.equal(A.entity('(NetID=(Value=2684),Entity=(ID=48359,CachedHandle=(Index=2684,SerialNumber=1)))'), 48359)
assert.equal(A.entity(null), null)
assert.equal(A.number('0.933333'), 0.933333); assert.equal(A.number(''), null)
assert.equal(A.present('None'), false); assert.equal(A.present(''), false)
assert.equal(A.present("/MassEnemyAI/Spawner/BP_BaseAttackMovingTowardsBaseVis.BP_BaseAttackMovingTowardsBaseVis_C'/Game/X:PersistentLevel.BP_BaseAttackMovingTowardsBaseVis_C_21'"), true)
assert.equal(A.enumName('EHUDAlienActivityType::SignalLost'), 'SignalLost'); assert.equal(A.enumName(''), 'None')
const RAW = '(BaseCoreData=((BaseCore=(NetID=(Value=811),Entity=(ID=1848,CachedHandle=(Index=811,SerialNumber=1))),CurrentCoolingCapacity=1000.000000,CurrentCoolingCapacityUsed=376.000000,ReplicationID=8,ReplicationKey=0),(BaseCore=(NetID=(Value=1782),Entity=(ID=15915,CachedHandle=(Index=1782,SerialNumber=1))),CurrentCoolingCapacity=1000.000000,ReplicationID=9,ReplicationKey=0),(BaseCore=(NetID=(Value=2684),Entity=(ID=48359,CachedHandle=(Index=2684,SerialNumber=1))),UpgradeLevel=2,SelectedLevelToUpgrade=3,ItemsAddedToUpgrade=((Item="/Script/Engine.BlueprintGeneratedClass\'/Game/Chimera/Items/I_MeteorCore.I_MeteorCore_C\'",Count=15),(Item="/Script/Engine.BlueprintGeneratedClass\'/Game/Chimera/Items/I_Supermagnet.I_Supermagnet_C\'",Count=100)),CurrentCoolingCapacity=4000.000000,CurrentCoolingCapacityUsed=1475.000000,ReplicationID=10,ReplicationKey=74),(BaseCore=(NetID=(Value=4114),Entity=(ID=74382,CachedHandle=(Index=4114,SerialNumber=1))),UpgradeLevel=3,InfectionSphere=True,CurrentCoolingCapacity=1000.000000,ReplicationID=11,ReplicationKey=0)),IDCounter=14)'
const cs = A.cores(RAW)
assert.deepEqual(cs.map(c => c.id), [1848, 15915, 48359, 74382])
assert.deepEqual(cs[0], {id: 1848, handle: '811:1', level: 0, lost: false, upgradingTo: null, capacity: 1000, used: 376})
assert.deepEqual(cs[2], {id: 48359, handle: cs[2].handle, level: 2, lost: false, upgradingTo: 3, capacity: 4000, used: 1475}, 'the items of the upgrade do not break the list')
assert.equal(cs[3].lost, true); assert.equal(cs[3].level, 3)
assert.deepEqual(A.cores(''), [])
assert.equal(A.wavesFor(1), 3); assert.equal(A.wavesFor(3), 3); assert.equal(A.wavesFor(4), 4); assert.equal(A.wavesFor(null), null)

// ---- The three attacks ------------------------------------------------------------------------------------------------
// [seconds, target, waiting core, HUD type, integrity, signature, aliens marching, cores (id:nLevel[:perdue])]
const SEQ = [[0.0,null,null,"None",1.0,0.0,0,"1848:n0 15915:n0 48359:n2 74382:n0 120766:n0 156501:n0 263618:n0"],[188.2,null,48359,"None",1.0,0.0,0,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[196.7,48359,null,"None",1.0,0.0,0,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[207.1,48359,null,"None",1.0,0.0,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[209.3,48359,null,"AlienSignaturesDetected",1.0,0.735,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[217.6,48359,null,"AlienSignaturesDetected",1.0,0.73,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[219.8,48359,null,"AlienSignaturesDetected",1.0,0.56,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[221.8,48359,null,"AlienSignaturesDetected",1.0,0.345,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[228.2,48359,null,"AlienSignaturesDetected",1.0,0.76,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[234.5,48359,null,"AlienSignaturesDetected",1.0,0.72,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[236.6,48359,null,"AlienSignaturesDetected",1.0,0.67,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[238.6,48359,null,"AlienSignaturesDetected",1.0,0.62,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[240.7,48359,null,"AlienSignaturesDetected",1.0,0.55,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[242.9,48359,null,"AlienSignaturesDetected",1.0,0.445,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[245.0,48359,null,"AlienSignaturesDetected",1.0,0.345,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[247.0,48359,null,"AlienSignaturesDetected",1.0,0.255,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[249.2,48359,null,"AlienSignaturesDetected",1.0,0.185,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[253.4,48359,null,"AlienSignaturesDetected",1.0,1.115,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[263.8,48359,null,"AlienSignaturesDetected",1.0,1.0,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[265.9,48359,null,"AlienSignaturesDetected",1.0,0.95,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[268.0,48359,null,"AlienSignaturesDetected",1.0,0.9,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[270.0,48359,null,"AlienSignaturesDetected",1.0,0.87,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[272.2,48359,null,"AlienSignaturesDetected",1.0,0.835,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[274.1,48359,null,"AlienSignaturesDetected",1.0,0.745,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[276.2,48359,null,"AlienSignaturesDetected",1.0,0.665,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[278.4,48359,null,"AlienSignaturesDetected",1.0,0.53,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[280.5,48359,null,"AlienSignaturesDetected",1.0,0.485,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[282.5,48359,null,"AlienSignaturesDetected",1.0,0.415,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[284.7,48359,null,"AlienSignaturesDetected",1.0,0.35,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[286.7,48359,null,"AlienSignaturesDetected",1.0,0.28,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[288.9,48359,null,"AlienSignaturesDetected",1.0,0.225,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[290.9,48359,null,"AlienSignaturesDetected",1.0,0.155,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[293.0,48359,null,"AlienSignaturesDetected",1.0,0.11,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[295.2,48359,null,"AlienSignaturesDetected",1.0,0.065,1,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[297.3,null,null,"AlienSignaturesDetected",1.0,0.0,0,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[299.4,null,null,"NoHostileActivity",1.0,0.0,0,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[307.8,null,null,"None",1.0,0.0,0,"1848:n0 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[358.1,null,null,"None",1.0,0.0,0,"1848:n1 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[360.2,null,1848,"None",1.0,0.0,0,"1848:n1 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[368.6,1848,null,"None",1.0,0.0,0,"1848:n1 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[381.1,1848,null,"None",1.0,0.0,1,"1848:n1 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[383.3,1848,null,"AlienSignaturesDetected",1.0,0.54,1,"1848:n1 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[416.6,1848,null,"AlienSignaturesDetected",1.0,0.54,0,"1848:n1 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[441.7,1848,null,"AlienSignaturesDetected",0.933333,0.54,0,"1848:n1 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[443.8,1848,null,"AlienSignaturesDetected",0.866667,0.54,0,"1848:n1 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[445.9,1848,null,"AlienSignaturesDetected",0.8,0.54,0,"1848:n1 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[448.0,1848,null,"AlienSignaturesDetected",0.733333,0.54,0,"1848:n1 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[450.1,1848,null,"AlienSignaturesDetected",0.666667,0.54,0,"1848:n1 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[452.2,1848,null,"AlienSignaturesDetected",0.633333,0.54,0,"1848:n1 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[454.1,1848,null,"AlienSignaturesDetected",0.533333,0.54,0,"1848:n1 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[456.2,1848,null,"AlienSignaturesDetected",0.466667,0.54,0,"1848:n1 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[458.3,1848,null,"AlienSignaturesDetected",0.433333,0.54,0,"1848:n1 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[460.4,1848,null,"AlienSignaturesDetected",0.366667,0.54,0,"1848:n1 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[462.5,1848,null,"AlienSignaturesDetected",0.3,0.54,0,"1848:n1 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[464.6,1848,null,"AlienSignaturesDetected",0.2,0.54,0,"1848:n1 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[466.7,1848,null,"AlienSignaturesDetected",0.133333,0.54,0,"1848:n1 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[468.7,1848,null,"AlienSignaturesDetected",0.066667,0.54,0,"1848:n1 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[470.9,null,null,"AlienSignaturesDetected",0.0,0.0,0,"1848:n1:perdue 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[473.0,null,null,"SignalLost",0.0,0.0,0,"1848:n1:perdue 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[483.5,null,null,"None",1.0,0.0,0,"1848:n1:perdue 15915:n0 48359:n3 74382:n0 120766:n0 156501:n0 263618:n0"],[502.3,null,null,"None",1.0,0.0,0,"1848:n1:perdue 15915:n0 48359:n3 74382:n3 120766:n0 156501:n0 263618:n0"],[504.4,null,74382,"None",1.0,0.0,0,"1848:n1:perdue 15915:n0 48359:n3 74382:n3 120766:n0 156501:n0 263618:n0"],[542.1,74382,null,"None",1.0,0.0,0,"1848:n1:perdue 15915:n0 48359:n3 74382:n3 120766:n0 156501:n0 263618:n0"],[556.8,74382,null,"AlienSignaturesDetected",1.0,0.735,1,"1848:n1:perdue 15915:n0 48359:n3 74382:n3 120766:n0 156501:n0 263618:n0"],[573.5,74382,null,"AlienSignaturesDetected",1.0,0.735,0,"1848:n1:perdue 15915:n0 48359:n3 74382:n3 120766:n0 156501:n0 263618:n0"],[577.8,74382,null,"AlienSignaturesDetected",0.933333,0.735,0,"1848:n1:perdue 15915:n0 48359:n3 74382:n3 120766:n0 156501:n0 263618:n0"],[579.9,74382,null,"AlienSignaturesDetected",0.866667,0.735,0,"1848:n1:perdue 15915:n0 48359:n3 74382:n3 120766:n0 156501:n0 263618:n0"],[581.9,74382,null,"AlienSignaturesDetected",0.8,0.735,0,"1848:n1:perdue 15915:n0 48359:n3 74382:n3 120766:n0 156501:n0 263618:n0"],[584.0,74382,null,"AlienSignaturesDetected",0.733333,0.735,0,"1848:n1:perdue 15915:n0 48359:n3 74382:n3 120766:n0 156501:n0 263618:n0"],[586.2,74382,null,"AlienSignaturesDetected",0.666667,0.735,0,"1848:n1:perdue 15915:n0 48359:n3 74382:n3 120766:n0 156501:n0 263618:n0"],[588.2,74382,null,"AlienSignaturesDetected",0.6,0.735,0,"1848:n1:perdue 15915:n0 48359:n3 74382:n3 120766:n0 156501:n0 263618:n0"],[590.3,74382,null,"AlienSignaturesDetected",0.533333,0.735,0,"1848:n1:perdue 15915:n0 48359:n3 74382:n3 120766:n0 156501:n0 263618:n0"],[592.4,74382,null,"AlienSignaturesDetected",0.466667,0.735,0,"1848:n1:perdue 15915:n0 48359:n3 74382:n3 120766:n0 156501:n0 263618:n0"],[594.5,74382,null,"AlienSignaturesDetected",0.3,0.735,0,"1848:n1:perdue 15915:n0 48359:n3 74382:n3 120766:n0 156501:n0 263618:n0"],[596.6,null,null,"AlienSignaturesDetected",0.0,0.0,0,"1848:n1:perdue 15915:n0 48359:n3 74382:n3:perdue 120766:n0 156501:n0 263618:n0"],[598.6,null,null,"SignalLost",0.0,0.0,0,"1848:n1:perdue 15915:n0 48359:n3 74382:n3:perdue 120766:n0 156501:n0 263618:n0"],[607.0,null,null,"None",1.0,0.0,0,"1848:n1:perdue 15915:n0 48359:n3 74382:n3:perdue 120766:n0 156501:n0 263618:n0"]]
const toRaw = short => '(BaseCoreData=(' + short.split(' ').map(x => { const [id, n, l] = x.split(':'); return `(BaseCore=(NetID=(Value=1),Entity=(ID=${id},CachedHandle=(Index=1,SerialNumber=1))),UpgradeLevel=${n.slice(1)}${l ? ',InfectionSphere=True' : ''},CurrentCoolingCapacity=1000.000000,ReplicationID=1,ReplicationKey=0)` }).join(',') + '))'
const tr = A.createTracker()
const seen = []
for (const [sec, target, awaiting, type, integrity, signature, moving, list] of SEQ) {
  tr.update({target, awaiting, type, integrity, signature, moving: !!moving, cores: A.cores(toRaw(list))}, sec * 1000)
  const v = tr.view()
  const last = seen[seen.length - 1]
  const key = v.phase + '|' + v.core + '|' + v.wave + '|' + (v.outcome ? v.outcome.kind : '')
  if (!last || last.key !== key) seen.push({key, sec, v})
}
const keys = seen.map(x => x.key)
// Defended core 48359, engine level 3: waiting, gathering, three waves, secured.
assert.ok(keys.includes('charging|48359|0|'), 'the monolith is charged at the upgrade: ' + keys.join(' '))
assert.ok(keys.includes('gathering|48359|0|'))
for (const w of [1, 2, 3]) assert.ok(keys.includes(`attack|48359|${w}|`), 'wave ' + w + ' counted live')
assert.ok(!keys.includes('attack|48359|4|'), 'no fourth wave')
const won = seen.find(x => x.key === 'secured|48359|3|secured')
assert.ok(won, 'secured after its three waves: ' + keys.join(' '))
assert.equal(won.v.maxWaves, 3); assert.equal(won.v.level, 3)
// Undefended cores 1848 and 74382: lost; integrity falls live.
assert.ok(keys.includes('lost|1848|1|lost'), 'core 1848 lost')
assert.ok(keys.includes('lost|74382|1|lost'), 'core 74382 lost')
const atk = seen.filter(x => x.v.phase === 'attack' && x.v.core === 1848)
assert.ok(atk.length && atk[0].v.maxWaves === 3)
// Between the attacks the tracker comes back to nothing within a minute.
const after = seen.filter(x => x.v.phase === 'none').map(x => x.sec)
assert.ok(after.length >= 2, 'back to no attack between the attacks')
assert.equal(tr.view().phase, 'lost', 'the loss of 74382 is still shown just after')
{ const z = SEQ[SEQ.length - 1]; tr.update({target: z[1], awaiting: z[2], type: z[3], integrity: z[4], signature: z[5], moving: !!z[6]}, (z[0] + 61) * 1000) }
assert.equal(tr.view().phase, 'none', 'then nothing, one minute later')
// Each step comes in this order for the defended core.
const order = seen.filter(x => x.v.core === 48359).map(x => x.v.phase).filter((p, i, a) => p !== a[i - 1])
assert.deepEqual(order, ['charging', 'gathering', 'attack', 'ending', 'secured'], 'ending: the 2 s between the end of the attack and the answer of the HUD')

// ---- Edge cases --------------------------------------------------------------------------------------------------------
{
  const t = A.createTracker({outcomeMs: 60000, decideMs: 15000})
  t.update({target: 5, awaiting: null, type: 'AlienSignaturesDetected', integrity: 1, signature: 0.5}, 0)
  t.update({target: undefined, type: undefined}, 1000)
  assert.equal(t.view().phase, 'attack', 'a value not read this time changes nothing')
  // The end without the HUD answer: the list of cores decides, at once when it says lost, after 15 s when it does not.
  t.update({target: null, type: 'None', cores: [{id: 5, level: 0, lost: true}]}, 2000)
  assert.equal(t.view().phase, 'lost')
  t.update({target: null, type: 'None', cores: [{id: 5, level: 0, lost: true}]}, 18000)
  assert.equal(t.view().outcome.kind, 'lost')
  t.update({target: null, type: 'None'}, 63000)
  assert.equal(t.view().phase, 'none', 'the outcome is shown one minute')
  assert.equal(t.active(), false)
  // No loss in the list: still followed closely until the end is known.
  const u = A.createTracker({outcomeMs: 60000, decideMs: 15000}), sound = [{id: 5, level: 0, lost: false}], gone = [{id: 5, level: 0, lost: true}]
  u.update({target: 5, type: 'AlienSignaturesDetected'}, 0); u.update({target: null, type: 'None', cores: sound}, 2000)
  assert.deepEqual([u.view().phase, u.active(), u.unsure()], ['ending', true, true])
  u.update({target: null, type: 'None', cores: sound}, 18000); assert.equal(u.view().phase, 'secured')
  // The HUD says lost before the list does: the list is asked again until it says so; given back, the loss is told no more.
  const w = A.createTracker({outcomeMs: 60000, decideMs: 15000})
  w.update({target: 5, type: 'AlienSignaturesDetected'}, 0); w.update({target: null, type: 'SignalLost', cores: sound}, 2000)
  assert.deepEqual([w.view().phase, w.unsure()], ['lost', true])
  w.update({cores: gone}, 7000); assert.deepEqual([w.view().phase, w.unsure()], ['lost', false])
  w.update({cores: sound}, 20000); assert.deepEqual([w.view().phase, w.view().outcome], ['none', null], 'repaired within the minute')
}
{
  const t = A.createTracker()
  t.update({target: 9, type: 'SignalLost'}, 0)
  assert.equal(t.view().phase, 'ending', 'target still read but the HUD already shows the outcome')
}
{
  // A gauge that falls and rises more often than the game has waves (3 below engine level 4): the count stops at the last wave.
  const t = A.createTracker(), core = [{id: 7, level: 1, lost: false}]
  let ms = 0
  for (const sig of [0.7, 0.3, 0.8, 0.2, 0.9, 0.4, 1.0, 0.5, 0.95]) t.update({target: 7, type: 'AlienSignaturesDetected', integrity: 1, signature: sig, cores: core}, ms += 2000)
  assert.equal(t.view().wave, 3, 'never above the waves of the game')
  assert.equal(t.view().maxWaves, 3)
}
// The monoliths near a player, as the game wrote them during an attack on the running game: place in centimetres,
// state and charge; the fields left at their default value are missing (state Disabled, charge 0).
{
  const text = '(AlienObelisk=((Agent=(PositionYaw=(Position=(X=-207219.900564,Y=-76049.372828,Z=7212.806041)),NetID=(Value=76),TemplateID=(ConfigGuid=70D4970A4FA1DDC0A370F298E34F307C,TotalHash=1563584480619791996)),ReplicationID=8,ReplicationKey=0),'
    + '(Agent=(PositionYaw=(Position=(X=-228795.627593,Y=-47146.016473,Z=3239.638865)),AlienObeliskData=(State=AttackInProgress,ChargeValue=0.986787),NetID=(Value=68),TemplateID=(ConfigGuid=70D4970A4FA1DDC0A370F298E34F307C,TotalHash=1563584480619791996)),ReplicationID=9,ReplicationKey=4),'
    + '(Agent=(PositionYaw=(Position=(X=-190658.227025,Y=-30990.050375,Z=5.0)),AlienObeliskData=(State=EnabledAndVisiblyCharged,ChargeValue=0.500000),NetID=(Value=70)),ReplicationID=10,ReplicationKey=1)))'
  assert.deepEqual(A.obelisks(text), [{x: -207220, y: -76049, state: 'Disabled', charge: 0}, {x: -228796, y: -47146, state: 'AttackInProgress', charge: 0.986787},
    {x: -190658, y: -30990, state: 'EnabledAndVisiblyCharged', charge: 0.5}])
  for (const none of [null, '', '(AlienObelisk=)', 'None']) assert.deepEqual(A.obelisks(none), [])
}
console.log('attack.test.cjs: all tests passed')
