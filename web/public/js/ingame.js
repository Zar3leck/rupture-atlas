'use strict'
// What the server module does in the game: its state and settings (administration, tab "In game"), and the chat of the
// game on the server page. Loaded before app.js, whose helpers it uses once the page is ready.
const InGame = (() => {
  let people = null, help = null, helpOpen = false                    // players that can be picked, commands of the chat card
  let data = null, loading = false, failed = false, busy = false      // settings tab
  let chat = null, chatAt = 0, reading = false, sending = false       // chat card
  let mine = null, mineAt = 0, answers = []                           // commands of this person, answers to those typed on the page
  const COLOR = { white: '#e8eef0', violet: '#c79bf2', orange: '#f2a13c', green: '#6fdc8c', cyan: '#4fd6e8' }

  // ---- Settings ------------------------------------------------------------------------------------------------------------------
  async function load() {
    if (loading) return
    loading = true
    try { data = await api('/api/admin/module'); failed = false; if (!people) people = (await api('/api/admin/admin-candidates').catch(() => null))?.players || null } catch { failed = true }
    loading = false; render()
  }
  async function save(patch) {
    if (busy || !data) return
    busy = true; render()
    try {
      const r = await api('/api/admin/module', { method: 'PUT', body: patch })
      data = { ...data, settings: r.settings, status: r.status }
      mineAt = 0
      if ('enabled' in patch) { S.restartNeeded = true; renderRestartBanner() }
      toast(r.applied && !('enabled' in patch) ? tt('imApplied') : tt('imSaved'))
    } catch (e) { toast(errorText(e)) }
    busy = false; render()
  }
  // State of the module: [colour, title, text].
  function told(st, on) {
    if (!st) return ['warn', 'imStUnknown', null]
    if (st.state === 'blocked') return ['bad', 'imStBlocked', 'imStBlockedText']
    if (st.state === 'build') return ['warn', 'imStBuild', 'imStBuildText']
    if (st.state === 'foreign') return ['warn', 'imStForeign', 'imStForeignText']
    if (st.state === 'error') return ['bad', 'imStError', 'imStErrorText']
    if (!on) return ['', 'imStOff', st.state === 'on' ? 'imStNextOff' : null]
    if (st.state !== 'on') return ['warn', 'imStWaiting', 'imStNextOn']
    if (!st.running) return ['', 'imStStopped', null]
    return st.alive !== null && st.alive < 90 ? ['ok', 'imStOn', null] : ['warn', 'imStStarting', null]
  }
  const pick = (key, value, options, off) => `<select id="im-${key.replace('.', '-')}" data-im="${key}" ${off ? 'disabled' : ''}>${options.map(([v, text]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(text)}</option>`).join('')}</select>`
  const line = (key, label, field) => `<div class="setting"><label for="im-${key.replace('.', '-')}">${t(label)}</label>${field}</div>`
  const yes = () => yesNoOptions()
  const minutes = m => new Intl.NumberFormat(I18n.lang, { style: 'unit', unit: 'minute', unitDisplay: 'short' }).format(m)
  function commandRows(s, off) {
    const who = () => [['all', tt('imWhoAll')], ['chosen', tt('imWhoChosen')], ['admins', tt('imWhoAdmins')], ['off', tt('imWhoOff')]]
    return data.choices.commands.map(c => {
      const r = s.rights[c.id], no = off || !s.commands
      const picked = r.who !== 'chosen' ? '' : people?.length ? `<div class="im-pick" role="group" aria-label="${esc(tt('imPick'))}"><small>${t('imPick')}</small><span class="im-chips">${people.map(p => `<button type="button" data-im-who="${c.id}:${esc(p.steamId)}" class="${r.players.includes(p.steamId) ? 'on' : ''}" aria-pressed="${r.players.includes(p.steamId)}" ${no ? 'disabled' : ''}>${esc(p.name || '#' + p.number)}</button>`).join('')}</span></div>` : `<div class="im-pick"><small>${t('imNoPlayers')}</small></div>`
      return `<div class="im-cmd"><div><code>${esc(c.usage)}</code><span>${t('cmd_' + c.id)}</span><small>${t('imExample', c.example)}</small></div>${pick('right.' + c.id, r.who, who(), no).replace('<select ', `<select aria-label="${esc(c.usage)}" `)}${picked}</div>`
    }).join('')
  }
  function announcement(kind, title, s, off, more = '') {
    const k = s[kind]
    return `<fieldset class="block admin"><legend>${t(title)}</legend>
      ${line(kind + '.on', 'imAnnOn', pick(kind + '.on', k.on, yes(), off))}
      ${line(kind + '.color', 'imColor', `<span class="field"><i class="im-dot" data-c="${esc(k.color)}"></i>${pick(kind + '.color', k.color, data.choices.colors.map(c => [c, tt('imC_' + c)]), off || !k.on)}</span>`)}
      <div class="setting im-min"><span>${t('imBefore')}</span><span class="im-chips" role="group" aria-label="${esc(tt('imBefore'))}">${data.choices.minutes.map(m => `<button type="button" data-im-min="${kind}:${m}" class="${k.minutes.includes(m) ? 'on' : ''}" aria-pressed="${k.minutes.includes(m)}" ${off || !k.on ? 'disabled' : ''}>${esc(minutes(m))}</button>`).join('')}</span></div>${more}</fieldset>`
  }
  function render() {
    const el = $('#adm-ingame')
    if (!el || S.adminTab !== 'ingame') return
    if (!data) {
      setHtml(el, `<article class="block admin"><p class="note">${t(failed ? 'imStUnknown' : 'loading')}</p>${failed ? `<button class="ghost" data-im-act="retry">${t('cfgRetry')}</button>` : ''}</article>`)
      if (!failed) load()
      return
    }
    const s = data.settings, st = data.status, [cls, title, text] = told(st, s.enabled), lock = !!(st && st.locked), off = busy || lock || !s.enabled
    const names = new Intl.DisplayNames([I18n.lang], { type: 'language' })
    setHtml(el, `<article class="block admin im-state"><h2>${t('imTitle')}</h2><p class="note">${t('imIntro')}</p>
        <div class="im-now"><span class="tag ${cls}">${t(title)}</span><button class="${s.enabled && !lock ? 'ghost' : 'primary'}" data-im-act="power" ${busy || lock ? 'disabled' : ''}>${t(s.enabled && !lock ? 'imTurnOff' : 'imTurnOn')}</button></div>
        ${text ? `<p class="notice ${cls === 'bad' ? 'bad' : 'warn'}">${t(text, st?.build || '')}</p>` : ''}</article>
      <div class="set-cols"><fieldset class="block admin"><legend>${t('imMessages')}</legend>
        ${line('signature', 'imSignature', `<input id="im-signature" type="text" data-im="signature" maxlength="32" value="${esc(s.signature)}" spellcheck="false" autocomplete="off" ${off ? 'disabled' : ''}>`)}
        ${line('language', 'imLanguage', pick('language', s.language, data.choices.languages.map(l => [l, names.of(l)]), off))}
        ${line('chat', 'imChatWho', pick('chat', s.chat, [['all', tt('imChatAll')], ['admins', tt('imChatAdmins')], ['off', tt('imChatOff')]], off))}</fieldset>
        ${announcement('wave', 'blockWave', s, off)}${announcement('restart', 'imRestart', s, off, `<div class="buttons im-later"><button class="ghost" data-act="restarts" aria-haspopup="dialog">${t('rsChange')}</button></div>`)}
        <fieldset class="block admin"><legend>${t('imArrival')}</legend><p class="note">${t('imArrivalNote')}</p>${line('arrival', 'imArrivalOn', pick('arrival', s.arrival, yes(), off))}</fieldset></div>
      <article class="block admin im-cmds"><h2>${t('imCommands')}</h2><p class="note">${t('imCommandsNote')}</p>${line('commands', 'imCommandsOn', pick('commands', s.commands, yes(), off))}${commandRows(s, off)}</article>`)
    for (const i of el.querySelectorAll('.im-dot')) i.style.background = COLOR[i.dataset.c] || ''
  }
  function change(el) {
    const key = el.dataset.im, raw = el.value, v = raw === 'true' ? true : raw === 'false' ? false : raw.trim()
    const [a, b] = key.split('.')
    if (a === 'signature' && v === data.settings.signature) return
    if (a === 'right') return save({ rights: { [b]: { who: v } } })
    save(b ? { [a]: { [b]: v } } : { [a]: v })
  }
  function click(el) {
    const act = el.dataset.imAct
    if (act === 'retry') { failed = false; return load() }
    if (el.dataset.imWho) {
      const [id, who] = el.dataset.imWho.split(':'), had = data.settings.rights[id].players
      return save({ rights: { [id]: { players: had.includes(who) ? had.filter(x => x !== who) : [...had, who] } } })
    }
    if (act === 'power') return save({ enabled: !data.settings.enabled })
    if (el.dataset.imMin) {
      const [kind, m] = el.dataset.imMin.split(':'), had = data.settings[kind].minutes, n = Number(m)
      const next = had.includes(n) ? had.filter(x => x !== n) : [...had, n]
      if (!next.length) { toast(tt('imOneMinute')); return }
      save({ [kind]: { minutes: next } })
    }
  }

  // ---- Chat ------------------------------------------------------------------------------------------------------------------------
  async function readChat() {
    if (reading) return
    reading = true
    try { chat = await api('/api/chat'); chatAt = Date.now() } catch { chat = null }
    reading = false; paintChat()
  }
  function paintChat() {
    const el = $('#srv-chat')
    if (!el) return
    const on = !SITE && S.user && gameOnline() && chat && chat.available
    el.hidden = !on
    if (!on) { el.innerHTML = ''; return }
    if (!el.firstChild || el.dataset.lang !== I18n.lang || el.dataset.write !== String(chat.write) || el.dataset.cmds !== String(chat.commands)) {
      el.dataset.lang = I18n.lang; el.dataset.write = chat.write; el.dataset.cmds = chat.commands; help = null
      el.innerHTML = `<h2>${t('imChat')}</h2><div class="im-ask"></div><div class="im-log" role="log" tabindex="0" aria-label="${esc(tt('imChat'))}"></div>${chat.write || chat.commands ? `<form class="im-send"><input type="text" maxlength="200" autocomplete="off" placeholder="${esc(tt('imChatPlaceholder'))}" aria-label="${esc(tt('imChatPlaceholder'))}"><button class="primary">${t('imChatSend')}</button></form>` : ''}${chat.write ? `<p class="note">${t('imChatNote')}</p>` : ''}${chat.commands ? `<details class="im-help" ${helpOpen ? 'open' : ''}><summary>${t('imCmdShow')}</summary><div></div></details>` : ''}`
      el.querySelector('details')?.addEventListener('toggle', e => { helpOpen = e.target.open; if (helpOpen) paintHelp() })
      if (helpOpen) paintHelp()
      el.querySelector('form')?.addEventListener('submit', e => { e.preventDefault(); send() })
    }
    setHtml(el.querySelector('.im-ask'), chat.confirm ? `<div class="notice warn" role="alert"><p><b>${t('imConfirmTitle')}</b></p><p>${t('imConfirmText')}</p><div class="buttons"><button class="primary" data-im-me="yes">${t('imConfirmYes')}</button><button class="ghost" data-im-me="no">${t('imConfirmNo')}</button></div></div>` : '')
    const log = el.querySelector('.im-log'), end = log.scrollHeight - log.scrollTop - log.clientHeight < 40
    const line = m => m.own ? `<p class="im-own ${m.ok ? '' : 'bad'}" title="${esc(tt('imOnlyYou'))}"><time>${esc(I18n.time(new Date(m.at)))}</time><span>${esc(m.text)}</span></p>` : `<p><time>${esc(I18n.time(new Date(m.at)))}</time><b>${esc(m.name)}</b><span>${esc(m.text)}</span></p>`
    const html = [...chat.messages, ...answers].sort((a, b) => new Date(a.at) - new Date(b.at)).map(line).join('') || `<p class="note">${t('imChatEmpty')}</p>`
    if (log._html !== html) { log._html = html; log.innerHTML = html; if (end) log.scrollTop = log.scrollHeight }
  }
  async function paintHelp() {
    const box = $('#srv-chat .im-help > div')
    if (!box) return
    if (!help) { try { help = (await api('/api/commands')).commands } catch { help = null; return } }
    const tile = c => `<button type="button" class="im-tile" data-im-cmd="${c.id}" ${needsForm(c.id) ? 'aria-haspopup="dialog"' : ''}><code>/${c.id === 'wavecontrol' ? 'wave' : c.id}</code>${c.confirm ? `<em class="im-reserved">${t('imReserved')}</em>` : ''}<span>${t('cmd_' + c.id)}</span></button>`
    const groups = GROUPS.map(([title, ids]) => [title, help.filter(c => ids.includes(c.id))]).filter(([, list]) => list.length)
    setHtml(box, `<p class="note">${t('imCmdHow')}</p>${help.some(c => c.confirm) ? `<p class="note">${t('imReservedHow')}</p>` : ''}` + (groups.map(([title, list]) => `<h3 class="sub-t">${t(title)}</h3><div class="im-tiles">${list.map(tile).join('')}</div>`).join('') || `<p class="note">${t('imCmdNone')}</p>`))
  }
  async function confirmMe(yes) {
    try { await api('/api/commands/confirm', { method: 'POST', body: { yes } }); toast(tt('toastDone')) } catch (e) { toast(errorText(e)) }
    help = null; if (helpOpen) paintHelp()
    readChat()
  }
  /** Seconds before the next warning, -1 during a wave, null when the page does not know. */
  function waveLeft() {
    const m = curWave(), p = m && m.step.id === 'calm' ? wavePhaseTimer(m) : null
    return !m ? null : m.step.id !== 'calm' ? -1 : p && p.sec != null ? Math.round(p.sec) : null
  }
  /** Runs a command as in the game. Its answer goes to the chat card, or to a short message of the page (told). Null when it failed. */
  async function run(text, told = true) {
    try {
      const { lines } = await api('/api/commands/run', { method: 'POST', body: { text, lang: I18n.lang, wave: waveLeft() } }), at = Date.now()
      for (const l of lines) { if (told) toast(l.text); else answers.push({ own: true, ok: l.ok, at, text: l.text }) }
      answers = answers.slice(-40)
      return lines
    } catch (e) { toast(errorText(e)); return null }
  }
  // ---- A command picked in the list of the page: run at once, or after its choices (who, what, how many) ------------------------------
  const GROUPS = [['imGroupMe', ['wave', 'where', 'home', 'sethome', 'back']], ['imGroupPlayers', ['heal', 'shield', 'feed', 'cure', 'give', 'take', 'tp', 'bring', 'protect']], ['imGroupWorld', ['wavecontrol', 'enemies', 'kill', 'say', 'save', 'restart']]]
  const WAVES = [['fire', 'waveStartHeat'], ['cold', 'waveStartCold'], ['pause', 'wavePause'], ['resume', 'waveResume'], ['next', 'waveNextStage'], ['calm', 'waveToCalm']]
  const DIRECT = ['wave', 'where', 'home', 'sethome', 'back', 'save'], MANY = ['heal', 'shield', 'feed', 'cure', 'give', 'take'], OTHERS = ['tp', 'bring']
  const needsForm = id => !DIRECT.includes(id)
  const field = (id, label, html) => `<div class="form-line"><label for="${id}">${t(label)}</label>${html}</div>`
  const select = (id, label, list) => field(id, label, `<select id="${id}">${list.map(([v, x]) => `<option value="${esc(v)}">${esc(x)}</option>`).join('')}</select>`)
  async function shown(text) {
    answers.push({ own: true, ok: true, at: Date.now(), text })
    const lines = await run(text, false)
    paintChat()
    const log = $('#srv-chat .im-log'); if (log) log.scrollTop = log.scrollHeight
    if (lines) for (const l of lines) toast(l.text)
    readPeople().catch(() => {})
  }
  async function askCommand(id) {
    if (!needsForm(id)) return shown('/' + id)
    let form = null
    try { form = await api('/api/commands?form=1') } catch (e) { toast(errorText(e)); return }
    const list = form.players || []
    const mineName = S.user?.name, others = list.filter(p => p.name !== mineName).map(p => ['#' + p.number, p.name]), self = list.some(p => p.name === mineName) ? [['me', tt('imMe')]] : []
    const who = OTHERS.includes(id) ? others : [...self, ...others, ...(MANY.includes(id) && list.length > 1 ? [['all', tt('imAll')]] : []), ...(id === 'protect' ? [['off', tt('imProtectOff')]] : [])]
    const person = MANY.includes(id) || OTHERS.includes(id) || id === 'protect'
    if (person && !who.length) { toast(tt(OTHERS.includes(id) && list.length ? 'imNobodyElse' : 'nobody')); return }
    let body = `<p>${t('cmd_' + id)}</p>`, names = null
    if (person) body += select('ic-who', 'imWho', who)
    if (id === 'give' || id === 'take') {
      await ensureItems()
      names = new Map((form.items || []).map(x => [itemName(x), x]))
      body += field('ic-item', 'inventoryItem', `<input id="ic-item" type="text" list="ic-items" autocomplete="off" placeholder="${esc(tt('imItemHint'))}"><datalist id="ic-items">${[...names.keys()].sort((a, b) => a.localeCompare(b, I18n.lang)).map(n => `<option value="${esc(n)}"></option>`).join('')}</datalist>`)
        + field('ic-n', 'imAmount', '<input id="ic-n" type="number" min="1" max="10000" step="1" value="1" inputmode="numeric">')
    }
    if (id === 'wavecontrol') body += select('ic-what', 'imAction', WAVES.map(([v, k]) => [v, tt(k)]))
    if (id === 'enemies') body += select('ic-what', 'imAction', [['off', tt('imEnemiesOff')], ['on', tt('imEnemiesOn')]])
    if (id === 'restart') body += select('ic-what', 'imAction', [...[1, 5, 10, 15, 30, 60].map(m => [String(m), tt('imRestartIn', minutes(m))]), ['cancel', tt('imRestartCancel')]])
    if (id === 'say') body += field('ic-text', 'imText', '<input id="ic-text" type="text" maxlength="180" autocomplete="off">')
    const value = (box, x) => box.querySelector(x)?.value.trim() || ''
    modal('/' + (id === 'wavecontrol' ? 'wave' : id), body, [{ label: tt('cancel'), kind: 'ghost' }, {
      label: tt('imRun'), kind: id === 'kill' ? 'danger' : 'primary',
      run: async box => {
        const parts = ['/' + (id === 'wavecontrol' ? 'wave' : id)]
        if (person) parts.push(value(box, '#ic-who'))
        if (names) {
          const typed = value(box, '#ic-item'), same = [...names.keys()].find(n => n.toLocaleLowerCase(I18n.lang) === typed.toLocaleLowerCase(I18n.lang)), n = Number(value(box, '#ic-n'))
          if (!same) throw new UserError(tt('imItemPick'))
          if (!Number.isInteger(n) || n < 1 || n > 10000) throw new UserError(tt('inventoryBadAmount', same, I18n.nb(10000)))
          parts.push(names.get(same), n)
        }
        if (box.querySelector('#ic-what')) parts.push(value(box, '#ic-what'))
        if (id === 'say') { if (!value(box, '#ic-text')) throw new UserError(tt('imTextPick')); parts.push(value(box, '#ic-text')) }
        await shown(parts.join(' '))
      },
    }])
  }
  // ---- The usual commands where they belong: in the gauges of a player, and among the links of the card ---------------------------------
  async function readMine() {
    mineAt = Date.now()
    try { const r = await api('/api/commands'); mine = r.on ? new Set(r.commands.map(c => c.id)) : new Set() } catch { mine = null }
    if (S.user) guarded(renderServer)
    if (S.user) guarded(paintPerson)
  }
  const can = (who, id) => {
    if (SITE || !who || !gameOnline()) return false
    if (!mine) { if (Date.now() - mineAt > 15000) { mineAt = Date.now(); setTimeout(readMine, 0) } return false }
    return mine.has(id)
  }
  // The command of each gauge, and the word that keeps it to that gauge alone.
  const GAUGE = { health: ['heal', ' health'], shield: ['shield', ''], calories: ['feed', ' calories'], hydration: ['feed', ' hydration'], toxicity: ['cure', ''] }
  /** The button of one gauge: to its maximum while it is not there, the toxicity taken away. who: 'me' or the number of a player. */
  function gaugeButton(who, k, cur, max) {
    const [id, alone] = GAUGE[k] || [], about = id && (k === 'toxicity' ? tt('cmd_cure') : `${tt('vit_' + k)} · ${tt('imMax')}`)
    if (!who) return ''
    // The place of the button stays when there is nothing to do: every bar keeps the same length.
    if (!id || !(k === 'toxicity' ? cur > 0 : max > 0 && cur < max - 0.5) || !can(who, id)) return '<i class="im-max-none"></i>'
    return `<button type="button" class="im-max" data-im-run="/${id} ${who === 'me' ? 'me' : '#' + who}${alone}" title="${esc(about)}" aria-label="${esc(about)}">${t(k === 'toxicity' ? 'imClear' : 'imMax')}</button>`
  }
  /** Going somewhere, among the links of a card. inner: the row of links is already there. */
  function movesHtml(who, inner = false) {
    const list = (who === 'me' ? [['home', 'qkHome'], ['sethome', 'qkSethome']] : [['tp', 'qkTp'], ['bring', 'qkBring']]).filter(([id]) => can(who, id))
    const html = list.map(([id, k]) => `<button type="button" class="link" data-im-run="/${id}${who === 'me' ? '' : ' #' + who}" title="${esc(tt('cmd_' + id))}">${t(k)}</button>`).join('')
    return html && !inner ? `<div class="me-links im-moves">${html}</div>` : html
  }
  async function quick(b) {
    b.disabled = true
    await run(b.dataset.imRun)
    b.disabled = false
    readPeople().catch(() => {})
  }
  async function send() {
    const input = $('#srv-chat form input'), text = input.value.trim()
    if (!text || sending) return
    sending = true; input.disabled = true
    if (text.startsWith('/')) {
      answers.push({ own: true, ok: true, at: Date.now(), text })
      const lines = await run(text, false)
      if (lines) input.value = ''
      sending = false; input.disabled = false; input.focus(); paintChat()
      const log = $('#srv-chat .im-log'); if (log) log.scrollTop = log.scrollHeight
      return
    }
    if (!chat.write) { sending = false; input.disabled = false; toast(tt('imCmdOnly')); return }
    try { await api('/api/chat', { method: 'POST', body: { text } }); input.value = ''; setTimeout(readChat, 1800) } catch (e) { toast(errorText(e)) }
    sending = false; input.disabled = false; input.focus()
  }
  setInterval(() => {
    if (SITE || document.hidden || typeof S === 'undefined' || !S.user) return
    if (S.view === 'server' && gameOnline() && Date.now() - chatAt > 4500) readChat()
    if (gameOnline() && Date.now() - mineAt > 60000) readMine()
    if (S.view === 'admin' && S.adminTab === 'ingame' && data && !busy && !$('#adm-ingame')?.contains(document.activeElement)) load()
  }, 5000)
  document.addEventListener('change', e => { if (e.target.dataset && e.target.dataset.im && data) change(e.target) })
  document.addEventListener('click', e => { const me = e.target.closest && e.target.closest('[data-im-me]'); if (me) { me.disabled = true; confirmMe(me.dataset.imMe === 'yes'); return }
    const go = e.target.closest && e.target.closest('[data-im-run]'); if (go) { e.stopImmediatePropagation(); quick(go); return } // never opens the card of the player around it
    const cmd = e.target.closest && e.target.closest('[data-im-cmd]'); if (cmd) { if (cmd.disabled) return; cmd.disabled = true; askCommand(cmd.dataset.imCmd).finally(() => { cmd.disabled = false }); return }
    const b = e.target.closest && e.target.closest('[data-im-act],[data-im-min],[data-im-who]'); if (b && !b.disabled && (data || b.dataset.imAct === 'retry')) click(b) })
  return { render, paintChat, gaugeButton, movesHtml }
})()
