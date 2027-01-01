'use strict'
// Recipes of the running game: time, ingredients, product and machine of each one. The encyclopedia and the calculator correct their
// data with them, so an update of the game that changes a recipe is followed without a new version of Rupture Atlas.
// Read once per build of the game (four console reads, a few hundred kilobytes in the game log), then kept in Web/cache/recipes.json.
const fs = require('node:fs'), path = require('node:path')
const {RECIPE_READS} = require('./control.cjs')
const RECIPES = 'CrItemRecipeData'
const MIN_RECIPES = 100, MAX_COUNT = 1e6

const stack = text => {
  const m = /\bItem="[^"]*?\.([\w-]+)_C'?"\s*,\s*Count=(\d+)/.exec(text)
  return m && +m[2] > 0 && +m[2] <= MAX_COUNT ? {item: m[1], count: +m[2]} : null
}
/** texts: {BuildTime, OutputItem, NeededResources, RecipeToBuildingData} as the game log gives them. {id: recipe} or null when incomplete. */
function parseRecipes(texts) {
  const recipes = {}
  // Recipes the game builds while it runs live in /Engine/Transient, under a new name each time: not kept.
  const head = prop => new RegExp('\\b' + RECIPES + ' /Game/\\S*\\.([\\w-]+)\\.' + prop + ' = ?(.*)$')
  // Each line starts with the date and the frame of the game, padded with spaces: [2026.12.23-02.03.55:348][ 27]
  const lines = t => String(t || '').split(/\r?\n/).map(l => l.replace(/^\[[\d.:-]+\]\[[ \d]+\]/, ''))
  for (const l of lines(texts.BuildTime)) {
    const m = head('BuildTime').exec(l), time = m && Number(m[2])
    if (m && Number.isFinite(time) && time >= 0 && time <= 86400) recipes[m[1]] = {time, output: null, inputs: [], buildings: []}
  }
  for (const l of lines(texts.OutputItem)) {
    const m = head('OutputItem').exec(l)
    if (m && recipes[m[1]]) recipes[m[1]].output = stack(m[2])
  }
  // An array: one line for the recipe, then one line per ingredient. A line that cannot be read makes the recipe unknown, never cheaper.
  let into = null
  const bad = new Set()
  for (const l of lines(texts.NeededResources)) {
    const m = head('NeededResources').exec(l)
    if (m) { into = recipes[m[1]] ? m[1] : null; continue }
    if (/^\d+\) /.test(l)) { into = null; continue }
    if (!into || !/^\s+\d+: /.test(l)) continue
    const s = stack(l)
    if (s) recipes[into].inputs.push(s); else bad.add(into)
  }
  const pairs = /"[^"]*?\.([\w-]+)"\s*,\s*\(Data=\(([^()]*)\)\)/g
  for (const m of String(texts.RecipeToBuildingData || '').matchAll(pairs)) {
    if (recipes[m[1]]) recipes[m[1]].buildings = [...m[2].matchAll(/"[^"]*?\.([\w-]+)"/g)].map(x => x[1])
  }
  // null: the recipe exists, its text could not be read (the page keeps its reference).
  for (const [id, r] of Object.entries(recipes)) if (bad.has(id) || !r.output) recipes[id] = null
  const all = Object.values(recipes).filter(Boolean)
  // Half an answer is worse than none: the reference stays in use.
  return all.length >= MIN_RECIPES && all.filter(r => r.inputs.length).length >= MIN_RECIPES / 2 && all.filter(r => r.buildings.length).length >= MIN_RECIPES / 2 ? recipes : null
}

function createRecipes({control, now, game, stopped}, {recipesFile = null, recipesRetryMs = 600000} = {}) {
  let data = null, nextAt = 0
  if (recipesFile) {
    try {
      const d = JSON.parse(fs.readFileSync(recipesFile, 'utf8'))
      if (d && typeof d.build === 'string' && d.build && d.recipes && Object.keys(d.recipes).length >= MIN_RECIPES) data = d
    } catch { /* never read yet */ }
  }
  async function tick() {
    const g = game()
    if (!recipesFile || !control.log || !g?.online || g.mode || !g.build || stopped() || data?.build === g.build || now() < nextAt) return
    nextAt = now() + recipesRetryMs
    try {
      const texts = {}
      for (const read of RECIPE_READS) { const [cls, prop] = read.split(' '); texts[prop] = await control.getallText(cls, prop) }
      const recipes = parseRecipes(texts)
      if (!recipes) return
      data = {build: g.build, readAt: new Date(now()).toISOString(), recipes}
      fs.mkdirSync(path.dirname(recipesFile), {recursive: true})
      fs.writeFileSync(recipesFile + '.new', JSON.stringify(data)); fs.renameSync(recipesFile + '.new', recipesFile)
    } catch (e) { if (/refused the request \(400\)/.test(e.message)) nextAt = Infinity }
  }
  // The recipes of another build than the one that runs are not shown: the reference is as good.
  return {tick, view() { const b = game()?.build; return data && (!b || b === data.build) ? data : null }}
}

module.exports = {createRecipes, parseRecipes}
