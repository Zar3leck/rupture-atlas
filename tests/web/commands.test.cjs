'use strict'
// Commands typed in the chat of the game: reading, rights, confirmation of the account, and what each one asks of the routes.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const C = require('../../web/server/commands.cjs'), M = require('../../web/server/module-settings.cjs')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-commands-')), en = JSON.parse(fs.readFileSync(path.join(__dirname, '../../web/public/i18n/en.json'), 'utf8'))
const ADM = '76561198000000001', NOV = '76561198000000002', ELA = '76561198000000003'
;(async () => {
  assert.deepEqual(C.parse('/Give  me Titanium Bar 50'), { id: 'give', args: ['me', 'Titanium', 'Bar', '50'], name: 'give' })
  assert.equal(C.parse('/wave').id, 'wave'); assert.equal(C.parse('/wave fire').id, 'wavecontrol'); for (const bad of ['/', '/wavecontrol', '/constructor', '/nope']) assert.equal(C.parse(bad).id, null, bad)
  const names = [['Titanium', 1], ['Titane', 1], ['Titanium Bar', 2], ['Élan', 3]]
  assert.equal(C.pick(names, 'TITANE').value, 1); assert.equal(C.pick(names, 'elan').value, 3); assert.equal(C.pick(names, 'titanium b').value, 2); assert.equal(C.pick(names, 'tita').many.length, 2); assert.deepEqual(C.pick(names, '?'), {}); assert.equal(C.pick(names, 'bar of titan').value, 2)

  const asked = [], said = []; let answer = () => ({}), settings = M.defaults(), t = 1e12, restarts = [], online
  const reset = () => { online = [{ id: ADM, name: 'Boss', number: 1, position: { x: 1, y: 2, z: 3 } }, { id: NOV, name: 'Nova', number: 2, position: { x: 40, y: 50, z: 60 } }, { id: ELA, name: 'Élan Vital', number: 3, position: null }] }
  reset()
  const make = () => C.createCommands({ dir, now: () => t, world: () => 'W', rights: () => settings, players: async () => online, items: [{ id: 'I_Ti', name: { en: 'Titanium', fr: 'Titane' } }, { id: 'I_TiBar', name: { en: 'Titanium Bar', fr: 'Barre de titane' } }, { id: 'I_RodA', name: { en: 'Rod' } }, { id: 'I_RodB', name: { en: 'Rod' } }],
    itemName: (i) => i, text: (k, ...v) => (k in en ? en[k].replace(/\{(\d)\}/g, (m, i) => v[i]) : null), access: async (id) => ({ role: id === ADM ? 'admin' : 'player' }),
    gauges: async () => ({ shield: [40, 75], calories: [95, 100], hydration: [100, 100], toxicity: [12, 100] }), restart: async (m) => restarts.push(m), announce: async (x) => said.push(x),
    call: async (method, p, body) => { asked.push([p.replace('/api/admin/', ''), body]); return answer(body) } })
  let K = make()
  const type = async (text, who = ADM, more) => { asked.length = 0; return (await K.run({ steamId: who, key: 'epic-' + who, name: 'x', text, wave: 65, ...more })).map((l) => l.text) }

  // Open to everybody: no confirmation. Not in the game's list of accounts: nothing but those.
  assert.deepEqual(await type('/wave', NOV), ['Next wave warning in 1:05.']); assert.match((await type('/wave', NOV, { wave: -1 }))[0], /in progress/); assert.match((await type('/where', 'abc'))[0], /not ready/); assert.match((await type('/foo', NOV))[0], /Unknown command: \/foo/)
  assert.match((await type('/kill', NOV))[0], /may not use/); assert.match((await type('/home', NOV))[0], /may not use/); assert.match((await type('/kill', 'EPIC'))[0], /may not use/); assert.equal(asked.length, 0)
  assert.ok(!(await type('/help', NOV))[0].includes('/kill')); assert.ok((await type('/help', ADM))[0].includes('/kill')); assert.match((await type('/help give', ADM))[0], /^\/give .* · Gives an item/); assert.equal((await type('/help wave', ADM)).length, 2)

  // Reserved: nothing is done before the account is confirmed on the page; another computer with the same account is asked again.
  assert.match((await type('/kill'))[0], /confirm/); assert.equal(asked.length, 0); assert.equal(K.asks(NOV), false); assert.equal(K.asks(ADM), true)
  t += 11 * 60000; assert.equal(K.asks(ADM), false); assert.equal(K.answer(ADM, true), false); await type('/kill'); assert.equal(K.knows(ADM), false); assert.equal(K.answer(ADM, true), true); assert.deepEqual([K.knows(ADM), K.knows(NOV), K.knows('constructor')], [true, false, false]); assert.equal(K.answer(ADM, true), false)
  assert.match((await type('/kill'))[0], /killed/); assert.deepEqual(asked, [['enemies', { action: 'kill-all' }]])
  assert.match((await type('/kill', ADM, { key: 'other' }))[0], /confirm/); assert.equal(K.answer(ADM, false), true); assert.match((await type('/kill', ADM, { key: 'other' }))[0], /may not use/); assert.equal(K.asks(ADM), false); assert.match((await type('/kill'))[0], /killed/, 'the first computer keeps its right')
  assert.match((await type('/kill', ADM, { key: '' }))[0], /may not use/); K = make(); assert.match((await type('/kill'))[0], /killed/, 'kept after a restart of the interface'); assert.ok(!fs.readFileSync(path.join(dir, 'command-players.json'), 'utf8').includes('epic'), 'only a fingerprint is kept')

  // Items: who, name in any language, amount, and what did not fit.
  answer = (b) => ({ items: [{ got: b.action === 'add' ? Math.min(b.amount, 30) : 0 }] })
  assert.deepEqual(await type('/give titane 50'), ['Boss: +30 I_Ti out of 50, the inventory is full.']); assert.deepEqual(asked[0][1], { player: 1, item: 'I_Ti', action: 'add', amount: 50 })
  assert.deepEqual(await type('/give Nova barre de titane'), ['Nova: +1 I_TiBar']); assert.equal((await type('/give all titanium 2')).length, 3); assert.deepEqual(await type('/take me titanium 5'), ['Boss does not carry I_Ti.'])
  answer = () => ({ items: [{ got: 0 }] }); assert.match((await type('/give titanium 9'))[0], /full, I_Ti not added/)
  for (const bad of ['/give', '/give 50', '/give titanium 0', '/give titanium 99999']) { assert.match((await type(bad))[0], /Type:|No item/, bad); assert.equal(asked.length, 0) }
  assert.match((await type('/give gold 2'))[0], /No item named gold/); assert.match((await type('/give ti 2'))[0], /Several items/)

  await type('/give rod 3'); assert.equal(asked[0][1].item, 'I_RodA', 'two items with the same name');

  // Gauges: only what is missing, by steps of 10.
  answer = () => ({}); await type('/heal Nova'); assert.deepEqual(asked.map((a) => a[1]), [{ player: 2, gauge: 'health', action: 'heal' }, { player: 2, gauge: 'shield', action: 'add', amount: 40 }])
  await type('/feed me hydration'); assert.ok(!asked.some((a) => a[1].gauge !== 'hydration')); asked.length = 0; await type('/feed me calories'); assert.deepEqual(asked.map((a) => a[1].gauge), ['calories']); asked.length = 0; await type('/heal me health'); assert.deepEqual(asked.map((a) => a[1].gauge), ['health']); asked.length = 0;
  await type('/feed'); assert.deepEqual(asked.map((a) => a[1].gauge), ['calories']); await type('/cure'); assert.deepEqual(asked[0][1], { player: 1, gauge: 'toxicity', action: 'remove', amount: 20 }); assert.match((await type('/heal Zoe'))[0], /No player online/)

  // Moves: home kept for each world, back to where the player was, never to or from an unknown place.
  assert.match((await type('/home'))[0], /no home yet/); assert.match((await type('/back'))[0], /nowhere/); await type('/sethome'); online[0].position = { x: 9, y: 9, z: 9 }
  assert.deepEqual(await type('/home'), ['You are there.']); assert.deepEqual(asked[0], ['teleport', { player: 1, x: 1, y: 2, height: 3, near: false }]); await type('/back'); assert.equal(asked[0][1].x, 9)
  await type('/tp nov'); assert.deepEqual(asked[0][1], { player: 1, x: 40, y: 50, height: 60, near: true }); await type('/bring Nova'); assert.deepEqual([asked[0][1].player, asked[0][1].x], [2, 9]); assert.match((await type('/tp elan'))[0], /Position unknown/); assert.match((await type('/tp me'))[0], /Type:/)
  answer = () => { throw Object.assign(new Error('x'), { code: 'teleport_hole' }) }; assert.equal((await type('/home'))[0], en.err_teleportHole); answer = () => { throw new Error('boom') }; assert.match((await type('/home'))[0], /refused/); answer = () => ({})

  // The rest.
  await type('/wave Fire'); assert.deepEqual(asked[0], ['wave', { action: 'start-heat' }]); assert.match((await type('/wave constructor'))[0], /Type:/); await type('/enemies off'); assert.deepEqual(asked[0][1], { action: 'off' }); await type('/protect'); assert.deepEqual(asked[0][1], { action: 'protect', player: 1, radius: 30 }); await type('/protect off'); assert.deepEqual(asked[0][1], { action: 'on' })
  assert.deepEqual(await type('/say Hi <b>all'), []); assert.deepEqual(said, ['Hi ball']); await type('/restart 10'); await type('/restart cancel'); assert.deepEqual(restarts, [10, null]); for (const bad of ['0', '61', '-1', 'x', '']) assert.match((await type('/restart ' + bad))[0], /Type:/)

  // From the page: Steam has said who it is, so nothing to confirm; the rights are the same. Away from the game, only what needs no character.
  const page = async (text, who = ADM) => { asked.length = 0; return (await K.run({ web: true, steamId: who, key: '', name: 'x', text, wave: null })).map((l) => l.text) }
  K = make(); fs.rmSync(path.join(dir, 'command-players.json'), { force: true }); answer = () => ({})
  assert.match((await page('/shield'))[0], /Boss: shield/); assert.deepEqual(asked.map((a) => a[1].gauge), ['shield']); assert.equal(K.asks(ADM), false); assert.match((await page('/shield', NOV))[0], /may not use/); assert.equal(asked.length, 0)
  await page('/heal #2'); assert.equal(asked[0][1].player, 2); await page('/heal #99'); assert.equal(asked.length, 0); await page('/give #2 I_TiBar 4'); assert.deepEqual([asked[0][1].item, asked[0][1].amount], ['I_TiBar', 4]); asked.length = 0; await page('/give #2 titanium 3'); assert.deepEqual([asked[0][1].player, asked[0][1].amount], [2, 3])
  online = online.filter((p) => p.id !== ADM); assert.match((await page('/heal'))[0], /not ready/); assert.match((await page('/home'))[0], /not ready/); assert.match((await page('/tp Nova'))[0], /not ready/); assert.match((await page('/give titanium'))[0], /not ready/); assert.equal(asked.length, 0)
  await page('/heal Nova'); assert.equal(asked[0][1].player, 2); await page('/kill'); assert.equal(asked.length, 1); assert.match((await type('/kill'))[0], /confirm|not ready/); reset()

  // Rights changed by the settings, checked there.
  settings = M.change(settings, { rights: { home: { players: [NOV] }, kill: { who: 'off' } } }); assert.match((await type('/home', NOV))[0], /confirm/); assert.match((await type('/home', ELA))[0], /may not use/); assert.match((await type('/kill'))[0], /turned off/)
  for (const bad of [{ rights: { nope: {} } }, { rights: { kill: { who: 'me' } } }, { rights: { kill: { players: ['1'] } } }, { rights: { kill: { x: 1 } } }, { rights: 1 }, { commands: 'yes' }]) assert.equal(M.change(settings, bad), null)
  const again = M.load(JSON.parse(JSON.stringify(settings))); assert.deepEqual(again.rights.home, { who: 'chosen', players: [NOV] }); assert.equal(M.load({ enabled: true }).rights.give.who, 'admins'); assert.match(M.render(settings), /commands=on/)
  for (const c of C.CATALOG) assert.ok(en['cmd_' + c.id], c.id)
  fs.rmSync(dir, { recursive: true, force: true })
  console.log('commands.test.cjs: reading, rights, confirmation, items, gauges, moves, settings: passed')
})().catch((e) => { console.error(e); process.exit(1) })
