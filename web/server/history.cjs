'use strict';
// Connections of the players as the web interface sees them (not the game): who joined and left, when, and the
// total time each one played while the interface was running. Kept in Web/history.json (mode 600, atomic write).
// Steam identifiers stay in that file on the server: snapshot() gives names only.
const fs = require('node:fs');
const path = require('node:path');

/**
 * options: file (Web/history.json or null), now, keep (events kept), flushMs (lastSeen saved at most this often).
 */
function createHistory({ file = null, now = Date.now, keep = 500, flushMs = 60000 } = {}) {
  let data = { version: 1, events: [], totals: {}, open: {} };
  if (file) {
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (d && d.version === 1 && Array.isArray(d.events) && d.totals && d.open) data = d;
    } catch { /* first start or unreadable file: start again */ }
  }
  let savedAt = 0;
  function persist(force) {
    if (!file || (!force && now() - savedAt < flushMs)) return;
    savedAt = now();
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      const fd = fs.openSync(tmp, 'w', 0o600);
      try { fs.writeFileSync(fd, JSON.stringify(data)); } finally { fs.closeSync(fd); }
      try { fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
      try { fs.chmodSync(file, 0o600); } catch { /* platform */ }
    } catch { /* the history is a convenience only */ }
  }
  const keyOf = (p) => (p.id ? String(p.id) : `name:${p.name}`);
  function close(key, at) {
    const o = data.open[key];
    if (!o) return;
    const sec = Math.max(0, (at - o.since) / 1000);
    const t = data.totals[key] || (data.totals[key] = { name: o.name, totalSec: 0, lastSeen: at });
    t.totalSec += sec; t.name = o.name; t.lastSeen = at;
    data.events.push({ at, key, name: o.name, kind: 'leave', sessionSec: Math.round(sec) });
    delete data.open[key];
  }

  return {
    /**
     * list: [{id, name}] of the players online now, [] when nobody is, or null when it cannot be told (nothing changes).
     * online: false when the game is not running: every open session ends at the last time the player was seen.
     */
    observe(list, online = true) {
      const at = now();
      let changed = false;
      if (!online) {
        for (const key of Object.keys(data.open)) { close(key, data.open[key].lastSeen); changed = true; }
      } else if (Array.isArray(list)) {
        const seen = new Set();
        for (const p of list) {
          if (!p || !p.name) continue;
          const key = keyOf(p); seen.add(key);
          const name = String(p.name).slice(0, 64);
          if (!data.open[key]) { data.open[key] = { since: at, name, lastSeen: at }; data.events.push({ at, key, name, kind: 'join' }); changed = true; }
          else { data.open[key].lastSeen = at; data.open[key].name = name; }
        }
        for (const key of Object.keys(data.open)) if (!seen.has(key)) { close(key, data.open[key].lastSeen); changed = true; }
      }
      if (data.events.length > keep) data.events = data.events.slice(-keep);
      persist(changed);
    },
    /** {history: last 30 events, newest first; ranking: up to 10 players by total time}. Names only. */
    snapshot() {
      const at = now();
      const history = data.events.slice(-30).reverse().map((e) => ({
        at: new Date(e.at).toISOString(), name: e.name, kind: e.kind, ...(e.kind === 'leave' ? { sessionSec: e.sessionSec } : {}),
      }));
      const keys = new Set([...Object.keys(data.totals), ...Object.keys(data.open)]);
      const ranking = [...keys].map((key) => {
        const t = data.totals[key]; const o = data.open[key];
        return {
          name: (o && o.name) || (t && t.name) || '',
          totalSec: Math.round(((t && t.totalSec) || 0) + (o ? Math.max(0, (at - o.since) / 1000) : 0)),
          online: Boolean(o), lastSeen: new Date(o ? at : t.lastSeen).toISOString(),
        };
      }).filter((r) => r.name).sort((a, b) => b.totalSec - a.totalSec).slice(0, 10);
      return { history, ranking };
    },
    flush() { persist(true); },
    /** Maintenance: everything starts again from zero; the former file is kept beside it (history.json.reset-<date>). */
    reset() {
      let backup = null;
      if (file) {
        try { fs.accessSync(file); backup = `${file}.reset-${new Date(now()).toISOString().replace(/[:.]/g, '-')}`; fs.copyFileSync(file, backup); fs.chmodSync(backup, 0o600); } catch { backup = null; }
      }
      data = { version: 1, events: [], totals: {}, open: {} };
      persist(true);
      return { backup: backup ? path.basename(backup) : null };
    },
  };
}

module.exports = { createHistory };
