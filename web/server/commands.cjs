'use strict';
// Commands typed by the players in the chat of the game. The server module hides the message from everybody and hands it
// over; here it is read, the right to use it is checked, and it is done by the routes of the interface, with all their checks. The answer
// goes to the player alone.
// Who types: the account number the game gives is declared by the game of the player, and the server never checks it. So a command that
// is not open to all needs more: the person signed in with Steam on the interface says once "yes, it is me in the game". What is kept is
// that account with a fingerprint of the other identifier sent at the connection. Another computer that claims the same account has
// another fingerprint: it is asked again.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// who: default right. all: everybody · chosen: the administrators and the players picked · admins · off.
const CATALOG = [
  { id: 'help', usage: '/help [command]', example: '/help give', who: 'all' },
  { id: 'wave', usage: '/wave', example: '/wave', who: 'all' },
  { id: 'where', usage: '/where', example: '/where', who: 'all' },
  { id: 'sethome', usage: '/sethome', example: '/sethome', who: 'chosen' },
  { id: 'home', usage: '/home', example: '/home', who: 'chosen' },
  { id: 'back', usage: '/back', example: '/back', who: 'chosen' },
  { id: 'tp', usage: '/tp player', example: '/tp Nova', who: 'chosen' },
  { id: 'bring', usage: '/bring player', example: '/bring Nova', who: 'admins' },
  { id: 'give', usage: '/give [me|player|all] item [amount]', example: '/give me titanium bar 50', who: 'admins' },
  { id: 'take', usage: '/take [me|player|all] item [amount]', example: '/take Nova titanium bar 50', who: 'admins' },
  { id: 'heal', usage: '/heal [me|player|all] [health]', example: '/heal all', who: 'admins' },
  { id: 'shield', usage: '/shield [me|player|all]', example: '/shield me', who: 'admins' },
  { id: 'feed', usage: '/feed [me|player|all] [calories|hydration]', example: '/feed Nova', who: 'admins' },
  { id: 'cure', usage: '/cure [me|player|all]', example: '/cure me', who: 'admins' },
  { id: 'protect', usage: '/protect [me|player|off]', example: '/protect me', who: 'admins' },
  { id: 'wavecontrol', usage: '/wave fire|cold|pause|resume|next|calm', example: '/wave fire', who: 'admins' },
  { id: 'enemies', usage: '/enemies on|off', example: '/enemies off', who: 'admins' },
  { id: 'kill', usage: '/kill', example: '/kill', who: 'admins' },
  { id: 'say', usage: '/say text', example: '/say Meeting at the base', who: 'admins' },
  { id: 'save', usage: '/save', example: '/save', who: 'admins' },
  { id: 'restart', usage: '/restart minutes|cancel', example: '/restart 10', who: 'admins' },
];
const WHO = ['all', 'chosen', 'admins', 'off'];
const WAVE = { fire: 'start-heat', cold: 'start-cold', pause: 'pause', resume: 'resume', next: 'next-stage', calm: 'to-calm' };
// Errors of the routes whose words in the page have another name.
const WORDS = { game_offline: 'gameState', game_error: 'gameNoAnswer', already_paused: 'waveAlreadyPaused', not_paused: 'waveNotPaused', paused: 'wavePaused', stage_ending: 'waveStageEnding' };
// Commands that move the player who types them, or read where they are: never from the page without being in the game.
const SELF = new Set(['where', 'sethome', 'home', 'back', 'tp', 'bring']);
const PROTECT_RADIUS = 30, MAX_RESTART = 60, PENDING_MS = 10 * 60000;

/** Without accents, capitals or marks: what is typed is compared this way. */
const plain = (s) => String(s).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** {id, args} of a text that begins with "/". id null when there is no such command. */
function parse(text) {
  const [first = '', ...args] = text.slice(1).trim().split(/\s+/);
  const name = first.toLowerCase();
  if (name === 'wave' && args.length) return { id: 'wavecontrol', args, name };
  return { id: name !== 'wavecontrol' && CATALOG.some((c) => c.id === name) ? name : null, args, name };
}
/** The one entry meant by what was typed, among [[name, value]]: the exact name first, then the only name that begins so, then the only
 *  one that holds it, then the only one with all the words typed, in any order ("bar titan"). {value} or {many: [names], values} or {}. */
