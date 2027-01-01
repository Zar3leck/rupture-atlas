'use strict';
// Settings of the server module (on by default): checked here, then written for the module as "key=value" lines, texts included, so
// that the module itself holds no language and runs nothing it reads.
const COLORS = ['white', 'violet', 'orange', 'green', 'cyan'];
const { CATALOG, WHO } = require('./commands.cjs');
const KINDS = ['wave', 'restart'];
// Who may write in the chat of the game from the interface. Every player in the game reads it there already.
const CHAT = ['all', 'admins', 'off'];
const MINUTES = [60, 30, 15, 10, 5, 2, 1];
const TEXTS = {
  en: { wave: 'Next wave warning in {0}', restart: 'Server restart in {0}' },
  fr: { wave: 'Annonce de la prochaine vague dans {0}', restart: 'Redémarrage du serveur dans {0}' },
  de: { wave: 'Warnung vor der nächsten Welle in {0}', restart: 'Neustart des Servers in {0}' },
  es: { wave: 'Aviso de la próxima ola en {0}', restart: 'Reinicio del servidor en {0}' },
  pl: { wave: 'Ostrzeżenie o następnej fali za {0}', restart: 'Restart serwera za {0}' },
  'pt-BR': { wave: 'Aviso da próxima onda em {0}', restart: 'Reinício do servidor em {0}' },
  ru: { wave: 'Предупреждение о следующей волне через {0}', restart: 'Перезапуск сервера через {0}' },
  ja: { wave: '次の波の警告まで{0}', restart: 'サーバーの再起動まで{0}' },
  ko: { wave: '다음 파도 경고까지 {0}', restart: '서버 재시작까지 {0}' },
  th: { wave: 'คำเตือนคลื่นลูกถัดไปในอีก {0}', restart: 'เซิร์ฟเวอร์จะรีสตาร์ทในอีก {0}' },
  'zh-Hans': { wave: '距离下一次浪潮预警还有{0}', restart: '服务器将在{0}后重启' },
  'zh-Hant': { wave: '距離下一次浪潮預警還有{0}', restart: '伺服器將在{0}後重新啟動' },
};
const defaults = () => ({
  enabled: true, language: 'en', signature: 'Rupture Atlas', arrival: true, chat: 'all',
  // Commands typed in the chat of the game: who may use each one. players: accounts picked, for "chosen".
  commands: true, rights: Object.fromEntries(CATALOG.map((c) => [c.id, { who: c.who, players: [] }])),
  wave: { on: true, minutes: [10, 5, 1], color: 'orange' },
  restart: { on: true, minutes: [10, 5, 1], color: 'cyan' },
});
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// The name that signs the messages: one short line, without what the game would read as a style.
const signature = (v) => (typeof v === 'string' && v === v.trim() && [...v].length >= 1 && [...v].length <= 32 && !/[<>\p{C}]/u.test(v) ? v : undefined);

/** The settings with the changes of patch, or null when one of them is unknown or wrong: nothing is then kept. */
function change(current, patch) {
  if (!plain(patch)) return null;
  const out = structuredClone(current);
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'enabled' || k === 'arrival' || k === 'commands') { if (typeof v !== 'boolean') return null; out[k] = v; }
    else if (k === 'language') { if (typeof v !== 'string' || !Object.hasOwn(TEXTS, v)) return null; out.language = v; }
    else if (k === 'chat') { if (!CHAT.includes(v)) return null; out.chat = v; }
    else if (k === 'signature') { const s = signature(v); if (s === undefined) return null; out.signature = s; }
    else if (k === 'rights') {
      if (!plain(v)) return null;
      for (const [id, r] of Object.entries(v)) {
        if (!Object.hasOwn(out.rights, id) || !plain(r) || Object.keys(r).some((f) => f !== 'who' && f !== 'players')) return null;
        if (r.who !== undefined) { if (!WHO.includes(r.who)) return null; out.rights[id].who = r.who; }
        if (r.players !== undefined) {
          if (!Array.isArray(r.players) || r.players.length > 100 || !r.players.every((s) => typeof s === 'string' && /^7656119\d{10}$/.test(s))) return null;
          out.rights[id].players = [...new Set(r.players)];
        }
      }
    }
    else if (KINDS.includes(k)) {
      if (!plain(v)) return null;
      for (const [f, x] of Object.entries(v)) {
        if (f === 'on' && typeof x === 'boolean') out[k].on = x;
        else if (f === 'color' && COLORS.includes(x)) out[k].color = x;
        else if (f === 'minutes' && Array.isArray(x) && x.length >= 1 && x.every((m) => MINUTES.includes(m)) && new Set(x).size === x.length) out[k].minutes = [...x].sort((a, b) => b - a);
        else return null;
      }
    } else return null;
  }
  return out;
}
/** What a file holds, field by field: a wrong one comes back to its default, the others are kept. */
function load(saved) {
  let out = defaults();
  if (!plain(saved)) return out;
  for (const k of Object.keys(out)) {
    if (!Object.hasOwn(saved, k)) continue;
    if (KINDS.includes(k) && plain(saved[k])) { for (const f of Object.keys(out[k])) if (Object.hasOwn(saved[k], f)) out = change(out, { [k]: { [f]: saved[k][f] } }) || out; }
    else if (k === 'rights' && plain(saved.rights)) { for (const [id, r] of Object.entries(saved.rights)) out = change(out, { rights: { [id]: r } }) || out; }
    else out = change(out, { [k]: saved[k] }) || out;
  }
  return out;
}
/** The text read by the module. restartAt: seconds since 1970 of a planned restart, or null. */
function render(s, { restartAt = null } = {}) {
  const lines = [`signature=${s.signature}`, `arrival=${s.arrival ? 'on' : 'off'}`, `chat=${s.chat === 'off' ? 'off' : 'on'}`, `commands=${s.commands ? 'on' : 'off'}`];
  for (const k of KINDS) {
    if (!s[k].on || (k === 'restart' && !Number.isSafeInteger(restartAt))) continue;
    lines.push(`${k}.color=${s[k].color}`);
    if (k === 'restart') lines.push(`restart.at=${restartAt}`);
    for (const m of s[k].minutes) lines.push(`${k}.${m}=${TEXTS[s.language][k].replace('{0}', new Intl.NumberFormat(s.language, { style: 'unit', unit: 'minute', unitDisplay: 'long' }).format(m))}`);
  }
  return lines.join('\n') + '\n';
}
module.exports = { defaults, change, load, render, COLORS, KINDS, MINUTES, CHAT, LANGUAGES: Object.keys(TEXTS) };
