'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S = require('../../web/server/settings.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-settings-'));
const env = {
  JOIN_PASSWORD: 'None', SAVE_GAME_INTERVAL: '30 min', SAVE_ON_STOP: 'Off', SAVE_ON_EMPTY: 'On',
  BACKUP_COUNT: '9', BACKUP_DAYS: '3', GAME_LOG: 'Events', PUBLIC_ADDRESS: 'Hide', LOG_STYLE: 'Plain',
  TZ: 'Europe/Paris', STEAM_MODE: 'Check version', SERVER_RELEASE: '', GAME_PORT: '7790', EOS_DELAY: '10', SR_ENSURE_PERCENT: '100',
  SESSION_NAME: 'MyWorld', WORLD_MISSING: 'Create it', SAVE_GAME_NAME: '',
};

// First start: file created from the environment.
const first = S.load(dir, env);
assert.strictEqual(first.created, true);
assert.strictEqual(first.settings.server.joinPassword, 'none');
assert.strictEqual(first.settings.server.autosave, '30');
assert.strictEqual(first.settings.server.saveOnStop, false);
assert.strictEqual(first.settings.server.snapshots, 9);
assert.strictEqual(first.settings.server.gamePort, 7777, 'the game port is chosen in the interface only: no variable sets it');
assert.strictEqual(first.settings.server.steamMode, 'check');
assert.strictEqual(first.settings.server.worldMissing, 'create');
assert.strictEqual(first.settings.server.world, 'MyWorld');
assert.deepStrictEqual(first.warnings, []);
const file = path.join(dir, 'Web', 'settings.json');
assert.ok(fs.existsSync(file));
if (process.platform !== 'win32') assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'Web')), ['settings.json'], 'no temporary file left');

// Changed in the interface: a variable that did not move in Docker leaves it alone, and the log says that the two differ.
const inPage = S.createStore(dir, env);
inPage.update({ server: { eosDelay: 21 } });
const kept = S.load(dir, env);
assert.strictEqual(kept.settings.server.eosDelay, 21, 'the last change, in the interface, wins');
assert.ok(kept.warnings.some((w) => /^EOS_DELAY says something else in Docker/.test(w)));
// Changed in Docker afterwards: the interface follows, once, and its next change wins again.
const inDocker = S.load(dir, { ...env, EOS_DELAY: '22' });
assert.strictEqual(inDocker.settings.server.eosDelay, 22, 'the last change, in Docker, wins');
assert.ok(inDocker.warnings.some((w) => /^EOS_DELAY was changed in Docker/.test(w)));
assert.deepStrictEqual(S.load(dir, { ...env, EOS_DELAY: '22' }).warnings, [], 'said once, kept in the file');
const unusable = S.load(dir, { ...env, EOS_DELAY: 'soon' });
assert.strictEqual(unusable.settings.server.eosDelay, 22);
assert.ok(unusable.warnings.some((w) => /EOS_DELAY has an unusable value/.test(w)));
// Taken out of Docker: nothing changes. Only read (status.cjs): nothing is written.
assert.strictEqual(S.load(dir, { ...env, EOS_DELAY: '' }).settings.server.eosDelay, 22);
const bytes = fs.readFileSync(file, 'utf8');
assert.strictEqual(S.load(dir, null).settings.server.eosDelay, 22);
assert.strictEqual(fs.readFileSync(file, 'utf8'), bytes);
// A file written before the variables were kept: they are only noted, the settings stay.
const older = JSON.parse(bytes); delete older.docker; fs.writeFileSync(file, JSON.stringify(older));
assert.strictEqual(S.load(dir, { ...env, EOS_DELAY: '23' }).settings.server.eosDelay, 22);
assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).docker.EOS_DELAY, '23');
S.save(dir, first.settings);

// Second start, from a file without the variables of the last time: the file wins.
fs.writeFileSync(file, JSON.stringify({ ...first.settings, docker: undefined }));
const second = S.load(dir, { ...env, JOIN_PASSWORD: 'Required', BACKUP_COUNT: '2' });
assert.strictEqual(second.created, false);
assert.strictEqual(second.settings.server.joinPassword, 'none');
assert.strictEqual(second.settings.server.snapshots, 9);
assert.ok(second.warnings.some((w) => /^JOIN_PASSWORD says something else/.test(w)));
assert.ok(!second.warnings.some((w) => /\bTZ\b/.test(w)));
assert.ok(!second.warnings.some((w) => /SAVE_GAME_INTERVAL/.test(w)), 'a variable equal to the setting is not reported');
// the warning never carries a value
assert.ok(!second.warnings.join(' ').includes('Required'));

// Without variables there is no warning.
assert.deepStrictEqual(S.load(dir, {}).warnings, []);

// Unusable environment values fall back to the default with a warning.
const bad = S.fromEnv({ BACKUP_COUNT: '999', JOIN_PASSWORD: 'maybe' });
assert.strictEqual(bad.settings.server.snapshots, 5);
assert.strictEqual(bad.warnings.length, 2);

