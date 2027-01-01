'use strict';
// Tests of gamesettings.cjs and management.cjs with a fake game control service. No game, no network.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const gs = require('../../web/server/gamesettings.cjs');
const { createManagement, MANAGER } = require('../../web/server/management.cjs');

// Answer of GetSessionCustomGameSettings measured on build 27247824, CRLF and tabs included.
const GAME = { survivalStatsDepletionRate: 1, enemiesHpModifier: 1, enemiesDamageDoneModifier: 1, pointsToLevelUpCorporationsMultiplier: 1, corporationStartLevel: 1,
  playerStartProgressionLevel: 1, enemiesAmount: 'Normal', baseAttackFrequency: 'Normal', fireWaveFrequency: 'Normal', deathPenalty: 'Normal', bDisableAllEnemies: false,
  bDisableBuildingCosts: false, bDisableBuildingStability: false, bGodMode: false, bDisableAllCraftingAndUnlocksCosts: false, bPassiveEnemies: false, bDisableBaseAttacks: false,
  bInfiniteStamina: false, bUnlockAllInventorySlots: false, bDisablePowerRequirement: false, bRandomizeEnemiesSpawn: false, bCustomGameSettingsApplied: false };
const reply = JSON.stringify({ saveName: 'AutoSave0.sav', settings: GAME, bHasMetadata: true, bIsIncompatible: false, bCustomGame: false }, null, '\t').replace(/\n/g, '\r\n');