function pick(entries, typed) {
  const want = plain(typed);
  if (!want) return {};
  const parts = want.split(' ').filter((w, i, all) => w.length > 2 || all.length === 1);
  const words = (n) => parts.length > 0 && parts.every((w) => n.split(' ').some((x) => x.startsWith(w)));
  for (const test of [(n) => n === want, (n) => n.startsWith(want), (n) => n.includes(want), words]) {
    const found = new Map(entries.filter(([n]) => test(plain(n))).map(([n, v]) => [v, n]));
    if (found.size === 1) return { value: [...found.keys()][0] };
    if (found.size) return { many: [...found.values()].slice(0, 4), values: [...found.keys()].slice(0, 4) };
  }
  return {};
}

/**
 * players: async () => [{id, name, number, position}] online · call: async (method, path, body) => answer of a route, as an administrator,
 * throws an error with a code · gauges: async (id) => {gauge: [value, max]} · access: async (steamId) => {role} or null · items: [{id, name:
 * {language: text}}] · rights: () => {on, rights: {id: {who, players}}} · text: (key, ...values) => words, or null without that key · world: () => name · dir: folder
 * of the kept files · restart: async (minutes, or null to cancel) · announce: async (text).
 */
function createCommands({ players, call, gauges, access, items, rights, text, itemName, language = () => 'en', world, dir, restart, announce, log = () => {}, now = Date.now }) {
  const files = { homes: path.join(dir, 'command-homes.json'), known: path.join(dir, 'command-players.json') };
  const read = (f) => { try { const d = JSON.parse(fs.readFileSync(f, 'utf8')); return d && typeof d === 'object' && !Array.isArray(d) ? d : {}; } catch { return {}; } };
  const keep = (f, d) => { fs.mkdirSync(dir, { recursive: true }); const tmp = `${f}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(d), { mode: 0o600 }); fs.renameSync(tmp, f); };
  // The language of the messages and English first, then the others: a word of another language never makes a name unclear.
  const namesIn = (test) => items.flatMap((i) => Object.entries(i.name || {}).filter(([l, n]) => n && test(l)).map(([, n]) => [n, i.id]));
  const find = (typed) => { const own = language(), first = pick(namesIn((l) => l === own || l === 'en'), typed); return first.value || first.many ? first : pick(namesIn(() => true), typed); };
  const back = new Map(), busy = new Set(), pending = new Map(), refused = new Set();
  const print = (c) => crypto.createHash('sha256').update(`${c.steamId}\n${c.key}`).digest('hex');
  class Said extends Error { constructor(...lines) { super('said'); this.lines = lines; } }
  const say = (key, ...v) => new Said({ text: text(key, ...v), color: 'orange' });

  async function allowed(id, c) {
    const r = rights().rights[id];
    if (!r || r.who === 'off') return 'off';
    if (r.who === 'all') return 'yes';
    if (!/^7656119\d{10}$/.test(c.steamId)) return 'no';
    const role = (await access(c.steamId))?.role;
    return role === 'admin' || (r.who === 'chosen' && r.players.includes(c.steamId)) ? 'known' : 'no';
  }
  const confirmed = (c) => Boolean(c.key) && read(files.known)[c.steamId] === print(c);

  async function target(typed, me, online, { all = false } = {}) {
    const t = (typed || 'me').toLowerCase();
    if (t === 'me') { if (!me) throw say('cr_notReady'); return [me]; }
    // The page names a player by number: two of them may have the same name.
    if (/^#\d{1,4}$/.test(t)) { const p = online.find((x) => x.number === Number(t.slice(1))); if (p) return [p]; }
    if (t === 'all' && all) return online;
    const r = pick(online.map((p) => [p.name, p]), typed);
    if (r.value) return [r.value];
    throw r.many ? say('cr_manyPlayers', r.many.join(', ')) : say('cr_noPlayer', typed);
  }
  /** "[who] item [amount]": the first word is a player only when something is left for the item. */
  async function request(args, me, online, usage) {
    const a = [...args];
    const amount = a.length > 1 && /^\d{1,5}$/.test(a.at(-1)) ? Number(a.pop()) : 1;
    let who = null;
    if (a.length > 1) {
      const first = a[0].toLowerCase();
      if (first === 'me' || first === 'all' || /^#\d+$/.test(first) || online.some((p) => plain(p.name) === plain(first))) who = await target(a.shift(), me, online, { all: true });
    }
    if (!a.length || amount < 1 || amount > 10000) throw say('cr_usage', usage);
    if (!who) who = await target('me', me, online);
    // The page sends the item itself, never a name that two items could share.
    const exact = items.find((i) => i.id === a.join(' '));
    if (exact) return { who, item: exact.id, amount };
    const r = find(a.join(' '));
    // Two items of the game have the very same name (Titanium Rod): typing it whole gives the first one.
    const same = r.many && r.many.every((n) => plain(n) === plain(a.join(' '))) ? r.values[0] : null;
    if (r.many && !same) throw say('cr_manyItems', [...new Set(r.values.map(itemName))].join(', '));
    if (!r.value && !same) throw say('cr_noItem', a.join(' '));
    return { who, item: r.value || same, amount };
  }
  async function move(p, to, me) {
    if (!p.position || !to) throw say('cr_noPosition');
    await call('POST', '/api/admin/teleport', { player: p.number, x: to.x, y: to.y, height: to.z, near: to.near === true });
    back.set(p.id, { ...p.position, world: world() });
    return [p === me ? text('cr_moved') : text('cr_movedOther', p.name)];
  }
  async function fill(p, list) {
    const g = await gauges(p.id);
    for (const gauge of list) {
      const [value, max] = g?.[gauge] || [0, null], left = Math.min(200, Math.ceil(((max ?? 100) - value) / 10) * 10);
      if (left >= 10) await call('POST', '/api/admin/vitals/live', { player: p.number, gauge, action: 'add', amount: left });
    }
  }
  /** The gauge named last, for that one alone: "/feed me calories". Taken off args; null when none is named. */
  const only = (args, list) => { const g = (args.at(-1) || '').toLowerCase(); if (!list.includes(g)) return null; args.pop(); return g; };
  const filled = async (who, gauge, act) => { const out = []; for (const p of who) { await act(p); out.push(text('cr_filled', p.name, text('vit_' + gauge))); } return out; };
  const each = async (who, act, key) => { const out = []; for (const p of who) { await act(p); out.push(text(key, p.name)); } return out; };

  const DO = {
    help: async (args, c) => {
      const mine = [];
      for (const x of CATALOG) if (['yes', 'known'].includes(await allowed(x.id, c))) mine.push(x);
      const want = (args[0] || '').replace(/^\//, '').toLowerCase();
      if (!want) return [text('cr_help', mine.filter((x) => x.id !== 'wavecontrol').map((x) => '/' + x.id).join('  ')), text('cr_helpOne')];
      const found = mine.filter((x) => x.id === want || (want === 'wave' && x.id === 'wavecontrol'));
      if (!found.length) throw say('cr_unknown', '/' + want);
      return found.map((x) => `${x.usage} · ${text('cmd_' + x.id)}`);
    },
    wave: async (args, c) => [c.wave === null ? text('cr_waveUnknown') : c.wave < 0 ? text('cr_waveNow') : text('cr_waveIn', `${Math.floor(c.wave / 60)}:${String(Math.floor(c.wave % 60)).padStart(2, '0')}`)],
    where: async (args, c, me) => { if (!me.position) throw say('cr_noPosition'); return [`X ${Math.round(me.position.x)} · Y ${Math.round(me.position.y)} · Z ${Math.round(me.position.z)}`]; },
    sethome: async (args, c, me) => {
      if (!me.position) throw say('cr_noPosition');
      const d = read(files.homes), w = world(), { x, y, z } = me.position;
      keep(files.homes, { ...d, [w]: { ...d[w], [me.id]: { x, y, z } } });
      return [text('cr_homeSet')];
    },
    home: async (args, c, me) => { const h = read(files.homes)[world()]?.[me.id]; if (!h) throw say('cr_noHome'); return move(me, h, me); },
    back: async (args, c, me) => { const b = back.get(me.id); if (!b || b.world !== world()) throw say('cr_noBack'); return move(me, b, me); },
    tp: async (args, c, me, online) => {
      if (!args.length) throw say('cr_usage', '/tp player');
      const [p] = await target(args.join(' '), me, online);
      if (p === me) throw say('cr_usage', '/tp player');
      return move(me, p.position && { ...p.position, near: true }, me);
    },
    bring: async (args, c, me, online) => {
      if (!args.length) throw say('cr_usage', '/bring player');
      const [p] = await target(args.join(' '), me, online);
      if (p === me) throw say('cr_usage', '/bring player');
      return move(p, me.position && { ...me.position, near: true }, me);
    },
    // The game adds all or nothing, and an open stack is filled first: the route counts again and gives what fits.
    give: async (args, c, me, online) => {
      const { who, item, amount } = await request(args, me, online, '/give [me|player|all] item [amount]'), out = [];
      for (const p of who) {
        const got = (await call('POST', '/api/admin/inventory/live', { player: p.number, item, action: 'add', amount })).items?.[0]?.got ?? 0;
        out.push(got >= amount ? text('cr_gave', got, itemName(item), p.name) : got ? text('cr_gavePart', got, amount, itemName(item), p.name) : text('cr_full', p.name, itemName(item)));
      }
      return out;
    },
    take: async (args, c, me, online) => {
      const { who, item, amount } = await request(args, me, online, '/take [me|player|all] item [amount]'), out = [];
      for (const p of who) {
        const got = (await call('POST', '/api/admin/inventory/live', { player: p.number, item, action: 'remove', amount })).items?.[0]?.got ?? 0;
        out.push(got ? text('cr_took', got, itemName(item), p.name) : text('cr_tookNone', p.name, itemName(item)));
      }
      return out;
    },
    heal: async (args, c, me, online) => {
      const one = only(args, ['health']), who = await target(args.join(' '), me, online, { all: true });
      const heal = (p) => call('POST', '/api/admin/vitals/live', { player: p.number, gauge: 'health', action: 'heal' });
      return one ? filled(who, one, heal) : each(who, async (p) => { await heal(p); await fill(p, ['shield']); }, 'cr_healed');
    },
    shield: async (args, c, me, online) => each(await target(args.join(' '), me, online, { all: true }), (p) => fill(p, ['shield']), 'cr_shielded'),
    feed: async (args, c, me, online) => {
      const one = only(args, ['calories', 'hydration']), who = await target(args.join(' '), me, online, { all: true });
      return one ? filled(who, one, (p) => fill(p, [one])) : each(who, (p) => fill(p, ['calories', 'hydration']), 'cr_fed');
    },
    cure: async (args, c, me, online) => each(await target(args.join(' '), me, online, { all: true }), async (p) => {
      const left = Math.min(200, Math.ceil(((await gauges(p.id))?.toxicity?.[0] || 0) / 10) * 10);
      if (left) await call('POST', '/api/admin/vitals/live', { player: p.number, gauge: 'toxicity', action: 'remove', amount: left });
    }, 'cr_cured'),
    protect: async (args, c, me, online) => {
      if ((args[0] || '').toLowerCase() === 'off') { await call('POST', '/api/admin/enemies', { action: 'on' }); return [text('cr_enemiesOn')]; }
      const [p] = await target(args.join(' '), me, online);
      await call('POST', '/api/admin/enemies', { action: 'protect', player: p.number, radius: PROTECT_RADIUS });
      return [text('cr_protected', p.name, PROTECT_RADIUS)];
    },
    wavecontrol: async (args) => {
      const action = Object.hasOwn(WAVE, args[0].toLowerCase()) ? WAVE[args[0].toLowerCase()] : null;
      if (!action) throw say('cr_usage', '/wave fire|cold|pause|resume|next|calm');
      await call('POST', '/api/admin/wave', { action });
      return [text('cr_done')];
    },
    enemies: async (args) => {
      const v = (args[0] || '').toLowerCase();
      if (v !== 'on' && v !== 'off') throw say('cr_usage', '/enemies on|off');
      await call('POST', '/api/admin/enemies', { action: v });
      return [text(v === 'on' ? 'cr_enemiesOn' : 'cr_enemiesOff')];
    },
    kill: async () => { await call('POST', '/api/admin/enemies', { action: 'kill-all' }); return [text('cr_killed')]; },
    say: async (args) => { const t = args.join(' ').replace(/[\p{C}<>]/gu, ''); if (!t) throw say('cr_usage', '/say text'); await announce(t); return []; },
    save: async () => { await call('POST', '/api/admin/game', { action: 'save' }); return [text('cr_saved')]; },
    restart: async (args) => {
      const v = (args[0] || '').toLowerCase();
      if (v === 'cancel') { await restart(null); return [text('cr_restartOff')]; }
      if (!/^\d{1,2}$/.test(v) || Number(v) < 1 || Number(v) > MAX_RESTART) throw say('cr_usage', `/restart 1-${MAX_RESTART}|cancel`);
      await restart(Number(v)); return [text('cr_restartIn', Number(v))];
    },
  };

  /** c: {steamId, key, name, text, wave}, and web: true from the page, where Steam has already said who it is. Returns the lines for the player: [{text, color}]. Never throws. */
  async function run(c) {
    const { id, args, name } = parse(c.text);
    try {
      if (!id) throw say('cr_unknown', '/' + name.slice(0, 20));
      const may = await allowed(id, c);
      if (may === 'off' || may === 'no') throw say(may === 'off' ? 'cr_off' : 'cr_denied', '/' + name);
      if (may === 'known' && !c.web && !confirmed(c)) {
        if (!c.key || refused.has(print(c))) throw say('cr_denied', '/' + name);
        pending.set(c.steamId, { print: print(c), at: now() });
        throw say('cr_confirm');
      }
      if (busy.has(c.steamId)) throw say('cr_wait');
      busy.add(c.steamId);
      try {
        const online = await players(), me = online.find((p) => p.id === c.steamId);
        if (!me && (c.web ? SELF.has(id) : !['help', 'wave'].includes(id))) throw say('cr_notReady');
        const lines = await DO[id](args, c, me, online);
        if (id !== 'help' && id !== 'wave' && id !== 'where') log(`Command typed ${c.web ? 'on the page' : 'in the game'}: /${id === 'wavecontrol' ? 'wave' : id}`);
        return lines.map((t) => ({ text: t, color: 'cyan' }));
      } finally { busy.delete(c.steamId); }
    } catch (e) {
      if (e instanceof Said) return e.lines;
      return [{ text: text('err_' + (WORDS[e?.code] || String(e?.code || '').replace(/_(\w)/g, (m, l) => l.toUpperCase()))) || text('cr_refused'), color: 'orange' }];
    }
  }
  const waiting = (steamId) => { const p = pending.get(steamId); if (p && now() - p.at > PENDING_MS) { pending.delete(steamId); return null; } return p || null; };
  return {
    run,
    /** True once this account was confirmed for the game: its reserved commands work there without a question. */
    knows: (steamId) => Object.hasOwn(read(files.known), steamId),
    /** True when somebody in the game with this account waits for "yes, it is me". */
    asks: (steamId) => Boolean(waiting(steamId)),
    answer(steamId, yes) {
      const p = waiting(steamId);
      if (!p) return false;
      pending.delete(steamId);
      if (yes) keep(files.known, { ...read(files.known), [steamId]: p.print }); else refused.add(p.print);
      return true;
    },
  };
}

module.exports = { createCommands, CATALOG, WHO, parse, pick, plain };
