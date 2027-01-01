'use strict'
// Production calculator, both ways: what to build to make so many items a minute, and what to make of what is available. The calculation is in factory.js; the plan lives in the address of
// the page (to share it) and in this browser (to find it again). Loaded before app.js, whose helpers it uses once running.
const Planner = (() => {
  const { icon, svg, nb, nameOf, itemChip, machineChip } = Codex
  const LIMIT = 20
  // Two plans, one per way: a plan with `have` starts from what is available.
  const empty = mode => ({ targets: [], best: false, choice: {}, supplied: [], ...(mode === 'have' ? { have: [] } : {}) })
  let db = null, plan = empty('want'), result = null
  const plans = { want: plan, have: empty('have') }, KEY = { want: 'sr.plan', have: 'sr.planHave' }
  const mode = () => (plan.have ? 'have' : 'want')
  const use = p => { plan = plans[p.have ? 'have' : 'want'] = p; I18n.store.set('sr.planMode', mode()) }
  const ui = { view: ['flow', 'steps', 'build'].includes(I18n.store.get('sr.planView')) ? I18n.store.get('sr.planView') : null, pick: null, zoom: 1 }
  // A phone starts with the steps: a diagram is wide.
  const view = () => ui.view || (matchMedia('(max-width: 760px)').matches ? 'steps' : 'flow')
  const round = n => Number(n.toPrecision(6))
  const saved = () => { try { const l = JSON.parse(I18n.store.get('sr.plans') || '[]'); return Array.isArray(l) ? l.filter(p => p && typeof p.name === 'string' && typeof p.plan === 'string').slice(0, 50) : [] } catch { return [] } }
  const keep = list => I18n.store.set('sr.plans', JSON.stringify(list))

  // ---- What is asked.
  const recipeOf = id => Factory.recipeFor(db, id, plan)
  const machinesFor = x => { const r = recipeOf(x.item); return r ? Number((x.rate / Factory.rateOf(r, 1)).toFixed(3)) : 0 }
  const purityText = r => (!r.purity ? '' : tt(r.purity === 'Impure' ? 'purityImpure' : r.purity === 'Pure' ? 'purityPure' : 'purityNormal'))
  const recipeLabel = (r, all) => [nameOf(db.machines.get(r.machines[0])), purityText(r), r.inputs.length && all.filter(x => x.machines[0] === r.machines[0]).length > 1 ? r.inputs.map(i => nameOf(db.items.get(i.item))).join(' + ') : ''].filter(Boolean).join(' · ')
  const recipeSelect = (id, kind = 'recipe') => { const order = r => ['Impure', null, 'Normal', 'Pure'].indexOf(r.purity), all = Factory.options(db, id).sort((a, b) => order(a) - order(b) || nameOf(db.machines.get(a.machines[0])).localeCompare(nameOf(db.machines.get(b.machines[0])), I18n.lang)), now = recipeOf(id); return all.length > 1 ? `<select data-plan="${kind}" data-item="${esc(id)}" aria-label="${esc(tt('plRecipeOf', nameOf(db.items.get(id))))}">${all.map(r => `<option value="${esc(r.id)}" ${r.id === now.id ? 'selected' : ''}>${esc(recipeLabel(r, all))}</option>`).join('')}</select>` : '' }
  const rowHead = (o, action, i) => `<button type="button" class="tg-i" data-act="codex" data-arg="${esc(o.id)}" title="${esc(nameOf(o))}">${icon(o)}<b>${esc(nameOf(o))}</b></button><button type="button" class="ghost tg-x" data-act="${action}" data-arg="${i}" aria-label="${esc(tt('plRemove', nameOf(o)))}" title="${esc(tt('plRemove', nameOf(o)))}">×</button>`
  const rateField = (kind, i, o, value) => `<label class="tg-n"><input type="number" inputmode="decimal" min="0" step="any" data-plan="${kind}" data-i="${i}" value="${value}" aria-label="${esc(tt('plRate', nameOf(o)))}"><span>${t('plPerMin')}</span></label>`
  const machineField = (kind, i, m, value) => `<label class="tg-n" title="${esc(nameOf(m))}"><input type="number" inputmode="decimal" min="0" step="any" data-plan="${kind}" data-i="${i}" value="${value}" aria-label="${esc(tt('plMachinesOf', nameOf(m)))}"><span>×</span>${icon(m)}</label>`
  function targetHtml(x, i) {
    const o = db.items.get(x.item)
    return `<li class="tg">${rowHead(o, 'planner-remove', i)}${rateField('rate', i, o, round(x.rate))}${machineField('machines', i, db.machines.get(recipeOf(x.item).machines[0]), machinesFor(x))}</li>`
  }
  // Something available: so many a minute, or so many extractors when it comes out of the ground.
  const extracted = id => { const r = recipeOf(id); return r && !r.inputs.length ? r : null }
  function haveHtml(h, i) {
    const o = db.items.get(h.item), r = extracted(h.item)
    return `<li class="tg">${rowHead(o, 'planner-unhave', i)}${rateField('have', i, o, round(h.rate))}${r ? machineField('drills', i, db.machines.get(r.machines[0]), machinesFor(h)) + recipeSelect(h.item, 'drill') : ''}</li>`
  }
  // Something to make of it: a share of what is available (the slider), or a quantity that no longer moves.
  const PIN = '<svg class="ti" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>'
  function makeHtml(x, i) {
    const o = db.items.get(x.item)
    return `<li class="tg mk ck${i % 8}" data-row="${i}">${rowHead(o, 'planner-remove', i)}${rateField('make', i, o, 0)}<button type="button" class="tg-pin" data-act="planner-fix" data-arg="${i}">${PIN}<span></span></button>
      <label class="tg-s"><input type="range" min="0" max="100" step="1" data-plan="share" data-i="${i}" aria-label="${esc(tt('plShareOf', nameOf(o)))}"><b></b></label></li>`
  }
  const best = () => `<div class="choice"><span>${t('cxMachines')}</span>${segments('plan-best', plan.best ? '1' : '0', [['0', tt('plBasic')], ['1', tt('plImproved')]])}</div>`
  const addButton = (act, label, off, first) => `<button type="button" class="pl-add${first ? ' primary' : ''}" data-act="${act}" ${off ? 'disabled' : ''}>${svg('plus')} ${t(label)}</button>`
  function setupHtml() {
    const list = saved(), started = plan.targets.length || (plan.have && plan.have.length)
    const head = `<div class="pl-mode">${segments('plan-mode', mode(), [['want', tt('plModeWant')], ['have', tt('plModeHave')]])}</div>`
    const body = plan.have
      ? `<h2>${t('plHaveTitle')}</h2>${plan.have.length ? `<ul class="tgs">${plan.have.map(haveHtml).join('')}</ul>` : ''}${addButton('planner-pickhave', 'plAddHave', plan.have.length >= LIMIT, !plan.have.length)}
        ${plan.have.length ? `<h2 class="next">${t('plMakeTitle')}${plan.targets.filter(x => !x.fixed).length > 1 ? `<button type="button" class="link" data-act="planner-equal">${t('plEqual')}</button>` : ''}</h2>${plan.targets.length ? `<ul class="tgs">${plan.targets.map(makeHtml).join('')}</ul>${addButton('planner-pick', 'plAddMake', plan.targets.length >= LIMIT)}` : `<p class="note">${t('plMakeHint')}</p>`}` : ''}`
      : `<h2>${t('plWant')}</h2><ul class="tgs">${plan.targets.map(targetHtml).join('')}</ul>${addButton('planner-pick', 'plAdd', plan.targets.length >= LIMIT, !plan.targets.length)}`
    return `${head}${body}${best()}
      ${started ? `<div class="pl-acts">${plan.targets.length ? `<button type="button" data-act="planner-share">${svg('link')} ${t('plShare')}</button><button type="button" data-act="planner-save">${svg('save')} ${t('plSave')}</button>` : ''}<button type="button" class="ghost" data-act="planner-clear">${t('plClear')}</button></div>` : ''}
      ${list.length ? `<h3>${t('plSaved')}</h3><ul class="pls">${list.map((p, i) => `<li><button type="button" class="pl-open" data-act="planner-open" data-arg="${i}">${esc(p.name)}</button><button type="button" class="ghost" data-act="planner-forget" data-arg="${i}" aria-label="${esc(tt('plRemove', p.name))}" title="${esc(tt('plRemove', p.name))}">×</button></li>`).join('')}</ul>` : ''}`
  }
  // The fields follow the calculation without being drawn again: the one being typed in is left alone.
  function follow() {
    if (!plan.have || !result || !result.parts) return
    const set = (f, v) => { if (f && f !== document.activeElement && f.value !== String(v)) f.value = v }
    plan.targets.forEach((x, i) => {
      const row = $(`#pl-setup [data-row="${i}"]`), part = result.parts.targets.find(y => y.item === x.item)
      if (!row || !part) return
      const pin = row.querySelector('.tg-pin'), slide = row.querySelector('[data-plan="share"]'), pct = Math.round((x.share ?? 0) * 100)
      row.classList.toggle('fixed', !!x.fixed); row.classList.toggle('alone', plan.targets.filter(y => !y.fixed).length < 2); row.classList.toggle('off', part.unrelated)
      pin.setAttribute('aria-pressed', !!x.fixed); pin.title = tt(x.fixed ? 'plFreeHint' : 'plFixHint'); pin.setAttribute('aria-label', pin.title); pin.querySelector('span').textContent = tt(part.unrelated ? 'plUnrelated' : x.fixed ? 'plFixed' : 'plAuto')
      set(row.querySelector('[data-plan="make"]'), round(part.rate)); set(slide, pct)
      row.querySelector('.tg-s b').textContent = I18n.pct(x.share ?? 0)
    })
  }
  // The shares always make 100 %: the others keep their proportions around the one that moves.
  function setShare(i, v) {
    const others = plan.targets.filter((x, k) => k !== i && !x.fixed), sum = others.reduce((n, x) => n + x.share, 0)
    plan.targets[i].share = others.length ? v : 1
    for (const x of others) x.share = sum > 0 ? x.share / sum * (1 - v) : (1 - v) / others.length
  }
  function balance() {
    const list = plan.targets.filter(x => !x.fixed), sum = list.reduce((n, x) => n + (x.share || 0), 0)
    for (const x of list) x.share = sum > 0 ? (x.share || 0) / sum : 1 / list.length
  }

  // ---- Choice of an item: everything a machine makes, by family, with a search.
  const found = (o, k) => !k || Codex.plain(nameOf(o)).includes(k) || Codex.plain(o.name.en).includes(k)
  const byName = (a, b) => nameOf(a).localeCompare(nameOf(b), I18n.lang)
  const pickButton = (o, act, off, note = '') => `<button type="button" class="pki f-${o.kind}" data-act="${act}" data-arg="${esc(o.id)}" ${off ? 'disabled' : ''}>${icon(o)}<span>${esc(nameOf(o))}${note ? `<small>${note}</small>` : ''}</span></button>`
  const groupHtml = (title, list) => (list.length ? `<h4>${title}</h4><div class="pk">${list.join('')}</div>` : '')
  function pickerHtml(q, what) {
    const k = Codex.plain((q || '').trim())
    if (what === 'have') {
      // What can be available: what comes out of the ground first, then everything a machine uses.
      const taken = new Set(plan.have.map(h => h.item)), all = [...db.items.values()].filter(o => o.usedIn.some(r => db.recipes.get(r).time > 0) && found(o, k)).sort(byName)
      return ['raw', 'part', 'supply', 'gear', 'found'].map(g => groupHtml(t('cxKind_' + g), all.filter(o => o.kind === g).map(o => pickButton(o, 'planner-choosehave', taken.has(o.id))))).join('') || `<p class="empty">${t('cxNone')}</p>`
    }
    const taken = new Set(plan.targets.map(x => x.item)), all = [...db.items.values()].filter(o => Factory.options(db, o.id).length && found(o, k)).sort(byName)
    if (plan.have) {
      const can = all.map(o => ({ o, max: Factory.most(db, plan, o.id) })).filter(x => x.max > 0).map(x => {
        const more = Factory.solve(db, { ...plan, targets: [{ item: x.o.id, share: 1 }] }).ores.filter(r => !r.supplied).map(r => db.items.get(r.item))
        return { ...x, more }
      })
      const card = x => pickButton(x.o, 'planner-choose', taken.has(x.o.id), `<b>${t('plUpTo', t('perMinute', nb(x.max)))}</b>${x.more.length ? `<span class="more-in" title="${esc(x.more.map(nameOf).join(', '))}">+ ${x.more.map(o => icon(o)).join('')}</span>` : ''}`)
      return groupHtml(t('plAlone'), can.filter(x => !x.more.length).map(card)) + groupHtml(t('plNeedsMore'), can.filter(x => x.more.length).map(card)) || `<p class="empty">${t('cxNone')}</p>`
    }
    return ['part', 'supply', 'gear', 'raw'].map(g => groupHtml(t('cxKind_' + g), all.filter(o => o.kind === g).map(o => pickButton(o, 'planner-choose', taken.has(o.id))))).join('') || `<p class="empty">${t('cxNone')}</p>`
  }
  const chooserHtml = what => `<label class="cx-search">${svg('search')}<input type="search" id="pl-q" data-what="${what}" autocomplete="off" placeholder="${esc(tt('cxSearch'))}" aria-label="${esc(tt('cxSearch'))}"></label><div class="pk-list" id="pl-pick">${pickerHtml('', what)}</div>`
  const pick = what => {
    // One search field in the page at a time: the one of the empty page makes room for the one of the window.
    if ($('#pl-out #pl-q')) { $('#pl-q').focus(); $('#pl-out').scrollIntoView({ block: 'nearest', behavior: calm() ? 'auto' : 'smooth' }); return }
    modal(tt(what === 'have' ? 'plAddHave' : plan.have ? 'plAddMake' : 'plAdd'), chooserHtml(what), [{ label: tt('close'), kind: 'ghost' }], { wide: true, backdrop: true })
  }

  // ---- Result.
  const tileHtml = (id, label, value, note = '') => `<div class="ptile k-${id}">${svg(id)}<span><small>${label}</small><b>${value}</b>${note ? `<em>${note}</em>` : ''}</span></div>`
  // How many of each generator would feed it: the smallest number first.
  function generators() {
    return [...db.machines.values()].filter(m => m.power && m.power.makes && m.family === 'energy').map(m => ({ id: m.id, count: Math.ceil(result.power / m.power.value) })).sort((a, b) => a.count - b.count || db.machines.get(a.id).power.value - db.machines.get(b.id).power.value)
  }
  function tilesHtml() {
    // What is already available is not to be extracted again.
    const ore = result.ores.filter(o => !plan.have || !plan.have.some(h => h.item === o.item)).reduce((n, o) => n + o.rate, 0), cost = result.build.reduce((n, c) => n + c.count, 0)
    return `<div class="ptiles">${tileHtml('machine', t('cxMachines'), nb(result.machines), t('plKinds', result.park.length))}${tileHtml('bolt', t('powerLabel'), nb(result.power))}${plan.have && !ore ? '' : tileHtml('ore', t(plan.have ? 'plRawMore' : 'plRaw'), t('perMinute', nb(ore)))}${tileHtml('build', t('plBuild'), nb(cost))}</div>`
  }
  // What comes out of what is available: the products, then each resource and where it goes.
  function partsHtml() {
    const { targets, have } = result.parts, colour = new Map(plan.targets.map((x, i) => [x.item, 'ck' + i % 8])), all = have.every(h => !h.left && !h.short)
    const bars = have.map(h => {
      const o = db.items.get(h.item), scale = Math.max(h.rate, h.used), state = h.short ? `<b class="bad">${t('plShort', t('perMinute', nb(h.short)))}</b>` : h.left ? `<b><button type="button" class="link warn" data-act="planner-pick">${t('plLeft', t('perMinute', nb(h.left)))}</button></b>` : `<b class="ok">${t('plAllUsed')}</b>`
      return `<li class="rb${h.short ? ' short' : ''}"><div class="rb-h">${icon(o)}<span><b>${esc(nameOf(o))}</b> <small>${t('perMinute', nb(h.rate))}</small></span>${state}</div><div class="rb-b">${targets.flatMap(x => x.use.filter(u => u.item === h.item && u.rate > 0).map(u => `<i class="${colour.get(x.item)}" data-w="${(u.rate / scale * 100).toFixed(2)}" title="${esc(nameOf(db.items.get(x.item)) + ' · ' + tt('perMinute', nb(u.rate)))}"></i>`)).join('')}</div></li>`
    }).join('')
    return `<div class="block pl-parts${all ? ' full' : ''}">${targets.length ? `<h2>${t('plGet')}</h2><div class="gets">${targets.map(x => `<button type="button" class="get ${colour.get(x.item)}" data-act="codex" data-arg="${esc(x.item)}">${icon(db.items.get(x.item))}<span><b>${t('perMinute', nb(x.rate))}</b><small>${esc(nameOf(db.items.get(x.item)))}</small></span></button>`).join('')}</div>` : ''}<ul class="rbs">${bars}</ul></div>`
  }
  // A step: what it makes, with which machines, from what; another recipe or "I already have it" in one click.
  function stepHtml(s) {
    const m = db.machines.get(s.machine)
    return `<li class="st f-${m.family}" data-step="${esc(s.item)}">
      <div class="st-o">${itemChip(s.item, 0, s.rate)}${s.inputs.length ? `<button type="button" class="ghost st-have" data-act="planner-have" data-arg="${esc(s.item)}" title="${esc(tt('plHaveHint'))}">${t('plHave')}</button>` : ''}</div>
      <div class="st-m">${icon(m)}<div><b>${nb(s.count)} × ${esc(nameOf(m))}</b><div class="bar"><i data-w="${Math.round(s.use * 100)}"></i></div><small>${t('plUse', I18n.pct(s.use))}${s.power ? ' · ' + Codex.powerText({ value: s.power }) : ''}</small>
        ${recipeSelect(s.item)}</div></div>
      ${s.inputs.length ? `<div class="st-i">${s.inputs.map(i => itemChip(i.item, 0, i.rate, 'mini')).join('')}</div>` : ''}</li>`
  }
  const mine = id => !!plan.have && plan.have.some(h => h.item === id)
  const rawHtml = r => `<li class="st have"><div class="st-o">${itemChip(r.item, 0, r.rate)}${mine(r.item) || !r.supplied ? '' : `<button type="button" class="ghost st-have on" data-act="planner-have" data-arg="${esc(r.item)}">${t('plHave')} ✓</button>`}</div></li>`
  function stepsHtml() {
    const have = result.raw.map(rawHtml)
    return `<ol class="sts">${result.steps.map(stepHtml).join('')}${have.join('')}</ol>`
  }
  function buildHtml() {
    const g = result.power ? generators() : []
    return `<div class="pl-cols"><section><h3>${t('cxMachines')}</h3><div class="its">${result.park.slice().sort((a, b) => b.count - a.count).map(p => machineChip(p.machine, '× ' + nb(p.count))).join('')}</div></section>
      <section><h3>${t('plBuild')}</h3><div class="its">${result.build.map(c => itemChip(c.item, c.count)).join('')}</div></section>
      ${g.length ? `<section><h3>${t('plGenerators')}</h3><div class="its">${g.map(x => machineChip(x.id, '× ' + nb(x.count))).join('')}</div></section>` : ''}</div>`
  }

  // ---- Diagram: from the ores (left) to the products (right). One node per item, a link per ingredient, thicker when more flows.
  const W = 196, H = 62, GX = 76, GY = 14
  // Where the person put a node of the diagram: {item: [dx, dy]}, counted from its place in the automatic layout. Kept in the browser,
  // so that a node stays where it was put when the plan changes around it.
  const moved = (() => { try { const v = JSON.parse(I18n.store.get('sr.planMoved') || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {} } catch { return {} } })()
  const keepMoved = () => I18n.store.set('sr.planMoved', JSON.stringify(moved))
  const offsetOf = id => { const m = moved[id]; return Array.isArray(m) && Number.isFinite(m[0]) && Number.isFinite(m[1]) ? m : [0, 0] }
  const curve = (a, b) => { const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2, bend = Math.max(30, Math.abs(x2 - x1) / 2); return `M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}` }
  let drawn = null
  function layout() {
    const nodes = [...result.steps, ...result.raw].map(s => ({ id: s.item, col: result.depth.get(s.item) || 0, s })), byId = new Map(nodes.map(n => [n.id, n]))
    const cols = []
    for (const n of nodes) (cols[n.col] = cols[n.col] || []).push(n)
    const list = cols.filter(Boolean)
    list.forEach((c, x) => c.forEach((n, i) => { n.x = x * (W + GX); n.pos = i }))
    const around = (n, side) => result.links.filter(l => l[side === 'from' ? 'to' : 'from'] === n.id).map(l => byId.get(l[side])).filter(Boolean)
    // Each column in the order of what it is linked to: fewer links cross.
    for (let k = 0; k < 6; k++) for (const c of k % 2 ? [...list].reverse() : list) {
      for (const n of c) { const a = around(n, k % 2 ? 'to' : 'from'); n.want = a.length ? a.reduce((s, m) => s + m.pos, 0) / a.length : n.pos }
      c.sort((a, b) => a.want - b.want || a.pos - b.pos); c.forEach((n, i) => { n.pos = i })
    }
    const tall = Math.max(...list.map(c => c.length)), height = tall * (H + GY) - GY
    for (const c of list) { const top = (height - (c.length * (H + GY) - GY)) / 2; for (const n of c) n.y = top + n.pos * (H + GY) }
    // Then each node goes where the person put it; the frame grows to hold them all.
    for (const n of nodes) { const [dx, dy] = offsetOf(n.id); n.x += dx; n.y += dy }
    const left = Math.min(0, ...nodes.map(n => n.x)), top = Math.min(0, ...nodes.map(n => n.y))
    // On the whole screen the diagram keeps free room on its left and above it, to put things there.
    const room = ui.full ? 240 : 0
    for (const n of nodes) { n.x += room - left; n.y += room - top }
    return { nodes, byId, width: Math.max(list.length * (W + GX) - GX, ...nodes.map(n => n.x + W)), height: Math.max(height, ...nodes.map(n => n.y + H)) }
  }
  const zoomHtml = () => `<div class="fl-zoom"><button type="button" data-act="planner-zoom" data-arg="1.25" aria-label="${esc(tt('zoomIn'))}" title="${esc(tt('zoomIn'))}">+</button><button type="button" data-act="planner-zoom" data-arg="0.8" aria-label="${esc(tt('zoomOut'))}" title="${esc(tt('zoomOut'))}">−</button><button type="button" data-act="planner-zoom" data-arg="fit" aria-label="${esc(tt('plFit'))}" title="${esc(tt('plFit'))}">⤢</button><button type="button" data-act="planner-zoom" data-arg="full" aria-pressed="${ui.full ? 'true' : 'false'}" aria-label="${esc(tt(ui.full ? 'plFullExit' : 'plFull'))}" title="${esc(tt(ui.full ? 'plFullExit' : 'plFull'))}">${ui.full ? '✕' : '⛶'}</button>${Object.keys(moved).length ? `<button type="button" data-act="planner-zoom" data-arg="reset" aria-label="${esc(tt('plReset'))}" title="${esc(tt('plReset'))}">⟲</button>` : ''}</div>`
  function flowHtml() {
    const g = layout(), most = Math.max(...result.links.map(l => l.rate), 1), pad = 16
    drawn = g
    const links = result.links.map(l => {
      const a = g.byId.get(l.from), b = g.byId.get(l.to)
      if (!a || !b) return ''
      const d = curve(a, b)
      const w = (1.4 + 4 * Math.sqrt(l.rate / most)).toFixed(1)
      return `<g data-from="${esc(l.from)}" data-to="${esc(l.to)}"><path class="ln" d="${d}" stroke-width="${w}"/><path class="mv" d="${d}" stroke-width="${w}"/></g>`
    }).join('')
    const nodes = g.nodes.map(n => {
      const o = db.items.get(n.id), m = n.s.machine && db.machines.get(n.s.machine), end = result.targets.some(x => x.item === n.id)
      return `<button type="button" class="nd f-${m ? m.family : 'found'}${end ? ' end' : ''}" data-act="planner-node" data-arg="${esc(n.id)}" data-x="${n.x + pad}" data-y="${n.y + pad}">${icon(o)}<span><b>${esc(nameOf(o))}</b><small>${t('perMinute', nb(n.s.rate))}</small></span>${m ? `<span class="nd-m" title="${esc(nameOf(m))}">${icon(m)}<b>${nb(n.s.count)}</b></span>` : `<span class="nd-m">✓</span>`}</button>`
    }).join('')
    return `<div class="fl" id="fl" tabindex="0" role="group" aria-label="${esc(tt('plFlow'))}"><div class="fl-size"><div class="fl-in" data-width="${g.width + 2 * pad}" data-height="${g.height + 2 * pad}"><svg viewBox="${-pad} ${-pad} ${g.width + 2 * pad} ${g.height + 2 * pad}" aria-hidden="true">${links}</svg>${nodes}</div></div></div>
      <p class="note">${t('plFlowHint')} ${t('plMoveHint')}</p><ol class="sts" id="fl-step"></ol>`
  }
  // fit: 'start' stays readable (the diagram slides), 'all' shows everything.
  function sizeFlow(fit) {
    const box = $('#fl')
    if (!box) return
    const inner = box.querySelector('.fl-in')
    if (fit) ui.zoom = Math.min(1, Math.max(fit === 'all' ? .25 : .72, (box.clientWidth - 4) / +inner.dataset.width))
    // On the whole screen the frame is at least as large as the screen: a node can be put anywhere in sight.
    if (ui.full) { inner.dataset.width = Math.max(+inner.dataset.width, Math.floor(box.clientWidth / ui.zoom) - 2); inner.dataset.height = Math.max(+inner.dataset.height, Math.floor(box.clientHeight / ui.zoom) - 2) }
    const w = +inner.dataset.width, h = +inner.dataset.height
    inner.querySelector('svg').setAttribute('viewBox', `-16 -16 ${w} ${h}`)
    inner.style.width = w + 'px'; inner.style.height = h + 'px'; inner.style.transform = `scale(${ui.zoom})`
    const size = box.querySelector('.fl-size'); size.style.width = w * ui.zoom + 'px'; size.style.height = h * ui.zoom + 'px'
    inner.querySelectorAll('.nd').forEach(n => { n.style.left = n.dataset.x + 'px'; n.style.top = n.dataset.y + 'px' })
  }
  // Everything an item needs and everything it goes into.
  function related(id) {
    const out = new Set([id]), walk = (from, side, other) => { for (const l of result.links) if (l[side] === from && !out.has(l[other] + side)) { out.add(l[other]); out.add(l[other] + side); walk(l[other], side, other) } }
    walk(id, 'to', 'from'); walk(id, 'from', 'to')
    return out
  }
  function light(id) {
    const box = $('#fl')
    if (!box) return
    const on = id ? related(id) : null
    box.classList.toggle('lit', !!on)
    box.querySelectorAll('.nd').forEach(n => n.classList.toggle('on', !!on && on.has(n.dataset.arg)))
    box.querySelectorAll('g').forEach(g => g.classList.toggle('on', !!on && on.has(g.dataset.from) && on.has(g.dataset.to)))
  }
  function pickNode(id) {
    ui.pick = ui.pick === id ? null : id
    light(ui.pick)
    const s = ui.pick && result.steps.find(x => x.item === ui.pick), r = ui.pick && result.raw.find(x => x.item === ui.pick), box = $('#fl-step')
    box.innerHTML = s ? stepHtml(s) : r ? rawHtml(r) : ''
    dyn(box)
    if (ui.pick) box.scrollIntoView({ block: 'nearest', behavior: calm() ? 'auto' : 'smooth' })
  }

  // ---- Drawing.
  const page = (icon, title, text, what) => `<div class="block pl-empty">${svg(icon)}<h2>${t(title)}</h2><p>${t(text)}</p>${chooserHtml(what)}</div>`
  function paintResult() {
    result = Factory.solve(db, plan)
    const box = $('#pl-out')
    I18n.store.set(KEY[mode()], Factory.encode(plan))
    if (S.view === 'planner') history.replaceState(null, '', address())
    follow()
    if (plan.have && !plan.have.length) { box.innerHTML = page('ore', 'plHaveTitle', 'plHaveText', 'have'); return }
    if (plan.have && !plan.targets.length) { box.innerHTML = (result.parts.have.length ? partsHtml() : '') + page('planner', 'plCanMake', 'plCanMakeText', 'make'); dyn(box); return }
    if (!result.targets.length) {
      box.innerHTML = plan.targets.length ? `<div class="block pl-empty"><p class="empty">${t('plNoRate')}</p></div>` : page('planner', 'plEmptyTitle', 'plEmptyText', 'make')
      return
    }
    const v = view()
    if (v !== 'flow' && ui.full) { ui.full = false; document.documentElement.classList.remove('pl-full') }
    const old = $('#fl'), at = old && [old.scrollLeft, old.scrollTop]
    box.innerHTML = `${plan.have ? partsHtml() : ''}${tilesHtml()}<div class="block pl-res${ui.full && v === 'flow' ? ' full' : ''}"><div class="pl-views">${segments('plan-view', v, [['flow', tt('plFlow')], ['steps', tt('plSteps')], ['build', tt('plMaterials')]])}${v === 'flow' ? zoomHtml() : ''}</div>${v === 'flow' ? flowHtml() : v === 'steps' ? stepsHtml() : buildHtml()}</div><p class="note">${t('plNote')}</p>`
    dyn(box)
    if (v === 'flow') {
      sizeFlow(at ? '' : 'start')
      if (at) $('#fl').scrollTo(...at)
      const id = ui.pick; ui.pick = null
      if (id && result.depth.has(id)) pickNode(id)
    }
  }
  function paint() { setHtml($('#pl-setup'), setupHtml()); paintResult(); if (plan.have) follow() }
  const address = () => '#planner' + (plan.targets.length || (plan.have && plan.have.length) ? '/' + Factory.encode(plan) : '')
  async function render(again) {
    const root = $('#view-planner')
    if (!db) root.innerHTML = `<div class="cx-wait" role="status"><i></i>${t('loading')}</div>`
    let next
    try { next = await Codex.load() } catch (e) { root.innerHTML = `<p class="empty">${esc(errorText(e))}</p>`; return }
    const first = !db
    if (db !== next) {
      db = next; again = true
      // The two plans are read again: in this browser the first time, then against the data that has just changed.
      const read = m => { const p = Factory.decode(db, first ? I18n.store.get(KEY[m]) : Factory.encode(plans[m])); if (m === 'have') { p.have = p.have || [] } else delete p.have; return p }
      const last = first ? I18n.store.get('sr.planMode') : mode()
      plans.want = read('want'); plans.have = read('have'); plan = plans[last === 'have' ? 'have' : 'want']
    }
    if (ui.wanted) { use(Factory.decode(db, ui.wanted)); again = true }
    balance()
    ui.wanted = ''
    if (!again && $('#pl-out')) { if (S.view === 'planner') history.replaceState(null, '', address()); return }
    root.innerHTML = `<header class="cx-head"><div class="cx-h"><h1>${t('tabPlanner')}</h1>${Codex.sourceHtml()}</div></header><div class="pl"><section class="block" id="pl-setup"></section><div id="pl-out"></div></div>`
    paint()
  }

  // ---- What the page does.
  async function add(id) {
    if (!db) await render()
    if (S.view !== 'planner') { ui.wanted = ''; if (plan.have) use(plans.want); goto('planner') }
    if (plan.have) {
      if (plan.targets.length >= LIMIT || plan.targets.some(x => x.item === id) || !Factory.options(db, id).length) return
      const n = plan.targets.filter(x => !x.fixed).length
      for (const x of plan.targets) if (!x.fixed) x.share *= n / (n + 1)
      plan.targets.push({ item: id, share: 1 / (n + 1) })
    } else if (plan.targets.length < LIMIT && !plan.targets.some(x => x.item === id) && Factory.options(db, id).length) {
      plan.supplied = plan.supplied.filter(x => x !== id)
      plan.targets.push({ item: id, rate: round(Factory.rateOf(recipeOf(id), 1)) })
    }
    if ($('#pl-out')) paint()
  }
  // Something available: as much as one extractor gives, or 60 a minute.
  async function addHave(id) {
    if (!db) await render()
    if (S.view !== 'planner') { ui.wanted = ''; use(plans.have); goto('planner') }
    if (plan.have.length < LIMIT && !plan.have.some(h => h.item === id)) {
      const r = extracted(id)
      plan.have.push({ item: id, rate: r ? round(Factory.rateOf(r, 1)) : 60 })
      plan.targets = plan.targets.filter(x => x.item !== id); balance()
    }
    if ($('#pl-out')) paint()
  }
  async function act(a, arg) {
    if (a === 'planner-add') return add(arg)
    if (a === 'planner-from') return addHave(arg)
    if (a === 'planner-pick') return pick('make')
    if (a === 'planner-pickhave') return pick('have')
    if (a === 'planner-choosehave') { if (!$('#modal').hidden) closeModal(); await addHave(arg); $(`[data-plan="have"][data-i="${plan.have.length - 1}"]`)?.select(); return }
    if (a === 'planner-choose') { if (!$('#modal').hidden) closeModal(); await add(arg); if (!plan.have) $(`[data-plan="rate"][data-i="${plan.targets.length - 1}"]`)?.select(); return }
    if (a === 'planner-remove') { plan.targets.splice(Number(arg), 1); if (!plan.targets.length && !plan.have) { plan.choice = {}; plan.supplied = [] } balance() }
    else if (a === 'planner-unhave') plan.have.splice(Number(arg), 1)
    else if (a === 'planner-equal') { const l = plan.targets.filter(x => !x.fixed); for (const x of l) x.share = 1 / l.length }
    else if (a === 'planner-fix') {
      const x = plan.targets[Number(arg)], part = result.parts.targets.find(y => y.item === x.item)
      if (x.fixed) { const n = plan.targets.filter(y => !y.fixed).length; for (const y of plan.targets) if (!y.fixed) y.share *= n / (n + 1); delete x.fixed; delete x.rate; x.share = 1 / (n + 1) } else { x.fixed = true; x.rate = round(part.rate); delete x.share; balance() }
    }
    else if (a === 'planner-have') plan.supplied = plan.supplied.includes(arg) ? plan.supplied.filter(x => x !== arg) : [...plan.supplied, arg]
    else if (a === 'planner-node') return pickNode(arg)
    else if (a === 'planner-zoom') { if (arg === 'full') { ui.full = !ui.full; document.documentElement.classList.toggle('pl-full', ui.full); paintResult(); sizeFlow('all') } else if (String(arg).startsWith('back:')) { delete moved[String(arg).slice(5)]; keepMoved(); paintResult() } else if (arg === 'reset') { for (const k of Object.keys(moved)) delete moved[k]; keepMoved(); paintResult() } else if (arg === 'fit') sizeFlow('all'); else { ui.zoom = Math.min(1.5, Math.max(.25, ui.zoom * Number(arg))); sizeFlow() } return }
    else if (a === 'planner-share') { const ok = await copyText(location.origin + location.pathname + address()); toast(tt(ok ? 'plShared' : 'copyFailed')); return }
    else if (a === 'planner-clear') { use({ ...empty(mode()), best: plan.best }); ui.pick = null }
    else if (a === 'planner-open') { const p = saved()[Number(arg)]; if (p) use(Factory.decode(db, p.plan)); balance(); ui.pick = null }
    else if (a === 'planner-forget') { const l = saved(); l.splice(Number(arg), 1); keep(l) }
    else if (a === 'planner-save') {
      const name = plan.targets.map(x => nameOf(db.items.get(x.item))).slice(0, 2).join(', ')
      return modal(tt('plSave'), `<div class="form-line"><label for="pl-name">${t('plName')}</label><input type="text" id="pl-name" maxlength="60" value="${esc(name)}"></div><p class="note">${t('plSaveHint')}</p>`, [{ label: tt('cancel'), kind: 'ghost' }, { label: tt('plSave'), run: box => {
        const n = box.querySelector('#pl-name').value.trim() || name, l = saved().filter(p => p.name !== n)
        keep([{ name: n, plan: Factory.encode(plan) }, ...l]); setHtml($('#pl-setup'), setupHtml()); toast(tt('plSavedDone'))
      } }])
    }
    paint()
  }
  function segment(d) {
    if (d.planMode) { if (d.planMode !== mode()) { use(plans[d.planMode]); ui.pick = null; paint() } $(`[data-plan-mode="${d.planMode}"]`)?.focus({ preventScroll: true }); return true }
    if (d.planBest !== undefined) { plan.best = d.planBest === '1'; plan.choice = {}; paint(); return true }
    if (d.planView) { ui.view = d.planView; I18n.store.set('sr.planView', d.planView); paintResult(); $(`[data-plan-view="${d.planView}"]`)?.focus({ preventScroll: true }); return true }
    return false
  }
  document.addEventListener('input', e => {
    const f = e.target, kind = f.dataset && f.dataset.plan
    if (f.id === 'pl-q') { $('#pl-pick').innerHTML = pickerHtml(f.value, f.dataset.what); return }
    if (!['rate', 'machines', 'have', 'drills', 'make', 'share'].includes(kind)) return
    const i = Number(f.dataset.i), n = Math.min(1e6, Math.max(0, Number(f.value) || 0)), other = k => $(`#pl-setup [data-plan="${k}"][data-i="${f.dataset.i}"]`)
    if (kind === 'share') { if (plan.targets[i]) setShare(i, Math.min(100, n) / 100) }
    // A quantity typed by hand stays: the others share the rest.
    else if (kind === 'make') { const x = plan.targets[i]; if (x) { x.rate = n; if (!x.fixed) { x.fixed = true; delete x.share; balance() } } }
    else {
      const x = (kind === 'have' || kind === 'drills' ? plan.have : plan.targets)[i], by = kind === 'machines' || kind === 'drills'
      if (!x) return
      // The two fields say the same thing: the one that is not being typed in follows.
      x.rate = by ? n * Factory.rateOf(recipeOf(x.item), 1) : n
      const twin = other({ rate: 'machines', machines: 'rate', have: 'drills', drills: 'have' }[kind])
      if (twin) twin.value = by ? round(x.rate) : machinesFor(x)
    }
    paintResult()
  })
  document.addEventListener('change', e => {
    const f = e.target
    if (!f.dataset || (f.dataset.plan !== 'recipe' && f.dataset.plan !== 'drill')) return
    // Another extractor or another deposit: the same number of extractors, another quantity.
    const own = f.dataset.plan === 'drill' && plan.have.find(h => h.item === f.dataset.item), count = own ? machinesFor(own) : 0
    const standard = Factory.defaultRecipe(db, f.dataset.item, plan.best)
    if (standard && standard.id === f.value) delete plan.choice[f.dataset.item]; else plan.choice[f.dataset.item] = f.value
    if (own) own.rate = round(Factory.rateOf(recipeOf(own.item), count))
    paint()
  })
  // A mouse drags the diagram; a finger already scrolls it.
  let drag = null
  // Right click on the diagram: what can be done with the node under the pointer, or with the diagram.
  const closeMenu = () => { const m = $('#fl-menu'); if (m) m.remove() }
  document.addEventListener('contextmenu', e => {
    const box = e.target.closest && e.target.closest('#fl')
    if (!box || !result) return
    e.preventDefault(); closeMenu()
    const el = e.target.closest('.nd'), id = el && el.dataset.arg, o = id && db.items.get(id), i = id ? plan.targets.findIndex(x => x.item === id) : -1
    const item = (act, arg, label) => `<button type="button" role="menuitem" data-act="${act}" data-arg="${esc(String(arg))}">${label}</button>`
    const rows = []
    if (id) {
      if (result.steps.some(x => x.item === id)) rows.push(item('planner-node', id, esc(tt('plRecipeOf', nameOf(o)))))
      if (i >= 0) rows.push(item('planner-remove', i, esc(tt('plRemove', nameOf(o)))))
      else if (result.steps.some(x => x.item === id)) rows.push(item('planner-have', id, t('plHave')))
      if (moved[id]) rows.push(item('planner-zoom', 'back:' + id, t('plPutBack')))
      rows.push('<hr>')
    }
    rows.push(item(plan.have ? 'planner-pickhave' : 'planner-pick', '', `${svg('plus')} ${t(plan.have ? 'plAddHave' : 'plAdd')}`))
    if (Object.keys(moved).length) rows.push(item('planner-zoom', 'reset', t('plReset')))
    rows.push(item('planner-zoom', 'full', t(ui.full ? 'plFullExit' : 'plFull')))
    const m = document.createElement('div')
    m.id = 'fl-menu'; m.className = 'fl-menu'; m.setAttribute('role', 'menu'); m.innerHTML = rows.join('')
    document.body.appendChild(m)
    const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1
    m.style.left = Math.min(e.clientX / z, innerWidth / z - m.offsetWidth - 8) + 'px'; m.style.top = Math.min(e.clientY / z, innerHeight / z - m.offsetHeight - 8) + 'px'
    m.querySelector('button')?.focus({ preventScroll: true })
  })
  document.addEventListener('click', () => setTimeout(closeMenu, 0))
  addEventListener('scroll', closeMenu, true); addEventListener('resize', closeMenu)
  // The diagram on the whole screen is left with Escape, or when another view of the result is chosen.
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#fl-menu')) { closeMenu(); return } if (e.key === 'Escape' && ui.full && $('#fl')) { ui.full = false; document.documentElement.classList.remove('pl-full'); paintResult() } })
  // Dragged by one of its nodes (mouse or pen), the node moves and its links follow: the person lays the diagram out as they like.
  document.addEventListener('pointerdown', e => {
    const box = e.pointerType !== 'touch' && e.button === 0 && e.target.closest && e.target.closest('#fl')
    if (!box) return
    const el = e.target.closest('.nd'), n = el && drawn && drawn.byId.get(el.dataset.arg)
    drag = { box, x: e.clientX, y: e.clientY, l: box.scrollLeft, t: box.scrollTop, on: false, ...(n ? { el, n, nx: n.x, ny: n.y } : {}) }
  })
  addEventListener('pointermove', e => {
    if (!drag) return
    if (!drag.on && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 5) { drag.on = true; drag.box.classList.add('drag'); if (drag.el) drag.el.classList.add('moving') }
    if (!drag.on) return
    if (!drag.n) { drag.box.scrollLeft = drag.l - e.clientX + drag.x; drag.box.scrollTop = drag.t - e.clientY + drag.y; return }
    const n = drag.n, pad = 16
    // The node follows the pointer; it stops at the left and top edges of the frame, which grows to the right and downwards.
    n.x = Math.max(0, drag.nx + (e.clientX - drag.x) / ui.zoom); n.y = Math.max(0, drag.ny + (e.clientY - drag.y) / ui.zoom)
    drag.el.dataset.x = n.x + pad; drag.el.dataset.y = n.y + pad
    drag.el.style.left = n.x + pad + 'px'; drag.el.style.top = n.y + pad + 'px'
    const inner = drag.box.querySelector('.fl-in'), needW = n.x + W + 2 * pad + 40, needH = n.y + H + 2 * pad + 40
    if (needW > +inner.dataset.width || needH > +inner.dataset.height) { inner.dataset.width = Math.max(+inner.dataset.width, needW); inner.dataset.height = Math.max(+inner.dataset.height, needH); sizeFlow() }
    drag.box.querySelectorAll('g').forEach(g => {
      if (g.dataset.from !== n.id && g.dataset.to !== n.id) return
      const a = drawn.byId.get(g.dataset.from), b = drawn.byId.get(g.dataset.to)
      if (a && b) g.querySelectorAll('path').forEach(p => p.setAttribute('d', curve(a, b)))
    })
  })
  addEventListener('pointerup', () => {
    if (drag && drag.on) {
      const b = drag.box; addEventListener('click', e => { if (b.contains(e.target)) { e.stopPropagation(); e.preventDefault() } }, { capture: true, once: true }); setTimeout(() => b.classList.remove('drag'), 0)
      if (drag.n) { const was = offsetOf(drag.n.id); moved[drag.n.id] = [Math.round(was[0] + drag.n.x - drag.nx), Math.round(was[1] + drag.n.y - drag.ny)]; keepMoved(); paintResult() }
    }
    drag = null
  })
  document.addEventListener('pointerover', e => { const n = e.pointerType === 'mouse' && e.target.closest && e.target.closest('#fl .nd'); if (n) light(n.dataset.arg); else if (e.target.closest && e.target.closest('#fl')) light(ui.pick) })
  return { render, act, segment, set wanted(v) { ui.wanted = v } }
})()
