'use strict'
// Encyclopedia: every machine and every item of the game, with their recipes, whatever the progress of the world. The data comes from
// factory.js; the texts from the language files and from the names of the game. Loaded before app.js, whose helpers it uses once running.
const Codex = (() => {
  const ui = { mode: 'machines', filter: 'all', q: '', open: null, key: '' }
  const nb = (n, d = 2) => I18n.nb(Number(n.toFixed(n < 1 ? 3 : d)))
  const icon = (o, big) => (o && o.icon ? `<img src="${esc(big ? o.icon.replace(/-64\.png$/, '-128.png') : o.icon)}" width="${big ? 88 : 40}" height="${big ? 88 : 40}" alt="" loading="lazy">` : `<span class="noicon" aria-hidden="true">${esc((loc(o && o.name) || '?').slice(0, 1))}</span>`)
  const svg = id => `<svg class="ti" aria-hidden="true"><use href="#i-${id}"/></svg>`
  const plain = s => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  const nameOf = o => loc(o.name) || o.id

  // ---- Data, read once; the recipes of the running game again when the page is opened later on.
  let db = null, data = null, live = null, asked = 0, loading = null
  async function load() {
    if (db && Date.now() - asked < 300000) return db
    if (!loading) {
      loading = (async () => {
        if (!data) {
          const names = ['recipes', 'buildings', 'items', 'upgrades'], all = await Promise.all(names.map(loadRef))
          if (all.some(x => !x)) { for (const n of names) delete refData[n]; throw new UserError(tt('unavailable')) }
          data = Object.fromEntries(names.map((n, i) => [n, all[i][n]])); data.version = all[0].gameVersion
          await loadCorpData()
        }
        const now = await api('/api/recipes').catch(() => null), next = now && now.recipes ? now : null
        if (!db || (next && next.readAt) !== (live && live.readAt)) { live = next; db = Factory.build(data, live) }
        asked = Date.now()
        return db
      })().finally(() => { loading = null })
    }
    return loading
  }
  // Where the recipes come from, said in one short line.
  function sourceHtml() {
    if (!live) return `<span class="src">${t('cxSource', data.version)}</span>`
    const n = db.changed + db.added
    return `<span class="src ok">${t(n ? 'cxSourceChanged' : 'cxSourceLive', n || (S.status?.game?.version || data.version))}</span>`
  }

  // ---- Pieces shared with the calculator.
  const corp = id => ((corpData && corpData.corporations) || []).find(c => c.id === id)
  const itemChip = (id, count, rate, cls = '') => {
    const o = db.items.get(id)
    return `<button type="button" class="it ${cls}" data-act="codex" data-arg="${esc(id)}">${icon(o)}<span><b>${esc(nameOf(o))}</b><small>${[count ? '× ' + nb(count) : '', rate ? t('perMinute', nb(rate)) : ''].filter(Boolean).join(' · ')}</small></span></button>`
  }
  const machineChip = (id, note = '') => { const m = db.machines.get(id); return `<button type="button" class="it f-${m.family}" data-act="codex" data-arg="${esc(id)}">${icon(m)}<span><b>${esc(nameOf(m))}</b><small>${note}</small></span></button>` }
  const soonTag = () => `<span class="tag amber">${t('cxSoon')}</span>`
  const mark = r => (r.soon ? soonTag() : r.added ? `<span class="tag ok">${t('cxNew')}</span>` : r.before ? `<span class="tag ok">${t('cxChanged')}</span>` : '')
  const purity = r => (r.purity ? `<span class="tag">${purityOf(r.purity === 'Normal' ? undefined : r.purity)}</span>` : '')
  const timeText = s => (s ? I18n.unit(s, 'second', { maximumFractionDigits: 2 }) : tt('cxInstant'))
  function recipeHtml(r, withMachine) {
    const rate = n => Factory.perMinute(r, n)
    return `<li class="rc${r.inputs.length ? '' : ' solo'}">
      ${withMachine ? `<div class="rc-by">${r.machines.map(m => machineChip(m, db.machines.get(m).power ? powerText(db.machines.get(m).power) : '')).join('')}</div>` : ''}
      ${r.inputs.length ? `<div class="rc-in">${r.inputs.map(i => itemChip(i.item, i.count, rate(i.count))).join('')}</div>` : ''}
      <div class="rc-mid"><i aria-hidden="true"></i><small>${esc(timeText(r.time))}</small>${purity(r)}${mark(r)}</div>
      <div class="rc-out">${itemChip(r.output.item, r.output.count, rate(r.output.count))}</div></li>`
  }
  const powerText = p => t(p.makes ? 'powerProduces' : 'powerConsumes', nb(p.value))
  const unlockHtml = list => list.map(u => { const c = corp(u.corporation); return `<span class="un">${c && c.logo ? `<img src="${esc(c.logo)}" width="26" height="26" alt="">` : ''}<span>${esc(c ? loc(c.name) : u.corporation)} <small>${t('levelN', u.level)}</small></span></span>` }).join('')

  // ---- List.
  const pool = () => [...(ui.mode === 'machines' ? db.machines : db.items).values()]
  const groupOf = o => (ui.mode === 'machines' ? o.family : o.kind)
  const matches = (o, q) => !q || plain(nameOf(o)).includes(q) || plain(o.name && o.name.en).includes(q)
  function cardHtml(o) {
    const machine = ui.mode === 'machines'
    const facts = machine
      ? [o.recipes.length ? t('cxRecipesN', o.recipes.length) : '', o.power ? powerText(o.power) : ''].filter(Boolean).join(' · ')
      : [o.madeBy.length ? esc(nameOf(db.machines.get(db.recipes.get(o.madeBy[0]).machines[0]))) : t('cxKind_found')].join('')
    const changed = (machine ? o.recipes : o.madeBy).map(id => db.recipes.get(id)).find(r => r.before || r.added)
    return `<button type="button" class="cxc f-${groupOf(o)}${ui.open === o.id ? ' on' : ''}" data-act="codex" data-arg="${esc(o.id)}"><span class="cxi">${icon(o)}</span><span class="cxt"><b>${esc(nameOf(o))}</b><small>${facts}</small></span>${machine && o.soon ? soonTag() : changed ? mark(changed) : ''}</button>`
  }
  function listHtml() {
    const q = plain(ui.q.trim()), all = pool().filter(o => matches(o, q)), order = ui.mode === 'machines' ? Factory.FAMILIES : Factory.KINDS
    const groups = order.filter(g => ui.filter === 'all' || ui.filter === g).map(g => [g, all.filter(o => groupOf(o) === g)]).filter(([, l]) => l.length)
    // Nothing in the open tab, something in the other one: said, with a way to it.
    if (!groups.length) {
      const other = [...(ui.mode === 'machines' ? db.items : db.machines).values()].filter(o => matches(o, q)).length
      return `<div class="cx-none"><p>${t('cxNone')}</p>${ui.filter !== 'all' && all.length ? `<button data-act="codex-filter" data-arg="all">${t('cxAll')} · ${all.length}</button>` : other ? `<button data-act="codex-mode" data-arg="${ui.mode === 'machines' ? 'items' : 'machines'}">${t(ui.mode === 'machines' ? 'cxItems' : 'cxMachines')} · ${other}</button>` : ''}</div>`
    }
    const rank = (a, b) => (ui.mode === 'machines' ? (b.recipes.length > 0) - (a.recipes.length > 0) : 0) || nameOf(a).localeCompare(nameOf(b), I18n.lang, { numeric: true })
    return groups.map(([g, l]) => `<section class="cx-group"><h2 class="f-${g}">${t((ui.mode === 'machines' ? 'cxFam_' : 'cxKind_') + g)}<small>${l.length}</small></h2><div class="cx-grid">${l.sort(rank).map(cardHtml).join('')}</div></section>`).join('')
  }
  function chipsHtml() {
    const all = pool(), order = ui.mode === 'machines' ? Factory.FAMILIES : Factory.KINDS, pre = ui.mode === 'machines' ? 'cxFam_' : 'cxKind_'
    return [['all', all.length, t('cxAll')], ...order.map(g => [g, all.filter(o => groupOf(o) === g).length, t(pre + g)])].filter(x => x[1])
      .map(([g, n, label]) => `<button type="button" class="chip f-${g}${ui.filter === g ? ' on' : ''}" data-act="codex-filter" data-arg="${g}" aria-pressed="${ui.filter === g}">${label}<small>${n}</small></button>`).join('')
  }

  // ---- One machine, one item.
  const section = (title, body) => (body ? `<section class="cx-sec"><h3>${title}</h3>${body}</section>` : '')
  // The same machine, better or simpler (its identifier ends with Tier2).
  const sibling = m => { const base = m.id.replace(/Tier2$/, ''), other = base === m.id ? base + 'Tier2' : base; return db.machines.get(other) }
  function machineHtml(m) {
    const recipes = m.recipes.map(id => db.recipes.get(id)).sort((a, b) => nameOf(db.items.get(a.output.item)).localeCompare(nameOf(db.items.get(b.output.item)), I18n.lang) || (a.purity || '').localeCompare(b.purity || ''))
    const twin = sibling(m)
    return `<div class="cx-top f-${m.family}"><span class="cxi big">${icon(m, true)}</span><div><small>${t('cxFam_' + m.family)}</small><h2 id="cx-name" tabindex="-1">${esc(nameOf(m))}</h2>
        <p class="cx-tags">${m.soon ? soonTag() : ''}${m.power ? `<span class="tag ${m.power.makes ? 'ok' : 'amber'}">${svg('bolt')} ${powerText(m.power)}</span>` : ''}${m.recipes.length ? `<span class="tag">${t('cxRecipesN', m.recipes.length)}</span>` : ''}${m.variants > 1 ? `<span class="tag">${t('cxVariants', m.variants)}</span>` : ''}</p></div></div>
      ${m.soon ? `<p class="notice warn cx-soon">${t('cxSoonText')}</p>` : ''}
      ${loc(m.description) ? `<p class="cx-desc">${esc(loc(m.description))}</p>` : ''}
      ${section(t('cxUnlock'), m.unlockedBy.length ? `<div class="uns">${unlockHtml(m.unlockedBy)}</div>` : '')}
      ${section(t('cxCost'), m.cost.length ? `<div class="its">${m.cost.map(c => itemChip(c.item, c.count)).join('')}</div>` : '')}
      ${section(t('cxUpgrade'), m.upgrade ? `<div class="its">${m.upgrade.cost.map(c => itemChip(c.item, c.count)).join('')}</div>${m.upgrade.tasks.length ? `<ul class="tasks">${m.upgrade.tasks.map(x => `<li>${esc(loc(x.text))}${x.count > 1 ? ` <b>${nb(x.count)}</b>` : ''}</li>`).join('')}</ul>` : ''}` : '')}
      ${section(t('cxOther'), twin ? `<div class="its">${machineChip(twin.id, twin.power ? powerText(twin.power) : '')}</div>` : '')}
      ${section(t('cxRecipes'), recipes.length ? `<ul class="rcs">${recipes.map(r => recipeHtml(r)).join('')}</ul>` : '')}`
  }
  function itemHtml(o) {
    const made = o.madeBy.map(id => db.recipes.get(id)), used = [...new Set(o.usedIn.map(id => db.recipes.get(id).output.item))]
    const can = Factory.options(db, o.id).length
    const points = o.points.slice().sort((a, b) => b.points - a.points)
    return `<div class="cx-top f-${o.kind}"><span class="cxi big">${icon(o, true)}</span><div><small>${t('cxKind_' + o.kind)}</small><h2 id="cx-name" tabindex="-1">${esc(nameOf(o))}</h2>
        ${can ? `<button type="button" class="primary cx-calc" data-act="planner-add" data-arg="${esc(o.id)}">${svg('planner')} ${t('cxCalc')}</button>` : ''}${o.usedIn.some(id => db.recipes.get(id).time > 0) ? `<button type="button" class="cx-calc" data-act="planner-from" data-arg="${esc(o.id)}">${svg('ore')} ${t('cxFrom')}</button>` : ''}</div></div>
      ${loc(o.description) ? `<p class="cx-desc">${esc(loc(o.description))}</p>` : ''}
      ${section(t('cxMadeBy'), made.length ? `<ul class="rcs">${made.map(r => recipeHtml(r, true)).join('')}</ul>` : `<p class="note">${t('cxFoundText')}</p>`)}
      ${section(t('cxUsedIn'), used.length ? `<div class="its">${used.map(id => itemChip(id)).join('')}</div>` : '')}
      ${section(t('cxBuilds'), o.builds.length ? `<div class="its">${o.builds.sort((a, b) => a.count - b.count).map(b => machineChip(b.machine, '× ' + nb(b.count))).join('')}</div>` : '')}
      ${section(t('cxImproves'), o.improves.length ? `<div class="its">${o.improves.sort((a, b) => a.count - b.count).map(b => machineChip(b.machine, '× ' + nb(b.count))).join('')}</div>` : '')}
      ${section(t('cxPoints'), points.length ? `<div class="uns">${points.map(p => { const c = corp(p.corporation); return `<span class="un">${c && c.logo ? `<img src="${esc(c.logo)}" width="26" height="26" alt="">` : ''}<span>${esc(c ? loc(c.name) : p.corporation)} <small>${t('levelN', p.level)}</small></span><b class="pts">+${nb(p.points)}</b></span>` }).join('')}</div>` : '')}`
  }
  function detailHtml() {
    const o = db.machines.get(ui.open) || db.items.get(ui.open)
    if (!o) return ''
    return `<div class="cx-bar"><button type="button" class="ghost cx-back" data-act="codex-back" aria-label="${esc(tt('cxBack'))}" title="${esc(tt('cxBack'))}">←</button><button type="button" class="ghost" data-act="codex-close" aria-label="${esc(tt('close'))}" title="${esc(tt('close'))}">×</button></div><div class="cx-in">${db.machines.has(o.id) ? machineHtml(o) : itemHtml(o)}</div>`
  }

  // ---- Drawing. The search field is never redrawn while someone types in it.
  function paintList(typed) {
    $('#cx-list').classList.toggle('enter', !typed)
    $('#cx-list').innerHTML = listHtml(); $('#cx-chips').innerHTML = chipsHtml()
    document.querySelectorAll('#view-codex .cx-mode button').forEach(b => { const on = b.dataset.arg === ui.mode; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on) })
  }
  function paintDetail(focus) {
    const box = $('#cx-detail'), html = detailHtml()
    $('.cx-body').classList.toggle('has-detail', !!html)
    document.body.classList.toggle('cx-open', !!html && S.view === 'codex')
    box.hidden = !html
    if (html) { box.innerHTML = html; box.scrollTop = 0; if (focus) $('#cx-name').focus({ preventScroll: true }) }
    document.querySelectorAll('#cx-list .cxc').forEach(c => c.classList.toggle('on', c.dataset.arg === ui.open))
  }
  async function render(again) {
    const root = $('#view-codex')
    if (!db) root.innerHTML = `<div class="cx-wait" role="status"><i></i>${t('loading')}</div>`
    try { await load() } catch (e) { root.innerHTML = `<p class="empty">${esc(errorText(e))}</p>`; return }
    const key = I18n.lang + (live ? live.readAt : '')
    if (again || ui.key !== key || !$('#cx-list')) {
      ui.key = key
      root.innerHTML = `<header class="cx-head"><div class="cx-h"><h1>${t('tabCodex')}</h1>${sourceHtml()}</div>
          <label class="cx-search">${svg('search')}<input type="search" id="cx-q" autocomplete="off" placeholder="${esc(tt('cxSearch'))}" aria-label="${esc(tt('cxSearch'))}" value="${esc(ui.q)}"></label>
          <div class="segments cx-mode"><button type="button" data-act="codex-mode" data-arg="machines">${t('cxMachines')} <small>${db.machines.size}</small></button><button type="button" data-act="codex-mode" data-arg="items">${t('cxItems')} <small>${db.items.size}</small></button></div></header>
        <div class="chips" id="cx-chips"></div><div class="cx-body"><div id="cx-list"></div><aside id="cx-detail" aria-labelledby="cx-name" hidden></aside></div>`
      paintList()
    }
    paintDetail()
  }

  // ---- What the page does. Each card opened is a step of the browser history: the back button (or gesture) of a phone goes back.
  let steps = 0
  const address = () => '#codex' + (ui.open ? '/' + ui.open : '')
  async function show(id, push = true) {
    await load()
    if (id && !db.machines.has(id) && !db.items.has(id)) id = null
    if (id && push && S.view === 'codex' && ui.open === id) return
    ui.open = id || null
    // The card and its list agree when nothing was being looked for.
    if (id && !ui.q && S.view !== 'codex') { ui.mode = db.machines.has(id) ? 'machines' : 'items'; ui.filter = 'all'; ui.key = '' }
    if (S.view !== 'codex') { goto('codex', ui.open || ''); return }
    if (push) { history.pushState(null, '', address()); steps += 1 }
    paintDetail(push)
    if (id) document.querySelector(`#cx-list .cxc[data-arg="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest', behavior: calm() ? 'auto' : 'smooth' })
  }
  function close() { ui.open = null; steps = 0; history.replaceState(null, '', address()); paintDetail(); $('#cx-q')?.focus({ preventScroll: true }) }
  function act(a, arg) {
    if (a === 'codex') show(arg).catch(console.error)
    else if (a === 'codex-close') close()
    else if (a === 'codex-back') { if (steps > 0) { steps -= 1; history.back() } else close() }
    else if (a === 'codex-filter') { ui.filter = arg; paintList() }
    else if (a === 'codex-mode') { ui.mode = arg; ui.filter = 'all'; paintList() }
  }
  document.addEventListener('input', e => { if (e.target.id === 'cx-q') { ui.q = e.target.value; paintList(true) } })
  document.addEventListener('keydown', e => {
    if (S.view !== 'codex' || !$('#modal').hidden) return
    if (e.key === '/' && !/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) { e.preventDefault(); $('#cx-q')?.focus() }
    else if (e.key === 'Escape' && ui.open) { e.preventDefault(); close() }
  })
  return {
    render, show, act, load, icon, svg, nb, nameOf, plain, itemChip, machineChip, powerText, purity, sourceHtml,
    get db() { return db }, set open(id) { ui.open = id || null }, get open() { return ui.open },
  }
})()
