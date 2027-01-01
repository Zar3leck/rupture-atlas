'use strict'
// Automatic restarts: the next one from a plan, on the clock of the server.
const R = require('../../web/server/restart-plan.cjs'), a = require('node:assert/strict')
const P=p=>R.change(R.defaults(),p),u=s=>Date.parse(s);
const iso=(p,t,z='Europe/Paris')=>{const n=R.next(p,u(t),z);return n===null?null:new Date(n).toISOString()};
a.equal(iso(R.defaults(),'2027-01-01T15:00:00Z'),null);
a.deepEqual(R.timesOf(P({mode:'every',hours:6,from:'07:30'})),['01:30','07:30','13:30','19:30']);
a.equal(iso(P({mode:'every'}),'2027-01-01T15:40:00Z'),'2027-01-01T17:00:00.000Z');
a.equal(iso(P({mode:'times',times:['05:00']}),'2027-01-01T04:00:00Z'),'2027-01-02T04:00:00.000Z','strictly after');
a.equal(iso(P({mode:'times',times:['05:00'],days:[1]}),'2027-01-01T15:00:00Z'),'2027-01-04T04:00:00.000Z','Monday');
a.equal(iso(P({mode:'times',times:['02:30']}),'2027-03-27T12:00:00Z'),'2027-03-28T01:30:00.000Z','spring');
a.equal(iso(P({mode:'times',times:['05:00']}),'2027-03-28T02:00:00Z'),'2027-03-28T03:00:00.000Z');
a.equal(iso(P({mode:'times',times:['23:30']}),'2027-01-01T12:00:00Z','Asia/Tokyo'),'2027-01-01T14:30:00.000Z');
a.equal(iso(P({mode:'times',times:['23:30']}),'2027-01-01T12:00:00Z','Nope'),'2027-01-01T23:30:00.000Z');
for(const b of [{mode:'x'},{hours:5},{hours:0},{from:'24:00'},{times:[]},{times:['6:00']},{days:[]},{days:[7]},{x:1},null,[]])a.equal(P(b),null);
a.deepEqual(R.load({mode:'times',times:['99:99'],hours:8}),{...R.defaults(),mode:'times',hours:8});console.log('restart-plan.test.cjs: times, days, time zones, summer time, checks: passed')