// toEnv is the inverse of the environment mapping.
const back = S.toEnv(first.settings);
assert.strictEqual(back.JOIN_PASSWORD, 'None');
assert.strictEqual(back.SAVE_GAME_INTERVAL, '30 min');
assert.strictEqual(back.SAVE_ON_STOP, 'Off');
assert.strictEqual(back.STEAM_MODE, 'Check version');
assert.strictEqual(back.WORLD_MISSING, 'Create it');
assert.deepStrictEqual(S.fromEnv(back).settings.server, first.settings.server);
assert.strictEqual(S.toEnv(S.defaults()).SAVE_GAME_INTERVAL, '15 min');

// Validation is strict.
const bads = [
  { server: { joinPassword: 'maybe' } }, { server: { autosave: '20' } }, { server: { snapshots: 0 } },
  { server: { snapshots: 51 } }, { server: { snapshots: '5' } }, { server: { dailyArchives: 61 } },
  { server: { eosDelay: 121 } }, { server: { gamePort: 80 } }, { server: { gamePort: 8780 } }, { server: { gamePort: 30020 } }, { server: { gamePort: 70000 } }, { server: { gamePort: '7777' } }, { server: { ensurePercent: 101 } }, { server: { saveOnStop: 'On' } },
  { server: { timeZone: 'Mars/Base' } }, { server: { world: '../x' } }, { server: { release: 'a b' } },
  { server: { nope: 1 } }, { nope: {} }, { admins: [] }, { version: 2 }, { web: { extraPlayers: ['123'] } },
  { web: { fogDefault: 'red' } }, { web: { trustedProxies: ['not an ip'] } }, { web: { trustedProxies: ['0.0.0.0/0'] } }, { web: { trustedProxies: ['10.0.0.0/33'] } }, { server: 'x' }, [], null, 'x',
];
for (const b of bads) assert.strictEqual(S.validate(b).ok, false, JSON.stringify(b));
const good = S.validate({
  server: { autosave: 60, snapshots: 12, timeZone: 'Europe/Paris', world: 'My World' },
  web: { extraPlayers: ['76561198000000005', '76561198000000005'], trustedProxies: ['172.17.0.1', '10.0.0.0/8'] },
});
assert.strictEqual(good.ok, true);
assert.strictEqual(good.value.server.autosave, '60');
assert.deepStrictEqual(good.value.web.extraPlayers, ['76561198000000005']);

// Store: update, restartNeeded, admins, atomic persistence.
const store = S.createStore(dir, {});
let r = store.update({ web: { fogDefault: 'black' } });
assert.strictEqual(r.restartNeeded, false);
r = store.update({ server: { snapshots: 10 } });
assert.strictEqual(r.restartNeeded, true);
r = store.update({ server: { snapshots: 10 } });
assert.strictEqual(r.restartNeeded, false);
assert.strictEqual(store.addAdmin('76561198000000002'), true);
assert.strictEqual(store.addAdmin('76561198000000002'), false);
assert.strictEqual(store.addAdmin('abc'), false);
const reread = S.load(dir, {}).settings;
assert.strictEqual(reread.server.snapshots, 10);
assert.strictEqual(reread.web.fogDefault, 'black');
assert.strictEqual(reread.admins[0].steamId, '76561198000000002');
assert.strictEqual(store.removeAdmin('76561198000000002'), true);
assert.strictEqual(store.removeAdmin('76561198000000002'), false);
assert.strictEqual(S.load(dir, {}).settings.admins.length, 0);
const editRevision = 'a'.repeat(64);
store.setWorldEdit('Inactive', editRevision, { bDisableBuildingCosts: false, enemiesHpModifier: 1.5 });
const reopened = S.createStore(dir,{});
assert.deepEqual(reopened.get().worldEdits,[{name:'Inactive',revision:editRevision,settings:{bDisableBuildingCosts:false,enemiesHpModifier:1.5}}]);
reopened.completeWorldEdit('Inactive','Manual.sav');
assert.equal(S.load(dir,{}).settings.server.saveName,'Manual.sav');
assert.deepEqual(S.load(dir,{}).settings.worldEdits,[]);

// A corrupt file is never overwritten.
fs.writeFileSync(file, '{ broken');
assert.throws(() => S.load(dir, {}), /not valid JSON/);
assert.strictEqual(fs.readFileSync(file, 'utf8'), '{ broken');

// An invalid stored field falls back to the default with a warning.
fs.writeFileSync(file, JSON.stringify({ version: 1, server: { snapshots: 999, autosave: '60' } }));
const partial = S.load(dir, {});
assert.strictEqual(partial.settings.server.snapshots, 5);
assert.strictEqual(partial.settings.server.autosave, '60');
assert.strictEqual(partial.warnings.length, 1);

fs.rmSync(dir, { recursive: true, force: true });
// Settings of the interface only need no game restart; the default icons of the map are a web setting.
{ const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-set-web-')); const st = S.createStore(d, {});
  assert.equal(st.get().web.iconsDefault, 'ui');
  assert.equal(st.update({ web: { fogDefault: 'black', iconsDefault: 'game' } }).restartNeeded, false);
  assert.equal(st.update({ server: { webWatchdog: false } }).restartNeeded, false, 'the watch of the interface is read live');
  assert.equal(st.update({ server: { snapshots: 9 } }).restartNeeded, true);
  assert.equal(S.validate({ web: { iconsDefault: 'neon' } }).ok, false);
  fs.rmSync(d, { recursive: true, force: true }); }
console.log('settings.test.cjs: all tests passed');
