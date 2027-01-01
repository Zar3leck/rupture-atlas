'use strict';
// Height of the bare ground of ChimeraMain, every 2 m over the extent of the map and every 8 m over the whole landscape
// (web/assets/terrain, see ORIGIN.md there).
// Read from the collision of the landscape in the client files (build 27247824); checked against things laid
// on the ground in the level (deposits, eggs: a few centimetres) and against positions measured in the game.
// altitude(x, y): ground height in cm (bilinear) or null; zone(x, y): 'ground' | 'hole' | 'reactor' | 'outside' | 'void';
// bareAltitude(x, y, radius): highest bare ground within the radius, without what stands on it; safeAltitude(x, y, radius): highest ground within the radius (a slope or a step never puts a player under the ground).

const fs = require('node:fs');
const path = require('node:path');

// One grid: bilinear height in cm, or null outside it or next to a point with no data.
function gridOf(g, buffer) {
  const { x0, y0, step, width: w, height: h } = g;
  const dv = new DataView(buffer.buffer || buffer, buffer.byteOffset || 0, buffer.byteLength);
  if (dv.byteLength !== w * h * 2) throw new Error('Unexpected size of the ground grid');
  const z = (i, j) => { const v = dv.getUint16((j * w + i) * 2, true); return v === 0 ? null : 100 + (v - 32768) * 3.125; };
  return (x, y) => {
    const fx = (x - x0) / step, fy = (y - y0) / step;
    if (!(fx >= 0 && fy >= 0 && fx <= w - 1 && fy <= h - 1)) return null;
    const i = Math.min(Math.floor(fx), w - 2), j = Math.min(Math.floor(fy), h - 2), u = fx - i, t = fy - j;
    const a = z(i, j), b = z(i + 1, j), c = z(i, j + 1), d = z(i + 1, j + 1);
    if (a === null || b === null || c === null || d === null) return null;
    return a * (1 - u) * (1 - t) + b * u * (1 - t) + c * (1 - u) * t + d * u * t;
  };
}

// One grid read without blending: the value of the nearest point, or null. For the real surface, where a cliff is a step: blending
// two neighbours would give a height that exists nowhere.
function nearestOf(g, buffer) {
  const { x0, y0, step, width: w, height: h } = g;
  const dv = new DataView(buffer.buffer || buffer, buffer.byteOffset || 0, buffer.byteLength);
  if (dv.byteLength !== w * h * 2) throw new Error('Unexpected size of the surface grid');
  return (x, y) => {
    const i = Math.round((x - x0) / step), j = Math.round((y - y0) / step);
    if (!(i >= 0 && j >= 0 && i < w && j < h)) return null;
    const v = dv.getUint16((j * w + i) * 2, true);
    return v === 0 ? null : 100 + (v - 32768) * 3.125;
  };
}

// meta: ground.json; buffer: the 2 m grid of the map; landscape (optional): the 8 m grid of the whole landscape, used outside the first;
// surface (optional): what really stands at each point every 8 m, rocks and pillars included, measured in the game.
function createTerrain(meta, buffer, landscape = null, surface = null) {
  const g = meta.ground, { step } = g;
  const fine = gridOf(g, buffer), coarse = landscape && meta.landscape ? gridOf(meta.landscape, landscape) : null;
  const top = surface && meta.surface ? nearestOf(meta.surface, surface) : null;
  const fineBox = { left: g.x0, top: g.y0, right: g.x0 + (g.width - 1) * step, bottom: g.y0 + (g.height - 1) * step };
  const holes = new Map();
  const ho = meta.holes || { segments: [] };
  for (const [j, a, b] of ho.segments || []) { if (!holes.has(j)) holes.set(j, []); holes.get(j).push([a, b]); }
  // The interior of the Forgotten Engine floats 50 to 74 m above a flat ground, far from the island: a separate place (its floors).
  const rb = meta.reactorInterior || { left: -10000, top: 424000, right: 31000, bottom: 460000 }, voidZ = Number(meta.voidZ) || -5000;
  const inFine = (x, y) => x >= fineBox.left && x <= fineBox.right && y >= fineBox.top && y <= fineBox.bottom;
  function altitude(x, y) {
    if (inFine(x, y)) return fine(x, y);
    return coarse ? coarse(x, y) : null;
  }
  function isHole(x, y) {
    const i = Math.floor((x - ho.x0) / ho.step), j = Math.floor((y - ho.y0) / ho.step), s = holes.get(j);
    return !!s && s.some(([a, b]) => a <= i && i <= b);
  }
  function zone(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return 'outside';
    if (x >= rb.left && x <= rb.right && y >= rb.top && y <= rb.bottom) return 'reactor';
    const v = altitude(x, y);
    if (v === null) return 'outside';
    if (isHole(x, y)) return 'hole';
    if (v < voidZ) return 'void';
    return 'ground';
  }
  function bareAltitude(x, y, radius = 200) {
    const n = Math.max(1, Math.ceil(radius / step));
    let best = null;
    for (let dx = -n; dx <= n; dx++) for (let dy = -n; dy <= n; dy++) {
      if ((dx * dx + dy * dy) * step * step > radius * radius + 1e-6) continue;
      const v = altitude(x + dx * step, y + dy * step);
      if (v !== null && (best === null || v > best)) best = v;
    }
    return best;
  }
  function safeAltitude(x, y, radius = 200) {
    const best = bareAltitude(x, y, radius);
    // On a rock or a pillar the player stands on it, not on the ground it hides. The measure of that very point only: next to a
    // cliff, the higher neighbour would drop him from its top.
    const s = top && best !== null ? top(x, y) : null;
    return s !== null && s > best ? s : best;
  }
  return { altitude, zone, safeAltitude, bareAltitude };
}

/** Loads web/assets/terrain (ground.json and its grid). Null when the files are missing. */
function loadTerrain(dir) {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'ground.json'), 'utf8'));
    let landscape = null;
    try { if (meta.landscape) landscape = fs.readFileSync(path.join(dir, meta.landscape.file)); } catch { landscape = null; }
    let surface = null;
    try { if (meta.surface) surface = fs.readFileSync(path.join(dir, meta.surface.file)); } catch { surface = null; }
    return createTerrain(meta, fs.readFileSync(path.join(dir, meta.ground.file)), landscape, surface);
  } catch { return null; }
}

module.exports = { createTerrain, loadTerrain };
