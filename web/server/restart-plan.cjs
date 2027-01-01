'use strict';
// Automatic restarts of the game server: every few hours, or at chosen times of the day, on chosen days. Times are those of the clock
// of the server (Time zone setting). Shared by the web interface (checks, next restart) and the supervisor (the restart itself).
const MODES = ['off', 'every', 'times'];
const HOURS = [1, 2, 3, 4, 6, 8, 12];
const MAX_TIMES = 12;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
// days: 0 is Sunday. from: first restart of the day, for "every".
const defaults = () => ({ mode: 'off', hours: 6, from: '06:00', times: ['06:00'], days: [0, 1, 2, 3, 4, 5, 6] });
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The plan with the changes of patch, or null when one of them is unknown or wrong: nothing is then kept. */
function change(current, patch) {
  if (!plain(patch)) return null;
  const out = structuredClone(current);
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'mode' && MODES.includes(v)) out.mode = v;
    else if (k === 'hours' && HOURS.includes(v)) out.hours = v;
    else if (k === 'from' && typeof v === 'string' && TIME.test(v)) out.from = v;
    else if (k === 'times' && Array.isArray(v) && v.length >= 1 && v.length <= MAX_TIMES && v.every((t) => typeof t === 'string' && TIME.test(t))) out.times = [...new Set(v)].sort();
    else if (k === 'days' && Array.isArray(v) && v.length >= 1 && v.length <= 7 && v.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) out.days = [...new Set(v)].sort();
    else return null;
  }
  return out;
}
/** What a file holds, field by field: a wrong one comes back to its default, the others are kept. */
function load(saved) {
  let out = defaults();
  if (plain(saved)) for (const k of Object.keys(out)) if (Object.hasOwn(saved, k)) out = change(out, { [k]: saved[k] }) || out;
  return out;
}

/** The times of a day, in order: ["00:30", "06:30", ...]. */
function timesOf(plan) {
  if (plan.mode === 'times') return plan.times;
  if (plan.mode !== 'every') return [];
  const [h, m] = plan.from.split(':').map(Number);
  return Array.from({ length: 24 / plan.hours }, (_, i) => `${String((h + i * plan.hours) % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}`).sort();
}
/** The zone when it exists, else the clock of the container. */
function zoneOf(zone) {
  try { return new Intl.DateTimeFormat('en', { timeZone: zone || undefined }).resolvedOptions().timeZone; } catch { return 'UTC'; }
}
const formats = new Map();
function wall(ms, zone) {
  if (!formats.has(zone)) formats.set(zone, new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }));
  const p = Object.fromEntries(formats.get(zone).formatToParts(ms).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}
/** The instant when the clock of the zone shows these numbers. An hour skipped in spring moves by one hour. */
function instant(local, zone) {
  let at = local - (wall(local, zone) - local);
  at -= wall(at, zone) - local;
  return at;
}
/** The next restart strictly after an instant, in milliseconds, or null. */
function next(plan, after, zone) {
  const times = timesOf(plan), z = zoneOf(zone);
  if (!times.length) return null;
  const today = Math.floor(wall(after, z) / 86400000);
  for (let d = today - 1; d <= today + 8; d++) {
    if (!plan.days.includes(new Date(d * 86400000).getUTCDay())) continue;
    for (const t of times) {
      const [h, m] = t.split(':').map(Number), at = instant(d * 86400000 + (h * 60 + m) * 60000, z);
      if (at > after) return at;
    }
  }
  return null;
}
module.exports = { defaults, change, load, timesOf, zoneOf, next, MODES, HOURS, MAX_TIMES };
