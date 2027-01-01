'use strict';
// History of each world: where its game stood at each save (web/public/js/save/journey.js). Kept in Web/journey.json (mode 600,
// atomic write): a few numbers per point, no name and no identifier of a player. It outlives the archives, which are thinned out.
const fs = require('node:fs');
const path = require('node:path');
const Journey = require('../public/js/save/journey.js');

/** options: file (Web/journey.json or null to keep nothing on disk), keep (points kept per world), seed ({world: points}). */
function createJourney({ file = null, keep = 4000, seed = null } = {}) {
  const worlds = new Map();
  // Points given at the start (the demo tells a story made up for its worlds); a file, when there is one, comes on top.
  for (const [name, points] of Object.entries(seed || {})) if (Array.isArray(points)) worlds.set(name, points.filter(Journey.valid));
  if (file) {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data && data.version === 1 && data.worlds && typeof data.worlds === 'object') {
        for (const [name, points] of Object.entries(data.worlds)) if (Array.isArray(points)) worlds.set(name, points.filter(Journey.valid));
      }
    } catch { /* no file yet, or one that cannot be read: the history starts again */ }
  }
  function write() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, worlds: Object.fromEntries(worlds) }), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch { /* the history is a comfort: a disk that refuses must not stop the interface */ }
  }
  /** One more point for a world, from the model of its save. True when the history changed. */
  function record(world, model, at) {
    if (typeof world !== 'string' || !world || !model) return false;
    const next = Journey.add(worlds.get(world) || [], Journey.point(model, at), keep);
    if (!next) return false;
    worlds.set(world, next);
    write();
    return true;
  }
  const points = (world) => worlds.get(world) || [];
  /**
   * The history with what the running game shows since its last save: the levels of the corporations and the data points read in
   * the game (a level reached did not show before the next save). One point more, never written: the
   * save will bring the real one. Its events are marked live. Values only go up here: a reading that is behind changes nothing.
   */
  function summaryWithLive(world, progress, most) {
    const list = points(world), last = list[list.length - 1];
    if (!last || !progress || !Array.isArray(progress.corporations)) return Journey.summary(list, most);
    const corp = { ...last.corp };
    for (const c of progress.corporations) if (c && typeof c.name === 'string' && c.name in corp && Number.isFinite(c.level) && c.level > corp[c.name]) corp[c.name] = Math.round(c.level);
    const data = Number.isFinite(progress.dataPoints) && progress.dataPoints > last.data ? Math.round(progress.dataPoints) : last.data;
    const now = { ...last, at: new Date().toISOString(), play: last.play + 1, corp, data };
    const s = Journey.summary([...list, now], most);
    for (const e of s.events) if (e.play === now.play) e.live = true;
    return { ...s, points: list.length };
  }
  return { record, points, summary: (world, most) => Journey.summary(points(world), most), summaryWithLive };
}

module.exports = { createJourney };
