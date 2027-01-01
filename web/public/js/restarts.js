'use strict'
// Restarts of the game server: the automatic ones (every few hours or at chosen times, on chosen days), and the next one, whoever asked
// for it, told on the server page and in the header. Loaded before app.js, whose helpers it uses once the page is ready.
const Restarts = (() => {
  const SOON = 3600000, VERY_SOON = 600000
  const nextAt = () => { const g = S.status && S.status.game; return g && g.state === 'online' && g.restartAt ? Date.parse(g.restartAt) : null }
  /** The day too, unless it is today. */
  function when(at) {
    const d = new Date(at), today = d.toDateString() === new Date().toDateString()
    return today ? I18n.time(d) : new Intl.DateTimeFormat(I18n.lang, { weekday: 'long', hour: '2-digit', minute: '2-digit' }).format(d)
  }
  const text = at => (at - Date.now() > SOON ? tt('rsBand', when(at)) : countdownText(at, 'rsPill'))
  /** Under the state of the server, for everybody; the administrators can skip it. */
  function bandHtml() {
    const at = nextAt()
    if (!at) return ''
    const auto = S.status.game.restartAuto
    return `<small class="restart-next ${at - Date.now() > SOON ? '' : 'soon'}"><span data-restart="${at}">${esc(text(at))}</span>${isAdmin() ? `<button type="button" class="ghost rs-skip" data-act="restart-skip">${t(auto ? 'rsSkip' : 'imRestartCancel')}</button>` : ''}</small>`
  }
  /** In the header, on every page, in the last ten minutes: it takes the place of the wave. */
  function chipHtml() {
    const at = nextAt()
    return at && at - Date.now() <= VERY_SOON ? ` · <span class="restart-chip" data-restart="${at}">${esc(text(at))}</span>` : ''
  }
  function tick() { document.querySelectorAll('[data-restart]').forEach(e => { const s = text(Number(e.dataset.restart)); if (e.textContent !== s) e.textContent = s }) }
  async function skip() {
    const auto = S.status.game.restartAuto
    await api('/api/admin/restart-later', { method: 'POST', body: { minutes: null } })
    toast(tt(auto ? 'rsSkipped' : 'cr_restartOff'))
    await loadStatus(); renderAll()
  }
  /** Choice of the window "Restart the game": now, or in a while. */
  function delayField() {
    if (gameState() !== 'online') return ''
    const unit = m => new Intl.NumberFormat(I18n.lang, { style: 'unit', unit: 'minute', unitDisplay: 'long' }).format(m)
    return `<div class="form-line"><label for="rs-delay">${t('rsWhen')}</label><select id="rs-delay"><option value="">${t('rsNow')}</option>${[1, 5, 10, 15, 30, 60].map(m => `<option value="${m}">${esc(tt('rsIn', unit(m)))}</option>`).join('')}</select></div>`
  }
  /** True when a delay was chosen: the restart is then planned, not done. */
  async function planned(box) {
    const m = Number(box.querySelector('#rs-delay')?.value)
    if (!m) return false
    await api('/api/admin/restart-later', { method: 'POST', body: { minutes: m } })
    toast(tt('imRestartDone')); await loadStatus(); renderAll()
    return true
  }

  // ---- Automatic restarts ---------------------------------------------------------------------------------------------------------
  const pad = n => String(n).padStart(2, '0')
  function timesOf(p) {
    if (p.mode !== 'every') return p.mode === 'times' ? p.times : []
    const [h, m] = p.from.split(':').map(Number)
    return Array.from({ length: 24 / p.hours }, (_, i) => `${pad((h + i * p.hours) % 24)}:${pad(m)}`).sort()
  }
  async function open() {
    const d = await api('/api/admin/restarts'), p = structuredClone(d.plan)
    // The week starts on Monday; 4 January 1970 was a Sunday.
    const days = [1, 2, 3, 4, 5, 6, 0].map(n => [n, new Intl.DateTimeFormat(I18n.lang, { weekday: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(1970, 0, 4 + n))), new Intl.DateTimeFormat(I18n.lang, { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(1970, 0, 4 + n)))])
    const hours = h => new Intl.NumberFormat(I18n.lang, { style: 'unit', unit: 'hour', unitDisplay: 'long' }).format(h)
    const option = (v, label, now) => `<option value="${v}" ${String(v) === String(now) ? 'selected' : ''}>${esc(label)}</option>`
    const body = () => `<p>${t('rsText')}</p>
      <div class="form-line"><label for="rs-mode">${t('rsMode')}</label><select id="rs-mode">${[['off', 'rsOff'], ['every', 'rsEvery'], ['times', 'rsTimes']].map(([v, k]) => option(v, tt(k), p.mode)).join('')}</select></div>
      ${p.mode === 'every' ? `<div class="form-line"><label for="rs-hours">${t('rsHours')}</label><select id="rs-hours">${d.hours.map(h => option(h, hours(h), p.hours)).join('')}</select></div>
      <div class="form-line"><label for="rs-from">${t('rsFrom')}</label><input id="rs-from" type="time" value="${p.from}" required></div>
      <p class="rs-list">${timesOf(p).map(x => `<span>${x}</span>`).join('')}</p>` : ''}
      ${p.mode === 'times' ? `<div class="rs-times" role="group" aria-label="${esc(tt('rsAt'))}"><b>${t('rsAt')}</b>${p.times.map((x, i) => `<span><input type="time" data-i="${i}" value="${x}" aria-label="${esc(tt('rsAt'))} ${i + 1}" required>${p.times.length > 1 ? `<button type="button" class="ghost" data-rs-del="${i}" aria-label="${esc(tt('rsRemove', x))}" title="${esc(tt('rsRemove', x))}">×</button>` : ''}</span>`).join('')}${p.times.length < d.maxTimes ? `<button type="button" class="ghost" data-rs-add>${t('rsAdd')}</button>` : `<small>${t('rsLimit', d.maxTimes)}</small>`}</div>` : ''}
      ${p.mode === 'off' ? '' : `<div class="rs-days" role="group" aria-label="${esc(tt('rsDays'))}"><b>${t('rsDays')}</b><span class="im-chips">${days.map(([n, short, long]) => `<button type="button" data-rs-day="${n}" class="${p.days.includes(n) ? 'on' : ''}" aria-pressed="${p.days.includes(n)}" aria-label="${esc(long)}">${esc(short)}</button>`).join('')}</span></div>
      <p class="note">${t('rsZone', esc(d.zone))}</p>${d.told ? '' : `<p class="note">${t('rsToldOff')}</p>`}`}
      ${nextAt() ? `<p class="note">${t('rsNext', esc(when(nextAt())))}</p>` : ''}`
    modal(tt('rsTitle'), '<div class="rs"></div>', [{ label: tt('cancel'), kind: 'ghost' }, { label: tt('saveSettings'), kind: 'primary', run: async () => {
      await api('/api/admin/restarts', { method: 'PUT', body: p })
      toast(tt('toastDone')); await loadStatus(); renderAll()
    } }])
    const root = $('#modal .rs')
    const paint = focus => { root.innerHTML = body(); if (focus) root.querySelector(focus)?.focus() }
    paint('#rs-mode')
    root.addEventListener('change', e => {
      const el = e.target
      if (el.id === 'rs-mode') { p.mode = el.value; paint('#rs-mode') }
      else if (el.id === 'rs-hours') { p.hours = Number(el.value); paint('#rs-hours') }
      else if (el.id === 'rs-from') { if (el.value) p.from = el.value; paint('#rs-from') }
      else if (el.dataset.i) { if (el.value) p.times[el.dataset.i] = el.value; else el.value = p.times[el.dataset.i] }
    })
    root.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return
      if (b.dataset.rsDel) { p.times.splice(Number(b.dataset.rsDel), 1); paint('[data-rs-add], .rs-times input') }
      else if ('rsAdd' in b.dataset) { const last = p.times.at(-1).split(':'); p.times.push(`${pad((Number(last[0]) + 6) % 24)}:${last[1]}`); paint(`[data-i="${p.times.length - 1}"]`) }
      else if (b.dataset.rsDay) {
        const n = Number(b.dataset.rsDay), on = p.days.includes(n)
        if (on && p.days.length === 1) return                         // one day at least
        p.days = on ? p.days.filter(x => x !== n) : [...p.days, n]; paint(`[data-rs-day="${n}"]`)
      }
    })
  }
  return { bandHtml, chipHtml, tick, skip, delayField, planned, open }
})()
