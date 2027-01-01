'use strict'
// Machines, items and recipes of the game, for the encyclopedia and the calculator. Pure functions: no page, no network.
// Nothing about the game is written here: everything comes from assets/data (recipes, buildings, items, upgrades) and, when the
// running game was read, from its own recipes (see web/server/live/recipes.cjs). An update of the game changes the data, not this file.
const Factory = (() => {
  // An extractor's recipe names the ore, the purity of its deposit and the extractor.
  const EXTRACT = /^CR_(\w+?)Ore(Impure|Pure)?_(MechanicalDrillTier2|MechanicalDrill|LaserDrill)$/
  // Things of the build menu, in families. The order is the one of the page.
  const FAMILIES = ['extraction', 'production', 'workshop', 'energy', 'logistics', 'defence', 'habitat', 'structure']
  const KINDS = ['raw', 'part', 'supply', 'gear', 'found']
  const MENU = {
    Harvesting: 'extraction', Energy: 'energy', Logistic: 'logistics', Defensive: 'defence', StabilityPlatform: 'structure', Producing: 'production',
    'Modules/PersonalCrafting': 'workshop', 'Producing/Energy': 'workshop', 'Interior/Junctions': 'logistics', 'Interior/Platforms': 'structure', Modules: 'habitat',
  }
  const NOT_BUILT = /^BD_(DeathDropped|CombatEncounter|Antena|ForgottenEngine_)/
  const familyOf = b => MENU[b.uiType + '/' + b.uiSubType] || MENU[b.uiType] || 'structure'
  const words = id => String(id).replace(/^(I|BD|CR)_/, '').replace(/_/g, ' ').replace(/([a-z\d])([A-Z])/g, '$1 $2')
  const named = o => !!(o && o.name && (o.name.fr || o.name.de) && o.name.en)
  // Units per minute of a recipe. The time is the one of the recipe: the loop of the machine only drives its animation (read in the
  // code of the game, 23 December 2026: progress += time × speed / duration of the recipe).
  const perMinute = (recipe, count) => (recipe && recipe.time > 0 ? count * 60 / recipe.time : null)

  /** Recipes of the reference, corrected by those of the running game: {id: {time, output: {item, count}, inputs: [...], buildings: [...]}}. */
  function mergeRecipes(reference, live) {
    const list = reference.map(r => ({
      id: r.id, name: r.name, output: r.output || null, inputs: r.inputs || [], buildings: r.buildings || [], time: r.buildTime || 0,
      kind: r.kind, dev: !!r.devOnly, unlock: r.unlockType || null, level: r.level || null, corporation: r.corporation || null,
    }))
    if (!live) return list
    const key = r => JSON.stringify([r.time, r.output, r.inputs])
    const known = new Set()
    const merged = []
    for (const r of list) {
      known.add(r.id)
      const now = live[r.id]
      // A recipe made by the game while it runs (points of an item, analyzer) has another name each time: the reference is kept.
      if (!now) { if (r.kind !== 'crafting' || r.dev || now === null) merged.push(r); continue }
      const next = { ...r, time: now.time, output: now.output, inputs: now.inputs, buildings: now.buildings && now.buildings.length ? now.buildings : r.buildings }
      if (r.kind === 'crafting' && !r.dev && key(next) !== key(r)) next.before = { time: r.time, output: r.output, inputs: r.inputs }
      merged.push(next)
    }
    for (const [id, now] of Object.entries(live)) {
      if (known.has(id) || !now || !now.output || !now.buildings || !now.buildings.length || /(_Analyze_|Test)/.test(id)) continue
      merged.push({ id, name: null, dev: false, kind: 'crafting', unlock: null, level: null, corporation: null, added: true, ...now })
    }
    return merged
  }

  /** data: {recipes, buildings, items, upgrades} (lists of assets/data), live: {build, recipes} or null. */
  function build(data, live = null) {
    const recipes = mergeRecipes(data.recipes, live && live.recipes)
    const upgradeOf = new Map((data.upgrades || []).map(u => [u.building, u]))
    // A machine written in the game but that nothing opens yet: no corporation gives it, and it is only obtained by an upgrade that no
    // upgrade of the game uses (the Smelter v2). Shown as such, never proposed by the calculator.
    const upgrades = new Set((data.upgrades || []).map(u => u.recipe))
    const orphan = new Set(data.recipes.filter(r => r.kind === 'building-upgrade' && !upgrades.has(r.id)).map(r => r.id.replace(/^CR_/, '')))
    const closed = id => orphan.has(id.replace(/^BD_(Drone)?/, ''))
    // ---- Machines: what a player builds, one card per name (a machine has up to 35 variants: heights, colours…).
    const groups = new Map()
    for (const b of data.buildings) {
      const makes = recipes.some(r => r.buildings.includes(b.id) && !r.dev)
      if (!named(b) || NOT_BUILT.test(b.id)) continue
      if ((!b.uiType || b.uiType === 'Test') && !makes) continue
      if (!makes && !(b.cost || []).length && !(b.unlockedBy || []).length) continue
      const label = b.name.en.toLowerCase().replace(/\bv\.?\s*(\d)/g, 'v.$1').trim()
      groups.has(label) ? groups.get(label).push(b) : groups.set(label, [b])
    }
    const machines = new Map(), machineOf = new Map()
    const weight = b => (recipes.some(r => r.buildings.includes(b.id)) ? 8 : 0) + (upgradeOf.has(b.id) ? 4 : 0) + ((b.unlockedBy || []).length ? 4 : 0) + (b.power ? 2 : 0) + (b.icon ? 1 : 0)
      - (/Variant|NonDeconstructible|StartingHUB|Starting|_FE|ForgottenMachine|_OLD/i.test(b.id) ? 3 : 0)
    for (const list of groups.values()) {
      list.sort((a, b) => weight(b) - weight(a) || a.id.length - b.id.length || (a.id < b.id ? -1 : 1))
      const b = list[0], up = upgradeOf.get(b.id) || null
      const unlockedBy = [...new Map([...(b.unlockedBy || []), ...((up && up.unlockedBy) || [])].map(u => [u.corporation + u.level, { corporation: u.corporation, level: u.level }])).values()]
      machines.set(b.id, {
        id: b.id, name: b.name, description: b.description, icon: b.icon, family: familyOf(b.uiType && b.uiType !== 'Test' ? b : list.find(x => x.uiType && x.uiType !== 'Test') || b),
        order: b.uiSortPriority || 0, corporation: b.corporation || null, tier: b.tier || (/v\.?\s*2/i.test(b.name.en) ? 2 : 1), cost: (b.cost || []).map(c => ({ item: c.item, count: c.amount })),
        power: b.power && b.power.value ? { value: b.power.value, makes: /Producer/.test(b.power.type) } : null,
        upgrade: up ? { cost: (up.cost || []).map(c => ({ item: c.item, count: c.amount ?? c.count })), tasks: (up.tasks || []).filter(x => x.text).map(x => ({ text: x.text, count: x.contextNumber || 0 })) } : null, unlockedBy, soon: !up && !unlockedBy.length && closed(b.id), variants: list.length, recipes: [],
      })
      for (const x of list) machineOf.set(x.id, b.id)
    }
    // ---- Recipes a machine of the game really runs.
    const used = new Map()
    for (const r of recipes) {
      if (r.kind !== 'crafting' || r.dev || !r.output || !r.output.item || /Test/.test(r.output.item)) continue
      const x = EXTRACT.exec(r.id)
      const from = r.buildings.length ? r.buildings : x ? ['BD_' + x[3]] : []
      const by = [...new Set(from.map(id => machineOf.get(id)).filter(Boolean))]
      if (!by.length) continue
      const recipe = { ...r, machines: by, purity: x ? x[2] || 'Normal' : null, soon: by.every(id => machines.get(id).soon) }
      delete recipe.buildings
      used.set(r.id, recipe)
      for (const id of by) machines.get(id).recipes.push(r.id)
    }
    // ---- Items.
    const items = new Map()
    const item = id => {
      if (items.has(id)) return items.get(id)
      const i = data.items.find(x => x.id === id)
      const o = { id, name: named(i) || (i && i.name && i.name.en) ? i.name : { en: words(id) }, description: (i && (i.effect || i.description)) || null, icon: (i && i.icon) || null, kind: 'found', madeBy: [], usedIn: [], builds: [], improves: [], points: (i && i.reputationPoints) || [], added: !i }
      items.set(id, o)
      return o
    }
    for (const r of used.values()) {
      item(r.output.item).madeBy.push(r.id)
      for (const i of r.inputs) item(i.item).usedIn.push(r.id)
    }
    for (const m of machines.values()) for (const c of m.cost) item(c.item).builds.push({ machine: m.id, count: c.count })
    for (const m of machines.values()) for (const c of (m.upgrade ? m.upgrade.cost : [])) item(c.item).improves.push({ machine: m.id, count: c.count })
    for (const o of items.values()) {
      const makers = o.madeBy.flatMap(id => used.get(id).machines).map(id => machines.get(id).family), timed = o.madeBy.some(id => used.get(id).time > 0)
      if (makers.includes('extraction')) o.kind = 'raw'
      else if (makers.includes('production') && timed) o.kind = 'part'
      else if (o.madeBy.some(id => used.get(id).machines.includes(machineOf.get('BD_FoodProcessor')))) o.kind = 'supply'
      else if (o.madeBy.length) o.kind = 'gear'
    }
    const fresh = [...used.values()]
    return { machines, items, recipes: used, machineOf, changed: fresh.filter(r => r.before).length, added: fresh.filter(r => r.added).length }
  }

  // ---- Calculator -----------------------------------------------------------------------------------------------------------------
  /** Recipes a calculation can use for an item: those that take time, so that have a rate, in a machine the player can get. */
  const options = (db, id) => ((db.items.get(id) || {}).madeBy || []).map(r => db.recipes.get(r)).filter(r => r.time > 0 && !r.soon)
  const machineTier = (db, r) => Math.min(...r.machines.map(m => db.machines.get(m).tier || 1))
  /** The recipe used when nothing is chosen. best: the improved machines when there are some, with the same ingredients if possible. */
  function defaultRecipe(db, id, best) {
    const all = options(db, id)
    if (all.length < 2) return all[0] || null
    const purity = r => (r.purity === null || r.purity === 'Normal' ? 0 : 1)
    const base = [...all].sort((a, b) => purity(a) - purity(b) || machineTier(db, a) - machineTier(db, b) || a.id.length - b.id.length)[0]
    if (!best) return base
    const same = r => r.inputs.map(i => i.item).sort().join() === base.inputs.map(i => i.item).sort().join()
    return [...all].sort((a, b) => purity(a) - purity(b) || machineTier(db, b) - machineTier(db, a) || same(b) - same(a) || perMinute(b, b.output.count) - perMinute(a, a.output.count))[0]
  }
  const recipeFor = (db, id, plan) => {
    const chosen = plan.choice && plan.choice[id] && db.recipes.get(plan.choice[id])
    return chosen && chosen.time > 0 && !chosen.soon && chosen.output.item === id ? chosen : defaultRecipe(db, id, plan.best)
  }
  /** Units per minute given by n machines. */
  const rateOf = (recipe, machines) => machines * perMinute(recipe, recipe.output.count)

  /**
   * plan: {targets: [{item, rate}], best, choice: {item: recipe}, supplied: [items brought from elsewhere]}.
   * Every item has one output only and one recipe is used for each: going from the products to the ores, each step knows its full need.
   */
  function compute(db, plan) {
    const supplied = new Set(plan.supplied || []), need = new Map(), order = [], state = new Map(), loops = new Set()
    const visit = id => {
      if (state.get(id) === 2) return
      if (state.get(id) === 1) { loops.add(id); return }
      state.set(id, 1)
      const r = supplied.has(id) ? null : recipeFor(db, id, plan)
      for (const i of r ? r.inputs : []) visit(i.item)
      state.set(id, 2)
      order.push(id)
    }
    const targets = plan.targets.filter(x => db.items.has(x.item) && x.rate > 0)
    for (const x of targets) { visit(x.item); need.set(x.item, (need.get(x.item) || 0) + x.rate) }
    const steps = [], raw = [], links = [], depth = new Map()
    for (const id of [...order].reverse()) {
      const rate = need.get(id) || 0
      if (!rate) continue
      const r = supplied.has(id) || loops.has(id) ? null : recipeFor(db, id, plan)
      if (!r) { raw.push({ item: id, rate, supplied: supplied.has(id) }); continue }
      const runs = rate / r.output.count, exact = runs * r.time / 60, count = Math.max(1, Math.ceil(exact - 1e-6))
      const m = db.machines.get(r.machines[0]), inputs = r.inputs.map(i => ({ item: i.item, rate: i.count * runs }))
      for (const i of inputs) { need.set(i.item, (need.get(i.item) || 0) + i.rate); links.push({ from: i.item, to: id, rate: i.rate }) }
      steps.push({ item: id, recipe: r, machine: m.id, rate, exact, count, use: exact / count, inputs, power: m.power && !m.power.makes ? m.power.value * count : 0 })
    }
    // Column of each item in the diagram: after everything it needs.
    for (const id of order) {
      const s = steps.find(x => x.item === id)
      depth.set(id, s && s.inputs.length ? 1 + Math.max(...s.inputs.map(i => depth.get(i.item) || 0)) : 0)
    }
    const build = new Map(), park = new Map()
    for (const s of steps) {
      park.set(s.machine, (park.get(s.machine) || 0) + s.count)
      for (const c of db.machines.get(s.machine).cost) build.set(c.item, (build.get(c.item) || 0) + c.count * s.count)
    }
    const ores = steps.filter(s => !s.inputs.length).map(s => ({ item: s.item, rate: s.rate }))
    return {
      targets, steps, raw, links, depth, loops: [...loops], ores: [...ores, ...raw.map(r => ({ item: r.item, rate: r.rate, supplied: r.supplied }))],
      machines: steps.reduce((n, s) => n + s.count, 0), power: steps.reduce((n, s) => n + s.power, 0),
      park: [...park].map(([machine, count]) => ({ machine, count })), build: [...build].map(([item, count]) => ({ item, count })).sort((a, b) => b.count - a.count),
    }
  }

  // ---- The other way round: from what is available to what can be made of it.
  const usable = plan => (plan.have || []).filter(h => h.rate > 0)
  const withHave = plan => ({ ...plan, supplied: [...new Set([...(plan.supplied || []), ...(plan.have || []).map(h => h.item)])] })
  /** What one unit a minute of an item takes from the resources available: Map(resource, units a minute). */
  function takes(db, plan, item) {
    const mine = new Set(usable(plan).map(h => h.item))
    if (mine.has(item)) return new Map()
    return new Map(compute(db, { ...withHave(plan), targets: [{ item, rate: 1 }] }).raw.filter(r => mine.has(r.item)).map(r => [r.item, r.rate]))
  }
  /** The most that can be made of an item when everything available goes into it, or 0 when it needs none of it. */
  const most = (db, plan, item) => { const use = takes(db, plan, item); return use.size ? Math.min(...usable(plan).filter(h => use.has(h.item)).map(h => h.rate / use.get(h.item))) : 0 }
  /**
   * plan: {have: [{item, rate}], targets: [{item, share} or {item, rate, fixed: true}], …}. The fixed quantities are served first; what is
   * left goes to the others, each growing with its share until one of its resources runs out. Nothing usable is left aside.
   */
  function divide(db, plan) {
    const have = usable(plan), left = new Map(have.map(h => [h.item, h.rate]))
    const list = plan.targets.filter(x => db.items.has(x.item)).map(x => ({ item: x.item, fixed: !!x.fixed, share: x.share ?? 1, use: takes(db, plan, x.item), rate: x.fixed ? Math.max(0, x.rate || 0) : 0 }))
    for (const x of list) if (x.fixed) for (const [r, n] of x.use) left.set(r, left.get(r) - n * x.rate)
    const free = r => Math.max(0, left.get(r))
    // Its speed: what it would make alone, times its share.
    let run = list.filter(x => !x.fixed && x.share > 0 && x.use.size)
    for (const x of run) x.speed = x.share * Math.min(...[...x.use].map(([r, n]) => free(r) / n))
    run = run.filter(x => x.speed > 0)
    while (run.length) {
      const pull = new Map()
      for (const x of run) for (const [r, n] of x.use) pull.set(r, (pull.get(r) || 0) + n * x.speed)
      const step = Math.min(...[...pull].map(([r, n]) => free(r) / n))
      for (const x of run) { x.rate += step * x.speed; for (const [r, n] of x.use) left.set(r, left.get(r) - n * step * x.speed) }
      const out = new Set([...pull.keys()].filter(r => left.get(r) <= 1e-9 * have.find(h => h.item === r).rate))
      const next = run.filter(x => ![...x.use.keys()].some(r => out.has(r)))
      if (next.length === run.length) break
      run = next
    }
    return {
      targets: list.map(x => ({ item: x.item, rate: x.rate, fixed: x.fixed, unrelated: !x.use.size, use: [...x.use].map(([item, n]) => ({ item, rate: n * x.rate })) })),
      have: have.map(h => { const l = left.get(h.item), used = h.rate - l; return { item: h.item, rate: h.rate, used, left: l > 1e-6 * h.rate ? l : 0, short: l < -1e-6 * h.rate ? -l : 0 } }),
    }
  }
  /** One calculation for the page, whichever way the plan goes. */
  function solve(db, plan) {
    if (!plan.have) return compute(db, plan)
    const parts = divide(db, plan)
    return { ...compute(db, { ...withHave(plan), targets: parts.targets.filter(x => !x.unrelated) }), parts }
  }

  // A plan in the address of the page: I_X:30,I_Y:12.5;best;I_X=CR_X_v2;-I_Z  (readable, short, checked when it comes back).
  // From what is available: I_X:50p,I_Y:12.5;have;+I_Ore:240  (p: a share of the resources, no p: a fixed quantity).
  function encode(plan) {
    const out = [plan.targets.map(x => x.item + ':' + (plan.have && !x.fixed ? +((x.share ?? 1) * 100).toFixed(1) + 'p' : +x.rate.toFixed(3))).join(',')]
    if (plan.have) out.push('have', ...plan.have.map(h => '+' + h.item + ':' + +h.rate.toFixed(3)))
    if (plan.best) out.push('best')
    for (const [item, recipe] of Object.entries(plan.choice || {})) out.push(item + '=' + recipe)
    for (const id of plan.supplied || []) out.push('-' + id)
    return out.join(';')
  }
  function decode(db, text) {
    const plan = { targets: [], best: false, choice: {}, supplied: [] }
    const [first, ...rest] = String(text || '').split(';'), have = rest.includes('have')
    if (have) plan.have = []
    for (const x of first.split(',').slice(0, 20)) {
      const [item, rate] = x.split(':'), part = have && /p$/.test(rate || ''), n = Number(part ? rate.slice(0, -1) : rate)
      if (!options(db, item).length || !(part ? n >= 0 && n <= 100 : n > 0 && n <= 1e6) || plan.targets.some(y => y.item === item)) continue
      plan.targets.push(part ? { item, share: n / 100 } : have ? { item, rate: n, fixed: true } : { item, rate: n })
    }
    for (const x of rest.slice(0, 200)) {
      if (x === 'best') plan.best = true
      else if (x[0] === '+') {
        const [item, rate] = x.slice(1).split(':'), n = Number(rate)
        if (have && db.items.has(item) && n > 0 && n <= 1e6 && plan.have.length < 20 && !plan.have.some(h => h.item === item)) plan.have.push({ item, rate: n })
      }
      else if (x[0] === '-' && db.items.has(x.slice(1))) plan.supplied.push(x.slice(1))
      else { const [item, recipe] = x.split('='); if (options(db, item).some(r => r.id === recipe)) plan.choice[item] = recipe }
    }
    return plan
  }

  return { FAMILIES, KINDS, EXTRACT, build, mergeRecipes, perMinute, options, defaultRecipe, recipeFor, rateOf, compute, takes, most, divide, solve, encode, decode }
})()
if (typeof module !== 'undefined' && module.exports) module.exports = Factory
