'use strict'
// Recipes of the running game: text of the console as the game writes it, read once per build, kept in the cache.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const {createLive} = require('../../web/server/live.cjs')
const {parseRecipes} = require('../../web/server/live/recipes.cjs')

const P = id => `/Game/Chimera/Crafting/${id}.${id}`, C = 'CrItemRecipeData'
const thing = (id, n) => `(Item="/Script/Engine.BlueprintGeneratedClass'/Game/Chimera/Items/${id}.${id}_C'",Count=${n})`
const list = Array.from({length: 120}, (_, i) => ({id: 'CR_Part' + i, time: 2 + i % 5, out: ['I_Part' + i, 1 + i % 3], in: i ? [['I_Part' + (i - 1), 2], ['I_Substance-1', 1]] : [], by: ['BD_Crafter', 'BD_CrafterTier2']}))
// Every line of the game log carries its date and its frame, the lines of the ingredients too.
const stamp = o => Object.fromEntries(Object.entries(o).map(([k, t]) => [k, t.split('\r\n').map((x, i) => x && `[2026.12.23-02.03.55:348][${String(i % 999).padStart(3)}]${x}`).join('\r\n')]))
const texts = l => stamp({
  BuildTime: l.map((r, i) => `${i}) ${C} ${P(r.id)}.BuildTime = ${r.time}.000000`).join('\r\n') + `\r\n900) ${C} /Engine/Transient.CrItemRecipeData_214.BuildTime = 1.000000\r\n`,
  OutputItem: l.map((r, i) => `${i}) ${C} ${P(r.id)}.OutputItem = ${thing(...r.out)}`).join('\r\n') + '\r\n',
  NeededResources: l.map((r, i) => [`${i}) ${C} ${P(r.id)}.NeededResources =`, ...r.in.map((x, k) => `\t${k}: ${thing(...x)}`)].join('\r\n')).join('\r\n') + '\r\n',
  RecipeToBuildingData: `0) CrCraftingReverseLookupAsset /Game/X.X.RecipeToBuildingData = (${l.map(r => `("${P(r.id)}", (Data=(${r.by.map(b => `"/Game/B/${b}.${b}"`).join(',')})))`).join(',')})\r\n`,
})
const all = parseRecipes(texts(list))
assert.equal(Object.keys(all).length, 120, 'a recipe the game builds while it runs is left out')
assert.deepEqual(all.CR_Part4, {time: 6, output: {item: 'I_Part4', count: 2}, inputs: [{item: 'I_Part3', count: 2}, {item: 'I_Substance-1', count: 1}], buildings: ['BD_Crafter', 'BD_CrafterTier2']})
const cut = texts(list); cut.NeededResources = cut.NeededResources.replace(thing('I_Part3', 2), '(Item=None,Count=2)')
assert.equal(parseRecipes(cut).CR_Part4, null, 'an ingredient that cannot be read: unknown, never cheaper')
assert.equal(parseRecipes(texts(list.slice(0, 20))), null, 'half an answer is refused')
assert.equal(parseRecipes({}), null)
const bare = Object.fromEntries(Object.entries(texts(list)).map(([k, t]) => [k, t.replace(/^\[.*?\]\[.*?\]/gm, '')]))
assert.deepEqual(parseRecipes(bare), all, 'the same without the dates')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-recipes-')), log = path.join(dir, 'game.log'), file = path.join(dir, 'Web', 'cache', 'recipes.json')
fs.writeFileSync(log, 'start\n')
const asked = [], ok = data => ({ok: true, status: 200, text: async () => JSON.stringify(data)})
let answers = texts(list)
async function fetchImpl(url, opts) {
  const b = JSON.parse(opts.body), command = b.parameters?.Command || ''
  const m = /^getall (?:CrItemRecipeData|CrCraftingReverseLookupAsset) (\w+)$/.exec(command)
  if (b.functionName === 'GetAllActorsOfClass') return ok({OutActors: []})
  if (b.functionName === 'GetGlobalTimeDilation') return ok({ReturnValue: 0})
  if (!m) return {ok: false, status: 400, text: async () => '{}'}
  asked.push(m[1])
  // Written in two parts, as a busy game does: the reader waits for the end.
  const t = answers[m[1]], half = t.length >> 1
  fs.appendFileSync(log, t.slice(0, half)); setTimeout(() => fs.appendFileSync(log, t.slice(half)), 3)
  return ok({})
}
const gate = {online: true, players: 0, since: 'S', world: 'T', build: '1', mode: null}
let clock = 1e6
const create = () => createLive({fetchImpl, gate: async () => gate, now: () => clock, gapMs: 0, gameLogFile: log, getallStepMs: 25, getallTries: 8, recipesFile: file,
  waveIntervalMs: 1e9, coresIntervalMs: 1e9, attackIdleMs: 1e9, progressIntervalMs: 1e9})
;(async () => {
  try {
    const live = create()
    gate.mode = 'settings'; await live.tick(); assert.equal(asked.length, 0, 'never in the settings mode'); gate.mode = null
    await live.tick(); await live.tick()
    assert.deepEqual(asked, ['BuildTime', 'OutputItem', 'NeededResources', 'RecipeToBuildingData'], 'one reading, also without a player')
    assert.deepEqual([live.recipes().build, Object.keys(live.recipes().recipes).length], ['1', 120])
    const again = create(); await again.tick()
    assert.equal(asked.length, 4, 'after a restart: the cache'); assert.equal(again.recipes().recipes.CR_Part4.time, 6)
    gate.build = '2'; answers = texts(list.slice(0, 10)); clock += 1e6; await again.tick()
    assert.equal(asked.length, 8, 'a new build of the game is read again'); assert.equal(again.recipes(), null, 'and nothing old is shown for it')
    answers = texts(list.map(r => ({...r, time: 9}))); await again.tick(); assert.equal(asked.length, 8, 'not at every turn')
    clock += 1e6; await again.tick(); assert.equal(again.recipes().recipes.CR_Part4.time, 9)
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).build, '2')
    console.log('live-recipes.test.cjs: all tests passed')
  } finally { fs.rmSync(dir, {recursive: true, force: true}) }
})().catch(e => { console.error(e); process.exit(1) })
