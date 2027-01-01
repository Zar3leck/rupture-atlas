'use strict'
// Buildings of a save, on the public site and for the administrator of a server: one removed from its card, or everything under an
// eraser dragged on the map, a building renamed, the save checked and repaired. The window first says what goes with a building
// (its supports, the rails that end on it, what would no longer stand), as the shared rules worked it out (js/save/world.js).
// On the site the save in hand is changed in the page; on a server the game stops, the save is changed, and the game starts again.
// Loaded before app.js, whose helpers it uses once running.
const BuildEdit = (() => {
  const working = box => { if (!box.querySelector('.restore-wait')) box.insertAdjacentHTML('beforeend', `<p class="note restore-wait" role="status">${t(edited('buildWorking', 'siteEditWorking'))}</p>`) }
  // Renaming and repairing were not looked at in the game yet: the site says so. Removing was, on 26 December 2026.
  // After a change: the map is read again (on a server, once the game is back).
  function done() {
    toast(tt(edited('buildDone', 'siteEditDone')))
    if (!SITE) { S.lastMapLoad = 0; refreshMapData() }
  }
  const WHY = ['part', 'rail', 'infection', 'support']
  const builtName = config => { const b = buildingIndex && buildingIndex.get(config.replace(/^DA_/, 'BD_')); return (b && loc(b.name)) || config.replace(/^DA_/, '').replace(/_/g, ' ') }
  async function remove(body) {
    const [p] = await Promise.all([api('/api/admin/building/plan', { method: 'POST', body }), ensureBuildings().catch(() => null)])
    if (!p.total) { toast(tt('eraseNothing')); return }
    // Several buildings of the game bear the same name (the windows, the walls): one line for each name.
    const named = new Map()
    for (const [c, n] of Object.entries(p.kinds)) { const name = builtName(c); named.set(name, (named.get(name) || 0) + n) }
    const kinds = [...named].sort((a, b) => b[1] - a[1]), rest = kinds.slice(10).reduce((n, k) => n + k[1], 0)
    const rows = kinds.slice(0, 10).map(([name, n]) => `<li><span>${esc(name)}</span><b>${I18n.nb(n)}</b></li>`).join('') + (rest ? `<li><span>…</span><b>${I18n.nb(rest)}</b></li>` : '')
    const extra = WHY.filter(k => p.why[k]).map(k => `<li><span>${t('removeWhy_' + k)}</span><b>${I18n.nb(p.why[k])}</b></li>`).join('')
    const keep = body.dependents === false
    modal(tt('buildRemove').replace('…', ''), `<div class="rm"><p>${t('removeText', I18n.nb(p.total))}</p><ul class="rm-list">${rows}</ul>
        ${extra ? `<p class="note">${t('removeWith')}</p><ul class="rm-list why">${extra}</ul>` : ''}
        ${p.cores ? `<p class="notice warn">${t('removeCore')}</p>` : ''}
        <fieldset class="discovery"><label class="pick"><input type="checkbox" id="rm-dependents" ${keep ? '' : 'checked'}><span><b>${t('removeDependents')}</b><small>${t('removeDependentsNote')}</small></span></label></fieldset>
        ${p.floating ? `<p class="notice warn">${t('removeFloating', I18n.nb(p.floating))}</p>` : ''}</div>`, [{ label: tt('cancel'), kind: 'ghost' }, {
      label: tt('buildRemoveGo'), kind: 'primary caution',
      run: async box => {
        working(box)
        await api('/api/admin/building', { method: 'POST', body: { entities: p.entities, dependents: !keep } })
        $('#card').hidden = true; stopEraser()
        done()
      },
    }], { note: editFoot() })
    // The other answer to "what about what stood on it": the plan is worked out again and the window drawn again.
    $('#rm-dependents').addEventListener('change', e => remove({ entities: p.entities, dependents: e.target.checked }).catch(err => toast(errorText(err))))
  }
  // The eraser: circles dragged on the map; everything built inside them is proposed for removal.
  const RUBBERS = [500, 1000, 2500, 5000, 10000, 25000, 50000]
  let rubber = null
  const under = () => { const hit = m => m.entity && rubber.circles.some(([x, y, r]) => (m.x - x) ** 2 + (m.y - y) ** 2 <= r * r); return S.map ? S.map.points.filter(hit).length + S.map.markers.filter(hit).length : 0 }
  const rubberHtml = () => `<div class="brushbar" role="toolbar" aria-label="${esc(tt('eraserTitle'))}"><b>${t('eraserTitle')}</b>
      <label class="brush-size"><span>${t('brushSize')}</span><input type="range" id="eraser-size" min="0" max="${RUBBERS.length - 1}" step="1" value="${RUBBERS.indexOf(rubber.radius)}"><output>${esc(I18n.meters(rubber.radius))}</output></label>
      <span class="brush-n">${t('eraserCount', I18n.nb(under()))}</span>
      <button type="button" class="ghost" data-act="build-eraser-cancel">${t('cancel')}</button><button type="button" class="primary caution" data-act="build-eraser-apply" ${rubber.circles.length ? '' : 'disabled'}>${t('buildRemove')}</button></div>
    <p class="brush-hint">${t('eraserHint')}</p>`
  function rubberBar() {
    let box = $('#brushbar')
    if (!rubber) { if (box && !(SITE && SiteEdit.painting)) box.remove(); return }
    if (!box) { box = document.createElement('div'); box.id = 'brushbar'; box.className = 'brush'; $('#view-map .stage').append(box) }
    box.innerHTML = rubberHtml()
  }
  function rub(x, y) {
    if (x === null) { rubber.from = null; return }
    const from = rubber.from, step = rubber.radius / 2, far = from ? Math.hypot(from[0] - x, from[1] - y) : Infinity
    if (far < rubber.radius / 3 || rubber.circles.length >= 1900) return
    if (from) for (let k = 1, n = Math.min(200, Math.floor(far / step)); k < n; k++) rubber.circles.push([Math.round(from[0] + (x - from[0]) * k / n), Math.round(from[1] + (y - from[1]) * k / n), rubber.radius])
    rubber.circles.push([Math.round(x), Math.round(y), rubber.radius])
    rubber.from = [x, y]
    if (!rubber.frame) rubber.frame = requestAnimationFrame(() => { if (!rubber) return; rubber.frame = 0; updateMap(); rubberBar() })
  }
  async function startEraser() {
    if (SITE) { if (!Site.needSave()) return; SiteEdit.stopBrush() }
    if (inside()) await setPlace('island')
    S.prefs.relief = false; await GameMap.setRelief(false)
    rubber = { circles: [], radius: RUBBERS[1], from: null, frame: 0 }
    S.eraser = rubber
    // What is to be removed must be in sight: the whole map, with what the players built.
    S.prefs.fog = 'whole'
    for (const id of ['building', 'platform', 'logistics', 'factory', 'extractor', 'power', 'storage', 'teleporter', 'core', 'rails', 'ziplines']) S.prefs.layers[id] = true
    goto('map')
    $('#card').hidden = true
    GameMap.setBrush({ radius: rubber.radius, paint: rub })
    renderPanel(); updateMap(); rubberBar()
  }
  function stopEraser() {
    if (!rubber) return
    cancelAnimationFrame(rubber.frame)
    rubber = null; S.eraser = null
    GameMap.setBrush(null)
    rubberBar(); updateMap()
  }
  function eraser(a) {
    if (a === 'build-eraser') { startEraser().catch(e => toast(errorText(e))); return }
    if (!rubber) return
    if (a === 'build-eraser-cancel') stopEraser()
    else if (a === 'build-eraser-apply') remove({ circles: rubber.circles }).catch(e => toast(errorText(e)))
  }
  document.addEventListener('input', e => {
    if (e.target.id !== 'eraser-size' || !rubber) return
    rubber.radius = RUBBERS[Number(e.target.value)] || RUBBERS[1]
    e.target.nextElementSibling.textContent = I18n.meters(rubber.radius)
    GameMap.setBrush({ radius: rubber.radius, paint: rub })
  })
  // The name of a building, as the players give one from the map of the game.
  function rename(id) {
    const m = S.cardItem && S.cardItem.entity === id ? S.cardItem : null, now = (m && (m.label || (m.core && m.core.name))) || ''
    modal(tt('buildRename').replace('…', ''), `<div class="form-line"><label for="rn-name">${t('renameLabel')}</label><input id="rn-name" type="text" maxlength="64" autocomplete="off" value="${esc(now)}"></div><p class="note">${t('renameNote')}</p>`, [{ label: tt('cancel'), kind: 'ghost' }, {
      label: tt('discoveryApply'), kind: 'primary',
      run: async box => {
        working(box)
        await api('/api/admin/building/name', { method: 'POST', body: { entity: id, name: box.querySelector('#rn-name').value.trim() } })
        $('#card').hidden = true
        done()
      },
    }], { note: editFoot() })
  }
  // The save checked: what points at a building that is no longer there, and the repair that takes it away.
  const PLACES = { support: 'support', sockets: 'support', foundations: 'support', power: 'power', networks: 'power', lines: 'power', requests: 'logistics', cores: 'cores', attack: 'cores' }
  async function repair() {
    const r = await api('/api/admin/repair'), groups = {}
    for (const [place, n] of Object.entries(r.missing)) { const g = PLACES[place] || 'other'; groups[g] = (groups[g] || 0) + n }
    const total = Object.values(groups).reduce((n, x) => n + x, 0)
    const rows = Object.entries(groups).map(([g, n]) => `<li><span>${t('repairPlace_' + g)}</span><b>${I18n.nb(n)}</b></li>`).join('')
    modal(tt('repairEdit').replace('…', ''), `<div class="rm"><p>${t('repairChecked', I18n.nb(r.entities))}</p>
        ${total ? `<p class="notice warn">${t('repairFound', I18n.nb(total))}</p><ul class="rm-list">${rows}</ul><p class="note">${t('repairWhat')}</p>` : `<p class="notice good">${t('repairSound')}</p>`}
        ${r.floating ? `<p class="note">${t('repairFloating', I18n.nb(r.floating))}</p>` : ''}${r.unknown.length ? `<p class="note">${t('repairUnknown', I18n.nb(r.unknown.length))}</p>` : ''}</div>`,
    total ? [{ label: tt('cancel'), kind: 'ghost' }, { label: tt('repairGo'), kind: 'primary', run: async box => { working(box); await api('/api/admin/repair', { method: 'POST' }); done() } }] : [{ label: tt('close'), kind: 'ghost' }],
    total ? { note: editFoot() } : {})
  }
  return { remove, eraser, rename, repair, stop: stopEraser, get erasing() { return !!rubber } }
})()