(async () => {
  // ---- gamesettings.cjs
  assert.strictEqual(gs.SCHEMA.length, 21);
  assert.ok(!gs.KEYS.includes('bCustomGameSettingsApplied'));
  const cur = gs.fromGame(GAME);
  assert.strictEqual(Object.keys(cur).length, 21, 'bCustomGameSettingsApplied dropped');
  assert.throws(() => gs.fromGame({ ...GAME, enemiesAmount: 3 }), (e) => e.field === 'enemiesAmount');
  assert.throws(() => gs.fromGame(null), (e) => e.field === 'settings');
  const m = gs.merge(cur, { bDisableBuildingCosts: true, enemiesHpModifier: 2.5, deathPenalty: 'Hard', fireWaveFrequency: 'Normal' });
  assert.deepStrictEqual(m.changed, ['bDisableBuildingCosts', 'enemiesHpModifier', 'deathPenalty'], 'an unchanged value is not a change');
  for (const [changes, field] of [[{ enemiesHpModifier: 0 }, 'enemiesHpModifier'], [{ enemiesHpModifier: 5.1 }, 'enemiesHpModifier'], [{ enemiesHpModifier: 1.25 }, 'enemiesHpModifier'],
    [{ enemiesHpModifier: '2' }, 'enemiesHpModifier'], [{ playerStartProgressionLevel: 4 }, 'playerStartProgressionLevel'], [{ baseAttackFrequency: 'Daily' }, 'baseAttackFrequency'],
    [{ bGodMode: 1 }, 'bGodMode'], [{ __proto__: 1, x: 1 }, 'x'], [[], 'settings'], [null, 'settings']]) {
    assert.throws(() => gs.merge(cur, changes), (e) => e instanceof gs.SettingsError && e.field === field, JSON.stringify(changes));
  }
  assert.strictEqual(gs.merge(cur, { enemiesHpModifier: 0.1 }).settings.enemiesHpModifier, 0.1);
  assert.strictEqual(gs.merge(cur, { enemiesHpModifier: 5 }).settings.enemiesHpModifier, 5);
  const sent = JSON.parse(gs.toOverrides(m.settings));
  assert.deepStrictEqual(Object.keys(sent), gs.KEYS);
  assert.strictEqual(sent.bDisableBuildingCosts, true);
  const pub = gs.publicSchema();
  assert.ok(pub.every((x) => x.key && x.group && x.kind && typeof x.editable === 'boolean'));
  assert.deepStrictEqual(pub.find((x) => x.key === 'baseAttackFrequency').values, ['Rarely', 'Normal', 'Often', 'OncePerUpgrade']);
  assert.deepStrictEqual(['min', 'max', 'step'].map((k) => pub.find((x) => x.key === 'enemiesHpModifier')[k]), [0.1, 5, 0.1]);

  // ---- management.cjs, fake control service
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-mgmt-'));
  const cipher = 'A'.repeat(683) + '=';
  fs.writeFileSync(path.join(dir, 'Password.json'), JSON.stringify({ password: cipher }));
  const calls = []; let level = 'start'; let inFlight = 0; let maxInFlight = 0; let loadAnswer = 'SESSIONSTARTING';
  const fetchImpl = async (url, opts) => {
    assert.strictEqual(url, 'http://127.0.0.1:7777/remote/object/call', 'single calls only, never /remote/batch');
    const body = JSON.parse(opts.body); calls.push(body);
    inFlight += 1; maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setImmediate(r));
    inFlight -= 1;
    const ok = (v) => ({ ok: true, text: async () => JSON.stringify({ ReturnValue: v }) });
    const { objectPath: o, functionName: f, parameters: p } = body;
    if (f === 'GetCurrentLevelName') return ok(p.WorldContextObject.includes('ChimeraMain') ? (level === 'world' ? 'ChimeraMain' : '') : (level === 'start' ? 'DedicatedServerStart' : ''));
    if (f === 'GetGameState') return ok(level === 'world' ? '/Game/Chimera/Maps/ChimeraMain/ChimeraMain.ChimeraMain:PersistentLevel.GS_GameStateBase_C_2147476753' : '');
    // Live answer measured on 14 December 2026: C++ names, capital first letter except the booleans.
    if (f === 'GetCustomGameSettings') return ok(Object.fromEntries(Object.entries({ ...GAME, bDisableBuildingCosts: true }).map(([k, v]) => [/^b[A-Z]/.test(k) ? k : k[0].toUpperCase() + k.slice(1), v])));
    if (o !== MANAGER) return { ok: false, status: 400, text: async () => 'no' };
    if (f === 'CheckPassword') return ok(p.InPassword === cipher ? 'PASSWORDMATCHING:abcdefghijkl' : 'PASSWORDINCORRECT');
    if (f === 'GetSessionCustomGameSettings') return ok(p.InToken === 'abcdefghijkl' ? reply : '');
    if (f === 'StartCustomSession') return ok(p.InToken === 'abcdefghijkl' ? 'SESSIONSTARTING' : 'INVALIDTOKEN');
    if (f === 'LoadCustomSessionSave') return ok(p.InToken === 'abcdefghijkl' ? loadAnswer : 'INVALIDTOKEN');
    return { ok: false, status: 400, text: async () => 'unexpected' };
  };
  const mg = createManagement({ dir, fetchImpl });
  assert.strictEqual(await mg.level(), 'start');
  assert.strictEqual(await mg.liveSettings(), null, 'no world, no live settings');
  const r = await mg.read('MyWorld', 'AutoSave0.sav');
  assert.deepStrictEqual([r.customGame, r.incompatible, r.hasMetadata, r.settings.fireWaveFrequency], [false, false, true, 'Normal']);
  assert.strictEqual(await mg.apply('MyWorld', 'AutoSave0.sav', gs.toOverrides(m.settings)), 'SESSIONSTARTING');
  const overrides = gs.toOverrides({...m.settings, bDisableBuildingCosts:true});
  assert.equal(await mg.startCustom('First Custom', overrides, await mg.authenticate()), 'SESSIONSTARTING');
  assert.deepEqual(calls.at(-1), {objectPath:MANAGER, functionName:'StartCustomSession',
    parameters:{NewSessionName:'First Custom', InOverrides:overrides, InToken:'abcdefghijkl'}});
  loadAnswer = 'INVALIDCUSTOMGAMESETTINGS';
  assert.strictEqual(await mg.apply('MyWorld', 'AutoSave0.sav', '{}'), 'INVALIDCUSTOMGAMESETTINGS');
  level = 'world';
  assert.strictEqual(await mg.level(), 'world');
  const live = await mg.liveSettings();
  assert.strictEqual(live.bDisableBuildingCosts, true);
  assert.deepStrictEqual([live.survivalStatsDepletionRate, live.fireWaveFrequency, live.SurvivalStatsDepletionRate], [1, 'Normal', undefined], 'live names as in the save');
  assert.deepStrictEqual(Object.keys(gs.fromGame(live)), gs.KEYS);
  level = 'none';
  assert.strictEqual(await mg.level(), null);
  await Promise.all([mg.level(), mg.level(), mg.read('MyWorld', 'AutoSave0.sav')]);
  assert.strictEqual(maxInFlight, 1, 'one call at a time');
  // Only the listed functions reach the game; the password goes to CheckPassword only.
  const used = new Set(calls.map((c) => c.functionName));
  assert.deepStrictEqual([...used].sort(), ['CheckPassword', 'GetCurrentLevelName', 'GetCustomGameSettings', 'GetGameState', 'GetSessionCustomGameSettings', 'LoadCustomSessionSave', 'StartCustomSession']);
  assert.ok(calls.filter((c) => JSON.stringify(c).includes(cipher)).every((c) => c.functionName === 'CheckPassword'));
  // A wrong or missing Password.json: refused before any game call.
  fs.writeFileSync(path.join(dir, 'Password.json'), JSON.stringify({ password: '' }));
  const before = calls.length;
  await assert.rejects(mg.read('MyWorld', 'AutoSave0.sav'), (e) => e.code === 'no_admin_password');
  assert.strictEqual(calls.length, before);
  fs.writeFileSync(path.join(dir, 'Password.json'), JSON.stringify({ password: 'B'.repeat(683) + '=' }));
  await assert.rejects(mg.read('MyWorld', 'AutoSave0.sav'), (e) => e.code === 'password_refused' && !String(e.message + e.detail).includes('B'.repeat(20)));
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('management.test.cjs: all tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
