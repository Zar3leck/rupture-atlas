'use strict'
// Web interface of Rupture Atlas, the StarRupture dedicated server. Everything comes from the HTTP API
// (/api/session, /api/status, /api/me, /api/map, /api/map/player/:n, /api/admin/*)
// and from the /events stream, in the exact shapes web/server/api.cjs produces. Nothing is shown without a session: the sign-in page is the
// only thing a visitor sees. Texts come from the language files only.
const { t, tt, G, esc } = I18n
const $ = s => document.querySelector(s)
// Public site (a separate service, not in this repository): the same page with no server behind it. A module of its own answers its requests from a save the visitor opens in
// their browser, js/site.js draws what is its own (home page, save in hand, changes to download).
const SITE = document.querySelector('meta[name="atlas-edition"]')?.content === 'site'

// Fog grid of the save: 6 x 6 tiles of 128 x 128 cells, 768 x 768 cells over 1,000,000 x 1,000,000 cm.
const X0 = -480000, Y0 = -380000, UNIT = 100000, CELL = UNIT / 128

const SITE_GAME = 'https://starrupture-game.com/', SITE_STUDIO = 'https://www.creepyjar.com/'
const GAME_STATES = ['stopped', 'preparing', 'waiting', 'loading', 'online', 'stopping', 'crashed', 'error', 'settings']
// One colour per state, everywhere (header pill, state block, banners). Red is reserved for errors.
// ok green, wait amber (EOS wait), prep blue (preparing, loading), pause violet, off grey (stopped, stopping), bad red (crash, settings error),
// cfg cyan (settings mode; cfg-wait while the game moves into or out of it).
const STATE_TONE = { online: 'ok', preparing: 'prep', waiting: 'wait', loading: 'prep', stopping: 'off', stopped: 'off', crashed: 'bad', error: 'bad', settings: 'cfg' }

// ---- HTTP -----------------------------------------------------------------------
class ApiError extends Error {
  constructor(code, status, data) { super(code); this.code = code; this.status = status; this.data = data }
}
async function api(path, { method = 'GET', body } = {}) {
  if (SITE) { try { return await AtlasLocal.api(path, { method, body }) } catch (e) { throw e && typeof e.code === 'string' ? new ApiError(e.code, e.status || 400, e.data) : e } }
  const init = { method, credentials: 'same-origin', headers: { Accept: 'application/json' } }
  if (method !== 'GET') {
    init.headers['X-Requested-With'] = 'sr-web'
    if (body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body) }
  }
  let res
  try { res = await fetch(path, init) } catch { throw new ApiError('network', 0) }
  let data = null
  try { data = await res.json() } catch { /* empty or non-JSON body */ }
  if (res.status === 401 && path !== '/api/session') { sessionLost(); throw new ApiError('unauthorized', 401, data) }
  if (!res.ok) throw new ApiError((data && data.error) || 'unknown', res.status, data)
  return data
}
class UserError extends Error { constructor(text) { super(text); this.userText = text } }
// Stable error codes of the API (snake_case) and the text that explains them.
const ERROR_TEXT = {
  csrf: 'forbidden', bad_origin: 'forbidden', forbidden: 'forbidden',
  bad_request: 'invalid', invalid_json: 'invalid', unsupported_media_type: 'invalid', payload_too_large: 'invalid', invalid_settings: 'invalid',
  module_locked: 'moduleLocked', module_off: 'moduleOff', bad_message: 'badMessage', too_fast: 'tooFast', nothing_to_confirm: 'nothingToConfirm',
  not_found: 'notFound', world_exists: 'worldExists', supervisor_unavailable: 'unavailable', game_refused: 'gameState', inventory_changed: 'inventoryChanged', storage_changed: 'storageChanged',
  world_players_changed: 'worldPlayersChanged',
  save_unavailable: 'saveUnavailable', world_save_changed: 'worldSaveChanged', not_in_save: 'saveUnavailable', invalid_profile: 'invalidSteamId', already_admin: 'alreadyAdmin',
  game_offline: 'gameState', bad_radius: 'invalid', player_offline: 'playerOffline', game_error: 'gameNoAnswer', effect_missing: 'effectMissing', player_down: 'playerDown', effect_refused: 'effectRefused', max_too_low: 'maxTooLow', no_wave: 'noWave', already_paused: 'waveAlreadyPaused', not_paused: 'waveNotPaused', wave_running: 'waveRunning', paused: 'wavePaused', stage_ending: 'waveStageEnding', stage_stuck: 'waveStageStuck', world_paused: 'worldPaused',
  teleport_unavailable: 'teleportUnavailable', teleport_hole: 'teleportHole', teleport_reactor: 'teleportReactor', teleport_outside: 'teleportOutside', teleport_limit: 'teleportLimit', teleport_disabled: 'teleportDisabled', teleport_cooldown: 'teleportCooldown', teleport_danger: 'teleportDanger', teleport_no_room: 'teleportNoRoom', teleport_blocked: 'teleportBlocked', teleport_roof: 'teleportRoof',
  main_admin_protected: 'mainAdmin', world_in_use: 'worldInUse', archive_changed: 'archiveChanged', rate_limited: 'rateLimited', too_many_streams: 'busy',
  not_in_settings_mode: 'notInSettings', management_unavailable: 'managementUnavailable',
  'pair-mismatch': 'pairMismatch', 'sav-invalid': 'savInvalid', 'sav-too-large': 'savTooLarge', 'met-invalid': 'metInvalid', 'save-invalid': 'savInvalid',
  edit_refused: 'editRefused', files_missing: 'filesMissing', empty_file: 'filesMissing', bad_password: 'passwordInvalid', setup_done: 'setupDone', setup_failed: 'setupFailed', main_admin_only: 'forbidden',
}
function errorText(e) {
  if (e instanceof UserError) return e.userText
  if (e instanceof ApiError) {
    if (e.code === 'network') return tt('err_network')
    if (e.code === 'invalid_settings' && e.data && typeof e.data.field === 'string') return tt('err_invalidSettingsField', GameSettingsForm.label(e.data.field))
    const key = 'err_' + (ERROR_TEXT[e.code] || e.code)
    return I18n.has(key) ? tt(key) : tt('err_unknown')
  }
  console.error(e)
  return tt('err_unknown')
}

// ---- State ------------------------------------------------------------------------
const emptyAdmin = () => ({ loaded: false, saved: null, draft: null, passwords: {}, pwState: null, worlds: [], archives: [], archiveWorld: '', admins: [], log: [], levels: [], logAt: 0 })
const S = {
  user: null, donationUrl: null, ownSteamId: null, noAdmin: false, demo: false, status: null, me: null, map: null, meGrid: null, others: {},
  view: 'server', adminTab: 'worlds', arcOpen: new Set(), mapReady: false, live: [], characterLive: null, mapLive: null, es: null, lastMapLoad: 0, restartNeeded: false,
  admin: emptyAdmin(),
  // Settings mode form: the node is built once and never redrawn while it is being edited (see paintGrid).
  cfg: { node: null, gen: 0, loading: false, error: null, world: '', form: null, custom: false, wave: null, busy: false, done: false, frozen: null },
  ui: { copied: {}, pw: null, pwTimer: 0, soundsOpen: false },
  cards: new Map(), cardOrder: [], layoutSig: '', cardObserver: null, alertTimes: {},
  prefs: {
    bg: 'auto', fog: 'me', aspect: null, icons: ['ui', 'game'].includes(I18n.store.get('sr.icons')) ? I18n.store.get('sr.icons') : null,
    layers: null, search: '', purityIcons: I18n.store.get('sr.purityIcons') === 'on', relief: I18n.store.get('sr.relief') === 'on', detail: ['low', 'mid', 'high'].includes(I18n.store.get('sr.detail')) ? I18n.store.get('sr.detail') : 'mid',
  },
}
const isAdmin = () => S.user && S.user.role === 'admin'
const gameState = () => S.status && S.status.game ? S.status.game.state : 'stopped'
const gameOnline = () => gameState() === 'online'
// World time is frozen: nobody connected, or the only player paused their game.
const isPaused = () => gameOnline() && !!S.status && (S.status.paused === true || (S.status.paused == null && playerCount() === 0))
// Two distinct pauses, both in the violet family: nobody connected (indigo), or the only player paused (violet).
const pauseKind = () => (!isPaused() ? null : playerCount() > 0 ? 'alone' : 'empty')
const pausedKey = () => 'state_paused' + (pauseKind() === 'alone' ? 'Alone' : 'Empty')
// Settings mode: null (normal), 'entering' (the game saves and restarts without a world), 'ready' (start map, the
// administrator edits), 'applying' (the world reloads with the new settings). Never 'online': the supervisor sends state "settings".
function settingsPhase() {
  const g = (S.status && S.status.game) || {}
  if (g.state === 'crashed' || g.state === 'error') return null
  if (g.mode === 'applying') return 'applying'
  if (g.mode === 'settings') return g.state === 'settings' ? 'ready' : 'entering'
  return g.state === 'settings' ? 'ready' : null
}
const settingsLocked = () => settingsPhase() !== null
const stateTone = () => {
  const ph = settingsPhase()
  if (ph) return ph === 'ready' ? 'cfg' : 'cfg-wait'
  return isPaused() ? (pauseKind() === 'alone' ? 'pause' : 'pause-empty') : STATE_TONE[gameState()] || 'off'
}
// Title and detail of the settings mode states, in plain text (null outside the mode). Players only see the title.
function settingsLabel() {
  const ph = settingsPhase()
  if (!ph) return null
  if (ph === 'ready' || !isAdmin()) return tt('state_settings')
  return tt(ph === 'entering' ? 'state_settingsEntering' : 'state_settingsApplying')
}
function settingsDetail() {
  const ph = settingsPhase()
  if (!ph) return null
  return tt(!isAdmin() ? 'stateDetail_settingsPlayer' : ph === 'entering' ? 'stateDetail_settingsEntering' : ph === 'applying' ? 'stateDetail_settingsApplying' : 'stateDetail_settings')
}
const playerCount = () => S.status && S.status.players ? S.status.players.count : 0
const clone = o => JSON.parse(JSON.stringify(o))
// The person asked their system for no movement.
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches

// ---- Portraits and logos (images of the game, served under /assets, session required) -----------------
// The profession gives the portrait; unknown profession: the numbered letter avatar. Medic uses the Biologist portraits (game data).
const PORTRAITS = { Engineer: 'engineer', Medic: 'medic', Physicist: 'physicist', Soldier: 'soldier' }
const CORP_ID = { FutureCorporation: 'fhs', SelenianCorporation: 'selenian', GriffithsCorporation: 'griffiths', MoonCorporation: 'moon', CleverCorporation: 'clever', StartingCorporation: 'depart' }
const initial = name => esc([...(name || '?')][0] || '?')
function avatarHtml(name, prof, cls = '') {
  const id = PORTRAITS[prof]
  if (!id) return `<span class="avatar ${cls}">${initial(name)}</span>`
  const px = cls === 'big' ? 56 : 32
  return `<img class="portrait ${cls}" data-n="${initial(name)}" src="/assets/portraits/${id}-hexa-96.png" srcset="/assets/portraits/${id}-hexa-192.png 2x" width="${px}" height="${px}" alt="" loading="lazy">`
}
// An image that cannot load (inline handlers are forbidden by the CSP) falls back to the letter avatar.
document.addEventListener('error', e => {
  const i = e.target
  if (!i || i.tagName !== 'IMG' || !i.classList.contains('portrait')) return
  const a = document.createElement('span'); a.className = 'avatar ' + (i.classList.contains('big') ? 'big' : ''); a.textContent = i.dataset.n || '?'
  i.replaceWith(a)
}, true)

// ---- DOM helpers ----------------------------------------------------------------------
// Dynamic widths and colours go through the CSS object model, never inline
// style attributes, so a strict Content-Security-Policy still works.
function dyn(root) {
  root.querySelectorAll('[data-w]').forEach(e => { e.style.width = e.dataset.w + '%' })
  root.querySelectorAll('[data-c]').forEach(e => e.style.setProperty('--c', e.dataset.c))
}
// Replaces the content of an element and puts the focus back on the same button.
function focusSelector(el, except) {
  const a = document.activeElement
  if (!a || a === document.body || !el.contains(a) || (except && except.contains(a))) return null
  if (a.id) return '#' + CSS.escape(a.id)
  if (a.dataset && a.dataset.act) return `[data-act="${CSS.escape(a.dataset.act)}"][data-arg="${CSS.escape(a.dataset.arg ?? '')}"]`
  return null
}
// Automatic refreshes (server events, the 30 s timer) run inside live(): a block whose field is in use (an open list, a field being
// typed in) then waits and is painted when the field is left, so a refresh never closes a list under the mouse. What the user does
// (a click, a choice) paints at once.
let liveDepth = 0
function live(fn) { liveDepth += 1; try { return fn() } finally { liveDepth -= 1 } }
function fieldInUse(el) {
  const a = document.activeElement
  return !!a && a !== document.body && el.contains(a) && a.matches('select, textarea, input:not([type=button]):not([type=submit]):not([type=checkbox]):not([type=radio])')
}
function holdHtml(el, html) {
  el._held = html
  if (el._holdTimer) return
  // Painted as soon as the field is left: on focusout, and checked every 500 ms in case that event never comes.
  const check = () => {
    if (el._held == null) { clearInterval(el._holdTimer); el._holdTimer = 0; return }
    if (fieldInUse(el)) return
    clearInterval(el._holdTimer); el._holdTimer = 0
    const h = el._held; el._held = null; setHtml(el, h)
  }
  el._holdTimer = setInterval(check, 500)
  el.addEventListener('focusout', () => setTimeout(check, 0), { once: true })
}
function setHtml(el, html) {
  if (!el) return
  if (liveDepth && fieldInUse(el)) { holdHtml(el, html); return }
  el._held = null
  const sel = focusSelector(el)
  el.innerHTML = html
  dyn(el)
  if (sel) { const n = el.querySelector(sel); if (n) n.focus({ preventScroll: true }) }
}
// Replaces the blocks of a grid but never touches the node `keep` (the settings form): the values being typed, the caret and the
// focus stay where they are. `html` holds an element with [data-keep] where the node goes. Identical html is not painted again.
function paintGrid(grid, html, keep) {
  if (grid._html === html && (!keep || keep.parentNode === grid)) return
  const sel = focusSelector(grid, keep)
  const tpl = document.createElement('template')
  tpl.innerHTML = html
  const slot = tpl.content.querySelector('[data-keep]')
  if (keep && slot && keep.parentNode === grid) {
    let before = true
    const fresh = [...tpl.content.childNodes]
    for (const n of [...grid.childNodes]) if (n !== keep) n.remove()
    for (const n of fresh) {
      if (n === slot) { before = false; continue }
      if (before) grid.insertBefore(n, keep); else grid.append(n)
    }
  } else {
    if (keep && slot) slot.replaceWith(keep)
    grid.replaceChildren(tpl.content)
  }
  grid._html = html
  dyn(grid)
  if (sel) { const n = grid.querySelector(sel); if (n) n.focus({ preventScroll: true }) }
}
function toast(text) {
  const n = document.createElement('div')
  n.className = 'toast'; n.textContent = text
  $('#toasts').append(n)
  setTimeout(() => n.remove(), 5000)
}
const unitLabel = u => new Intl.NumberFormat(I18n.lang, { style: 'unit', unit: u, unitDisplay: 'short' }).formatToParts(0).filter(p => p.type === 'unit').map(p => p.value).join('')

// ---- Modal window ------------------------------------------------------------------------
// actions: [{ label, kind, run }]. run() may throw: the message is shown in the
// window and it stays open. Without run, the button just closes.
let modalOpener = null, modalBackdrop = false
// opts.backdrop: a click outside the window closes it (information windows only, never a form).
// What a window opened and must close with it (a map of its own…): run when it closes or another window replaces it.
let modalCleanup = null
function runModalCleanup() { const f = modalCleanup; modalCleanup = null; if (f) try { f() } catch { /* nothing to keep */ } }
function modal(title, bodyHtml, actions, opts = {}) {
  const m = $('#modal'), box = m.querySelector('.box')
  const heading = box.querySelector('h3'), body = box.querySelector('.body')
  runModalCleanup()
  modalOpener = document.activeElement
  modalBackdrop = !!opts.backdrop
  box.querySelector('.restore-wait')?.remove()
  box.classList.toggle('wide', !!opts.wide)
  box.classList.toggle('xl', opts.size === 'xl')
  heading.textContent = title
  body.innerHTML = bodyHtml
  dyn(body)
  const err = m.querySelector('.modal-error'); err.hidden = true; err.textContent = ''
  const bar = m.querySelector('.actions')
  bar.innerHTML = (opts.note ? `<p class="note foot-note">${opts.note}</p>` : '') + actions.map((a, i) => `<button class="${a.kind || ''}" data-i="${i}"${a.describedBy ? ` aria-describedby="${a.describedBy}"` : ''}>${esc(a.label)}</button>`).join('')
  bar.querySelectorAll('button[data-i]').forEach(b => {
    b.onclick = async () => {
      const a = actions[b.dataset.i]
      if (!a.run) return closeModal()
      bar.querySelectorAll('button').forEach(x => { x.disabled = true })
      err.hidden = true
      try { await a.run(box); closeModal() } catch (e) {
        if (!(e instanceof ApiError && e.code === 'unauthorized')) { err.textContent = errorText(e); err.hidden = false }
        bar.querySelectorAll('button').forEach(x => { x.disabled = false })
      }
    }
  })
  m.hidden = false
  box.scrollTop = 0
  const first = body.querySelector('input, select') || bar.querySelector('button:last-child')
  // Keep the title in view when the first control is below the visible part of the window.
  const initialFocus = first && first.getBoundingClientRect().bottom <= box.getBoundingClientRect().bottom ? first : heading
  initialFocus.focus({ preventScroll: true })
}
function closeModal() {
  $('#modal').hidden = true
  runModalCleanup()
  modalBackdrop = false
  if (modalOpener && document.contains(modalOpener)) modalOpener.focus()
  modalOpener = null
}
document.addEventListener('click', e => { if (modalBackdrop && e.target.id === 'modal') closeModal() })
// A row that acts as a button (role="button") answers Enter and Space.
document.addEventListener('keydown', e => {
  const b = e.target
  if ((e.key === 'Enter' || e.key === ' ') && b.matches && b.matches('[role="button"][data-act]')) { e.preventDefault(); b.click() }
})
document.addEventListener('keydown', e => {
  const m = $('#modal')
  if (m.hidden) return
  if (e.key === 'Escape') { e.preventDefault(); closeModal(); return }
  if (e.key === 'Tab') {
    const f = [...m.querySelectorAll('button:not(:disabled), input, select, [role="button"][tabindex="0"]')].filter(x => x.offsetParent)
    if (!f.length) return
    const first = f[0], last = f[f.length - 1]
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
  }
  if (e.key === 'Enter' && e.target.matches('.body input')) { e.preventDefault(); m.querySelector('.actions button:last-child').click() }
})

// ---- Map data: layers --------------------------------------------------------------------------
// layer.game: official name of the filter in the game; layer.key: interface text.
// Radiation lines (world-zones.json), all green: the edge of the radiation of the map shown, before or after
// the Forgotten Engine as the background, dashed; the square of each obelisk, solid.
const RAD_STYLE = { before: { color: 'rgba(95,227,106,.95)', dash: [8, 5] }, after: { color: 'rgba(95,227,106,.95)', dash: [8, 5] }, obelisk: { color: 'rgba(95,227,106,.95)', dash: [] } }
// The map of the world before or after the Forgotten Engine, as the background shows it: what only exists after it is hidden before.
const afterEngine = () => background() === 'r2'
const inEra = z => (!z.after || afterEngine()) && (!z.before || !afterEngine())   // before: gone once the engine runs
const LAYERS = [
  { id: 'cave', game: 'Map/Cave_name', group: 'poi', color: '#3fb6e8' },
  { id: 'monolith', game: 'Map/Obelisk_name', group: 'poi', color: '#b77cf0' },
  { id: 'geoscanner', game: 'Map/Antena_name', group: 'poi', color: '#f2c94c' },
  { id: 'rings', key: 'layer_rings', group: 'zones', color: '#f2c94c', ring: true },
  // Zones where building is forbidden (boxes of the level read live).
  { id: 'nobuild', key: 'layer_nobuild', group: 'zones', color: '#ff6b6b', square: true },
  // Fixed zones of the level (client files, 15 December 2026, assets/data/world-zones.json): radiation, heat of the oil area.
  { id: 'radiation', key: 'layer_radiation', group: 'zones', color: '#5fe36a', line: true },
  { id: 'rad_obelisk', key: 'layer_rad_obelisk', group: 'zones', color: '#5fe36a', line: true },
  { id: 'heat', key: 'layer_heat', group: 'zones', color: '#ff8a3d', ring: true },
  // Deposits (ore sockets of the level), one layer per kind; a deposit under an extractor takes the ore and purity of its recipe.
  // One layer per ore: ore and purity of each deposit from the client (physical material of the rock under it).
  { id: 'dep_titanium', item: 'I_TitaniumOre', key: 'layer_dep_ore', group: 'deposits', color: '#8fa3c8' },
  { id: 'dep_wolfram', item: 'I_WolframOre', key: 'layer_dep_ore', group: 'deposits', color: '#d9654f' },
  { id: 'dep_calcium', item: 'I_CalciumOre', key: 'layer_dep_ore', group: 'deposits', color: '#d8c9a0' },
  { id: 'dep_helium', item: 'I_HeliumOre', key: 'layer_dep_ore', group: 'deposits', color: '#7ec8e3' },
  { id: 'dep_sulphur', item: 'I_SulphurOre', key: 'layer_dep_ore', group: 'deposits', color: '#e9d758' },
  { id: 'dep_goethite', item: 'I_GoethiteOre', key: 'layer_dep_ore', group: 'deposits', color: '#b98b5e' },
  // Sorting of the deposits by purity (the side panel will be redone later).
  { id: 'pur_Pure', key: 'purityPure', group: 'purity', color: '#6fdc8c' },
  { id: 'pur_Normal', key: 'purityNormal', group: 'purity', color: '#e6d84a' },
  { id: 'pur_Impure', key: 'purityImpure', group: 'purity', color: '#e0795f' },
  { id: 'base', game: 'Map/AbandonedBase_name', group: 'poi', color: '#f08a4b' },
  { id: 'reactor', game: 'Map/FECategory_name', group: 'poi', color: '#ff5d5d' },
  { id: 'lander', game: 'Map/Lander_name', group: 'poi', color: '#e8eef0' },
  { id: 'crate', key: 'layer_crates', group: 'loot', color: '#ffd166' },
  { id: 'chest', key: 'layer_chests', group: 'loot', color: '#c77dff' },
  { id: 'machine', key: 'layer_machines', group: 'loot', color: '#ef8354' },
  { id: 'drone', game: 'Map/Drone_name', group: 'loot', color: '#9ad1d4' },
  { id: 'body', game: 'Map/DeadBody_name', group: 'loot', color: '#d8c3a5' },
  { id: 'enemyloot', key: 'layer_enemyLoot', group: 'loot', color: '#7bd88f' },
  { id: 'rubble', game: 'DestroyedBuildings/RubblePile', group: 'loot', color: '#8d99ae' },
  // Story items placed in the level (client): datapads, audio logs and computers.
  { id: 'lore', key: 'layer_lore', group: 'loot', color: '#6fd3ff' },
  // Possible places of gatherables (PCG markers of the client), hidden at first: there is not always one there.
  { id: 'gat_quartz', item: 'I_QuartzOre', key: 'layer_dep_ore', group: 'gather', color: '#c9e7ff' },
  { id: 'gat_vulpir', item: 'I_FoxEgg', key: 'layer_dep_ore', group: 'gather', color: '#f2b36b' },
  { id: 'gat_coralion', item: 'I_CrabEgg', key: 'layer_dep_ore', group: 'gather', color: '#ff8a9a' },
  { id: 'horizon', key: 'layer_horizon', group: 'poi', color: '#c8d2d6' },
  // Read live around the players (live/monsters.cjs).
  { id: 'monster', key: 'layer_monsters', group: 'dangers', color: '#ff5140' },
  { id: 'tumor', key: 'layer_tumors', group: 'dangers', color: '#e84a8a' },
  // Dangerous areas of the level (client): corrosion (sulphur gas of an abandoned base), infection of the abandoned bases,
  // deadly walls beyond the radiation (hidden at first).
  { id: 'corrosion', key: 'layer_corrosion', group: 'dangers', color: '#ff4fd8', square: true },
  { id: 'infection', key: 'layer_infection', group: 'dangers', color: '#b45cff', square: true },
  { id: 'killbox', key: 'layer_killbox', group: 'dangers', color: '#ff3b3b', square: true },
  { id: 'safe', key: 'layer_safe', group: 'zones', color: '#5fd0ff', square: true },
  { id: 'core', key: 'layer_cores', group: 'players', color: '#5ee0a0' },
  // What the players built, by kind of the game data (buildings.json uiType): machines, extractors, generators, platforms, the rest.
  { id: 'factory', key: 'builtProducing', group: 'players', color: '#7ec8e3' },
  { id: 'extractor', key: 'builtHarvesting', group: 'players', color: '#e0a458' },
  { id: 'power', key: 'builtEnergy', group: 'players', color: '#f4e04d' },
  { id: 'platform', key: 'layer_platforms', group: 'players', color: '#6c7a80', square: true },
  // Rails drawn as their curves (save), their total length beside the name; the pillars and junctions stay in Rails and transport.
  { id: 'rails', key: 'layer_rails', group: 'players', color: '#5fb3e6', line: true },
  // Ziplines apart from the rails: their lines and their pylons.
  { id: 'ziplines', key: 'layer_ziplines', group: 'players', color: '#f4e04d', line: true },
  { id: 'teleporter', key: 'layer_teleporters', group: 'players', color: '#b98cff' },
  // Personal storages: their card opens their content, for the administrators.
  { id: 'storage', key: 'layer_storages', group: 'players', color: '#e6c07b', square: true },
  { id: 'logistics', key: 'layer_logistics', group: 'players', color: '#9ad1d4', square: true },
  { id: 'building', game: 'Map/BuildingsMainFilter_name', group: 'players', color: '#5ee0a0', square: true },
  { id: 'death', game: 'Map/DeathSpot_name', group: 'players', color: '#ff6b6b' },
  { id: 'steps', key: 'layer_steps', group: 'players', color: '#5ee0a0' },
  { id: 'players', key: 'layer_players', group: 'players', color: '#5ee0a0' },
]
const LAYER = Object.fromEntries(LAYERS.map(l => [l.id, l]))
const layerName = l => l.item && itemIndex && itemIndex.get(l.item) ? loc(itemIndex.get(l.item).name) : l.game ? I18n.gt(l.game) : tt(l.key)
const GROUPS = { poi: () => G('Map/POIMainFilter_name'), loot: () => t('groupLootables'), dangers: () => t('groupDangers'), zones: () => t('groupZones'), deposits: () => t('groupDeposits'), purity: () => t('groupPurity'), gather: () => t('groupGather'), players: () => G('Map/PlayersMainFilter_name') }
const POI_LAYER = { Cave: 'cave', Obelisk: 'monolith', Antena: 'geoscanner', AbandonedBase: 'base', ForgottenEngine: 'reactor', OrbitalLander: 'lander' }
const POI_TEXT = { Cave: 'Map/Cave', Obelisk: 'Map/Obelisk', Antena: 'Map/Antena', ForgottenEngine: 'Map/FE_Entrance', OrbitalLander: 'Map/Lander' }
const defaultLayers = () => Object.fromEntries(LAYERS.map(l => [l.id, !['building', 'platform', 'logistics', 'rubble', 'body', 'killbox'].includes(l.id) && l.group !== 'gather']))

// Scenery objects are ignored. Lootable objects take the game's name when it has one.
const SCENERY = /^(AlienObelisk|Antena|ForgottenEngine_EntryTerminal|Viewport|CloningBed_NonDeconstructible|CloningBed_Lander|PersonalStorage_NonDeconstructible|StartingItemPrinter|Airlock_StartingHUB|Hub|DroppedItems)/
const MACHINES = { FoodProcessor: 'DestroyedFoodProcessor', ItemPrinter: 'DestroyedItemPrinter', GasExtractor: 'DestroyedGasExtractor', MechanicalDrill: 'DestroyedMechanicallDrill', AcidExtractor: 'DestroyedAcidExtractor', StorageBuilding: 'DestroyedStorage', PersonalStorage: 'PersonalStorage' }
function entityLayer(name) {
  const n = name.replace(/^DA_/, '')
  if (SCENERY.test(n)) return null
  if (n === 'InfectionCyst') return 'tumor'
  if (/^Foundable_|^Drone_Foundable|_Loot$/.test(n)) {
    if (/RewardLootbox/.test(n)) return 'chest'
    if (/Lootbox/.test(n)) return 'crate'
    if (/RubblePile/.test(n)) return 'rubble'
    if (/DeadBody/.test(n)) return 'body'
    // What a dead creature drops (Melee_Tier1_Loot, Ranged_Tier2_Loot, Animal_PanzerHund_Loot…), not a destroyed machine.
    if (/_Loot$/.test(n) && !/^Foundable_/.test(n)) return 'enemyloot'
    if (/Drone/.test(n)) return 'drone'
    return 'machine'
  }
  // Built by the players: the kind given by the game data (platforms, production machines, extractors, generators).
  const b = buildingIndex && buildingIndex.get('BD_' + n)
  if (/^Modular_/.test(n) || (b && b.uiSubType === 'Platforms')) return 'platform'
  if (b && b.uiType === 'Producing') return 'factory'
  if (b && b.uiType === 'Harvesting') return 'extractor'
  if (b && b.uiType === 'Energy') return 'power'
  // Rails, their pillars and junctions, ziplines, depots: many small pieces in lines (easily taken for platforms).
  if (/^Teleporter/.test(n)) return 'teleporter'
  if (/^PersonalStorage(Big|Massive)?$/.test(n)) return 'storage'
  if (/^Zip/.test(n)) return 'ziplines'
  if ((b && b.uiType === 'Logistic') || /^(Drone(Rail|Pole|Junction|Lane|Merger|Roundabout|InvisiblePole))/.test(n)) return 'logistics'
  return 'building'
}
const BUILT_LAYERS = new Set(['factory', 'extractor', 'power', 'teleporter', 'storage'])
// Drawing order, bottom to top: platforms, buildings, rubble, machines, lootable things, blueprint chests, cysts.
const Z_ORDER = { gat_quartz: 1, gat_vulpir: 1, gat_coralion: 1, lore: 5, dep_titanium: 0, dep_wolfram: 0, dep_calcium: 0, dep_helium: 0, dep_sulphur: 0, dep_goethite: 0, platform: 0, logistics: 1, ziplines: 2, teleporter: 6, building: 1, rubble: 2, factory: 3, extractor: 3, power: 3, crate: 4, machine: 4, drone: 5, body: 5, enemyloot: 5, chest: 6, tumor: 7 }
function entityTitle(raw, layer) {
  const n = raw.replace(/^DA_(Foundable_)?/, '')
  if (BUILT_LAYERS.has(layer)) { const b = buildingIndex && buildingIndex.get('BD_' + n); if (b) return loc(b.name) || n }
  if (layer === 'machine') { const m = Object.keys(MACHINES).find(k => n.startsWith(k)); if (m) return I18n.gt('DestroyedBuildings/' + MACHINES[m]) }
  if (layer === 'chest') return tt('chestTitle')
  return layerName(LAYER[layer])
}

// Abandoned bases: the name in the save finds its translation key, even with a
// typo from an earlier game version (edit distance <= 2).
function editDistance(a, b) {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let p = d[0]; d[0] = i
    for (let j = 1; j <= b.length; j++) { const q = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, p + (a[i - 1] === b[j - 1] ? 0 : 1)); p = q }
  }
  return d[b.length]
}
function baseKey(name) {
  const keys = I18n.gameTextKeys().filter(k => /^AbandonedBases\/AB_[A-Za-z]+_\d+$/.test(k))
  const exact = keys.find(k => I18n.gameEnglish(k) === name)
  if (exact) return exact
  let best = null, d0 = 3
  for (const k of keys) { const d = editDistance(I18n.gameEnglish(k).toLowerCase(), name.toLowerCase()); if (d < d0) { d0 = d; best = k } }
  return best
}
const shortName = s => { const m = s.match(/[«"“„「『](.+?)[»"”“」』]/); return (m ? m[1] : s).trim() }

// ---- Fog grid ------------------------------------------------------------------------------------
// The server sends the 768 x 768 grid as {size, encoding: 'zlib-base64', data}: zlib (deflate)
// compressed bytes, one per cell, row by row. 0 = fog, anything else = discovered.
const FOG_SIDE = 768
const EMPTY_GRID = new Uint8Array(FOG_SIDE * FOG_SIDE)
// A grid that cannot be read is an empty grid (all fog) and a console message, never an exception.
async function fogGrid(fog) {
  // The public site hands the grid as it is: nothing travelled, nothing to unpack.
  if (fog && fog.grid instanceof Uint8Array && fog.grid.length === FOG_SIDE * FOG_SIDE) return fog.grid
  try {
    if (!fog || fog.encoding !== 'zlib-base64' || fog.size !== FOG_SIDE || typeof fog.data !== 'string') throw new Error('unexpected fog format')
    const bytes = Uint8Array.from(atob(fog.data), ch => ch.charCodeAt(0))
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'))
    const grid = new Uint8Array(await new Response(stream).arrayBuffer())
    if (grid.length !== FOG_SIDE * FOG_SIDE) throw new Error('unexpected fog size')
    return grid
  } catch (e) { console.error('Fog of war unreadable:', e); return EMPTY_GRID }
}
const discovered = (g, x, y) => { const cx = Math.floor((x - X0) / CELL), cy = Math.floor((y - Y0) / CELL); return cx >= 0 && cy >= 0 && cx < 768 && cy < 768 && g[cy * 768 + cx] > 0 }
const gridShare = g => { let n = 0; for (const v of g) if (v) n++; return n / g.length }
const validSteps = list => (list || []).filter(([x, y]) => x || y)

// ---- Loading the data --------------------------------------------------------------------------------
async function loadStatus() { S.status = await api('/api/status'); statusKey = ''; if (newerPage(S.status?.pageBuild)) reloadPage(S.status.pageBuild) }
const meRevision = () => S.status && JSON.stringify([S.status.game?.world, S.status.saveStamp || S.status.lastSaveAt])
// An administrator who is not in a save has no personal data (404), an unreadable save gives 503:
// the map then works without a personal fog.
async function loadMe() {
  const user = S.user
  const revision = meRevision()
  let raw
  try { raw = await api('/api/me') } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 503)) {
      if (S.user === user && revision === meRevision()) { S.me = null; S.meGrid = null; S.meSaveAt = revision }
      return
    }
    throw e
  }
  const grid = await fogGrid(raw.fog)
  if (S.user !== user || revision !== meRevision()) return
  const { character, savedPosition, ...saved } = raw
  S.me = { ...saved, position: savedPosition === undefined ? saved.position : savedPosition, name: SITE ? playerLabel(null, raw.number) : user.name, grid, share: gridShare(grid), stepList: validSteps(raw.footsteps) }
  if (!S.es) S.characterLive = withEnds('me', character) || null
  S.meGrid = grid
  S.meSaveAt = revision
}
let loadingMap
function loadMap() {
  if (!loadingMap) loadingMap = readMap().finally(() => { loadingMap = null })
  return loadingMap
}
async function readMap() {
  // The game data of the buildings sorts what the players built (machines, extractors, generators, platforms); the fixed zones and
  // deposits of the level come from the client files (world-zones.json); the item names name the deposits.
  const user = S.user
  const [raw, world, far] = await Promise.all([api('/api/map'), loadRef('world-zones'), loadRef('far-structures'), ensureBuildings().catch(() => null), ensureItems().catch(() => null)])
  if (S.user !== user) return
  S.map = prepareMap(raw, world)
  if (S.map.whole) S.map.markers.push(...farMarkers(far))
  S.lastMapLoad = Date.now()
  addLiveMarkers()
  localizeMap()
}
const playerLabel = (name, n) => name || tt('playerN', n)
async function loadOther(n) {
  const cached = S.others[n]
  if (cached && Date.now() - cached.at < 60000) return cached
  const raw = await api('/api/map/player/' + encodeURIComponent(n))
  const grid = await fogGrid(raw.fog)
  const known = S.map && S.map.others.find(o => o.n === raw.number)
  return (S.others[n] = { at: Date.now(), name: known ? known.name : playerLabel(null, raw.number), grid, share: gridShare(grid), steps: validSteps(raw.footsteps) })
}
// Giant scenery laid far from the island: shown at the edge of the map, on the side where it stands, with
// its real position on its card. Only with the whole map: a player limited to their discoveries does not see them.
const MAP_BOX = [-480000, -380000, 120000, 220000], FAR_INSET = 6000
function farMarkers(d) {
  const [x0, y0, x1, y1] = MAP_BOX, hold = (v, a, b) => Math.min(b - FAR_INSET, Math.max(a + FAR_INSET, v))
  return ((d && d.structures) || []).filter(s => I18n.has('far_' + s.id)).map(s => ({ x: hold(s.x, x0, x1), y: hold(s.y, y0, y1), cat: 'horizon', state: null, color: LAYER.horizon.color, type: 'far', far: s }))
}
function makeMarker(p) {
  const cat = POI_LAYER[p.type] || 'cave'
  // depleted: gatherables the game depleted around a cave (count only). One or more: a player went in. The total is unknown.
  const depleted = p.type === 'Cave' ? Math.max(0, Number(p.depleted) || 0) : 0
  return { x: p.x, y: p.y, cat, state: p.state, color: LAYER[cat].color, type: p.type, saveName: p.name, saveDetails: p.details, depleted, visited: depleted > 0 }
}
function prepareMap(raw, world) {
  const players = raw.players || []
  const map = {
    whole: !!raw.wholeMap, geoStates: Array.isArray(raw.geoscanners) ? raw.geoscanners.filter(g => Number.isFinite(g.x)) : [], canBuildEdit: Array.isArray(raw.entities), poisAvailable: raw.poisAvailable !== false, poisLoading: !!raw.poisLoading, fogDefault: raw.fogDefault, iconsDefault: raw.iconsDefault, rings: raw.rings || [], wholeRings: raw.wholeRings || raw.rings || [], zones: (world && world.nobuild) || [], radiation: [...((world && world.radiationLayers) || []), { when: 'obelisk', squares: (world && world.radiationObelisks) || [] }], heat: (world && world.heat) || [], corrosionGas: (world && world.corrosionGas) || { before: [], after: [] }, dangerAreas: ['corrosion', 'infection', 'killbox', 'safe'].flatMap(k => ((world && world[k]) || []).map(z => ({ ...z, kind: k }))), rails: raw.rails || [], markers: [], points: [], knownWrecks: [], loot: {},
    // Administrators: every player of the save, to look through their fog and to see their last position.
    others: players.map(p => ({ n: p.number, name: playerLabel(p.name, p.number), self: !!p.self })),
    saved: players.flatMap(p => {
      const position = p.savedPosition === undefined ? p.position : p.savedPosition
      return position ? [{ n: p.number, profession: p.profession || null, name: playerLabel(p.name, p.number), ...position, self: !!p.self, online: !!p.online }] : []
    }),
  }
  // Each place at its height in the level: in 3D a base on a cliff had its icon at the foot of it.
  const highOf = p => world?.heights?.[p.type]?.find(h => Math.hypot(h[0] - p.x, h[1] - p.y) < 100)?.[2]
  for (const p of raw.pois || []) { const m = makeMarker(p), high = highOf(p); map.markers.push(Number.isFinite(high) ? { ...m, high } : m) }
  map.bpFound = new Set(raw.blueprintsFound || []); map.unlocked = new Set(raw.recipesUnlocked || [])
  const unseen = []
  // What the players built, for the map in 3D: the sheet of the game, the place and the turn of each.
  map.built = []
  for (const [row, [ti, x, y, li]] of (raw.buildings || []).entries()) {
    const raws = raw.buildingNames[ti]
    if (x != null && (raw.places || [])[row]) map.built.push([raws, x, y, ...raw.places[row]])
    // The base cores of the players are places of their own, with the icon the game draws on its map.
    const entity = (raw.entities || [])[row] || null
    // Its real height, for the 3D view: a base may stand on a pillar, far above the ground.
    const high = ((raw.places || [])[row] || [])[0]
    if (raws === 'DA_BaseCore') { map.markers.push({ x, y, ...(Number.isFinite(high) ? { z: high } : {}), cat: 'core', state: null, color: LAYER.core.color, type: 'BaseCore', ...(entity ? { entity } : {}) }); continue }
    // A rail is drawn as its curve (layer Rails), not as a point.
    if (/^DA_(DroneRailT\d|ZipRail)$/.test(raws)) continue
    const cat = entityLayer(raws)
    if (!cat) continue
    // Not discovered, on the same electricity network as a building that is: only its power counts.
    if (x == null) {
      const bd = BUILT_LAYERS.has(cat) && buildingIndex ? buildingIndex.get(raws.replace(/^DA_/, 'BD_')) : null
      if (bd && bd.power) unseen.push({ grid: (raw.grids || {})[row] ?? null, power: bd.power })
      continue
    }
    // Inside the Forgotten Engine: its height gives the floor (what lies under the floors is left out).
    const z = (raw.indoor || {})[row], indoor = z != null, floor = indoor ? reactorFloorFor({ x, y, z: z + 90 }) : null
    if (indoor && floor === null) continue
    if (!indoor && (cat === 'body' || cat === 'drone')) map.knownWrecks.push({ x, y, cat })
    const loot = li != null ? (raw.loot || [])[li] || null : null
    // Searched and empty: collected, gone from the map as in the game; counted to follow what was taken.
    if (loot) { const k = indoor ? { left: 0, all: 0 } : map.loot[cat] || (map.loot[cat] = { left: 0, all: 0 }); k.all++; if (!loot.items.length) continue; k.left++ }
    const bd = BUILT_LAYERS.has(cat) && buildingIndex ? buildingIndex.get(raws.replace(/^DA_/, 'BD_')) : null
    map.points.push({ x, y, ...(Number.isFinite(high) && !indoor ? { z: high } : {}), ...(indoor ? { indoor, floor } : {}), ...(raw.storages?.[row] ? { storage: raw.storages[row] } : {}), ...(entity ? { entity } : {}), ...((raw.switchable || []).includes(ti) && !indoor ? { power: true } : {}), cat, raw: raws, color: LAYER[cat].color, square: !!LAYER[cat].square, info: indoor || SITE || !!entity || !['building', 'platform', 'logistics'].includes(cat), loot, glyph: bd && bd.icon ? bd.icon : undefined, label: (raw.labels || {})[row] || null, craft: (raw.machines || {})[row] || null, desc: bd ? bd.description : null, power: bd ? bd.power : null, grid: (raw.grids || {})[row] ?? null })
  }
  // Deposits of the level; one under an extractor (within 8 m) takes the ore and the purity its recipe names.
  const drills = map.points.filter(p => p.cat === 'extractor' && p.craft && EXTRACT.test(p.craft.recipe))
  for (const d of (world && world.gather) || []) if (LAYER['gat_' + d.kind]) map.points.push({ x: d.x, y: d.y, cat: 'gat_' + d.kind, raw: 'gather', color: LAYER['gat_' + d.kind].color, info: true, gather: LAYER['gat_' + d.kind].item || null, ...(d.after ? { after: true } : {}) })
  for (const d of (world && world.lore) || []) map.points.push({ x: d.x, y: d.y, cat: 'lore', raw: 'lore', color: LAYER.lore.color, info: true, lore: d.kind, lid: d.id, ...(d.after ? { after: true } : {}) })
  for (const d of (world && world.deposits) || []) {
    const cat = 'dep_' + (d.ore || d.kind).toLowerCase()
    if (!LAYER[cat]) continue
    // Ore and purity from the client; an extractor on it (recipe of the save) has the last word.
    const on = drills.find(p => Math.hypot(p.x - d.x, p.y - d.y) < 800), x = on ? EXTRACT.exec(on.craft.recipe) : null
    map.points.push({ x: d.x, y: d.y, cat, raw: 'deposit', color: LAYER[cat].color, info: true, ...(d.after ? { after: true } : {}), deposit: { kind: d.kind, ore: x ? 'I_' + x[1] + 'Ore' : d.ore ? 'I_' + d.ore + 'Ore' : LAYER[cat].item || null, purity: x ? x[2] || 'Normal' : d.purity || null, drill: on ? on.raw : null } })
  }
  map.points.sort((a, b) => (Z_ORDER[a.cat] ?? 1) - (Z_ORDER[b.cat] ?? 1))
  // Electricity network: what the buildings of each sub-network produce and consume at full power (values of the
  // client), the sub-network of each building from the save.
  map.grids = {}
  for (const p of [...map.points, ...unseen]) {
    if (p.grid == null || !p.power || !p.power.value) continue
    const g = map.grids[p.grid] || (map.grids[p.grid] = { produced: 0, consumed: 0, producers: 0, consumers: 0 })
    if (/Producer/.test(p.power.type)) { g.produced += p.power.value; g.producers++ } else { g.consumed += p.power.value; g.consumers++ }
  }
  map.electricityPeak = raw.electricityPeak || null
  // Abandoned bases: the live places carry no id, so the base of a group of lootable things is the base marker nearest to their centre.
  const groups = new Map()
  for (const p of map.points) if (p.loot && p.loot.base) { const g = groups.get(p.loot.base) || { x: 0, y: 0, n: 0 }; g.x += p.x; g.y += p.y; g.n++; groups.set(p.loot.base, g) }
  for (const [id, g] of groups) {
    const cx = g.x / g.n, cy = g.y / g.n
    const near = map.markers.filter(k => k.cat === 'base').reduce((b, k) => { const d = Math.hypot(k.x - cx, k.y - cy); return !b || d < b.d ? { k, d } : b }, null)
    if (near && near.d < 40000) near.k.baseId = id
  }
  // Dead bodies around a cave (lootable entities of the save within 30 m): the third thing a cave may hold, with quartz and dawn palms.
  for (const m of map.markers) if (m.cat === 'cave') m.bodies = map.points.filter(p => p.cat === 'body' && Math.hypot(p.x - m.x, p.y - m.y) < 3000).length
  // Each activated Geo Scanner takes the radius of the ring drawn around it.
  for (const m of map.markers.filter(m => m.cat === 'geoscanner' && m.state === 'VisibleDiscovered')) {
    const r = map.rings.find(a => Math.hypot(a.x - m.x, a.y - m.y) < 3000)
    if (r) m.ringMeters = r.r / 100
  }
  return map
}
function addLiveMarkers() {
  const map = S.map, liveMap = S.mapLive
  if (!map) return
  map.points = map.points.filter(p => !p.gameMarker)
  map.markers = map.markers.filter(p => !p.gameMarker)
  pointCache = null
  if (!map.whole || !liveMap) return
  const near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) <= 150
  for (const { x, y, type } of liveMap.buildings || []) {
    const raw = 'DA_' + type
    if (type === 'BaseCore') {
      if (!map.markers.some(m => m.cat === 'core' && near(m, { x, y }))) map.markers.push({ x, y, cat: 'core', state: null, color: LAYER.core.color, type, gameMarker: true })
      continue
    }
    const definition = buildingIndex?.get('BD_' + type)
    if (!definition || /^DA_(DroneRailT\d|ZipRail)$/.test(raw)) continue
    const cat = entityLayer(raw)
    if (cat && !map.points.some(p => p.raw === raw && near(p, { x, y }))) {
      map.points.push({ x, y, cat, raw, color: LAYER[cat].color, square: !!LAYER[cat].square, info: !['building', 'platform', 'logistics'].includes(cat), glyph: definition.icon, gameMarker: true })
    }
  }
  for (const { x, y, type } of liveMap.foundables || []) {
    const cat = type === 'Drone' ? 'drone' : 'body'
    if (map.knownWrecks.some(p => p.cat === cat && near(p, { x, y }))) continue
    const raw = type === 'Drone' ? 'Drone_Foundable' : 'Foundable_DeadBody'
    map.points.push({ x, y, cat, raw, color: LAYER[cat].color, square: !!LAYER[cat].square, info: true, gameMarker: true })
  }
  map.points.sort((a, b) => (Z_ORDER[a.cat] ?? 1) - (Z_ORDER[b.cat] ?? 1))
}
// Texts that depend on the language: recomputed at each change.
function localizeMap() {
  if (!S.map) return
  for (const m of S.map.markers) {
    // No subtitle: every base core is built by the players.
    if (m.far) { m.title = tt('far_' + m.far.id); m.sub = tt('farSub'); m.label = m.title; continue }
    if (m.cat === 'core') { m.title = tt('coreTitle'); m.sub = ''; m.label = ''; continue }
    const base = m.type === 'AbandonedBase' && m.saveName ? baseKey(m.saveName) : null
    const key = POI_TEXT[m.type]
    const nameKey = base || (key && key + '_name'), descKey = base ? (I18n.hasGame(base + '_desc') ? base + '_desc' : null) : key && key + '_desc'
    const name = nameKey ? I18n.gt(nameKey) : m.saveName || layerName(LAYER[m.cat]), desc = descKey ? I18n.gt(descKey) : m.saveDetails
    // Spotted and not identified yet: shown with its type and name, like a discovered place (no "unknown place").
    const seen = m.state === 'VisibleDiscovered' || m.state === 'VisibleUnknown'
    if (seen) {
      m.title = name
      m.sub = m.cat === 'geoscanner' ? (m.ringMeters ? tt('geoActive', I18n.distance(m.ringMeters)) : tt('geoNotActivated')) : desc
    } else { m.title = tt('notDiscovered', name); m.sub = tt('notDiscoveredSub') }
    m.label = seen && ['base', 'reactor', 'lander'].includes(m.cat) ? shortName(name) : ''
  }
  for (const p of S.map.points) if (p.info) {
    if (p.lore) { p.title = t('lore_' + p.lore); p.sub = ''; continue }
    if (p.raw === 'gather') { const it = p.gather && itemIndex && itemIndex.get(p.gather); p.title = it ? loc(it.name) : layerName(LAYER[p.cat]); p.sub = t('gatherPossible'); p.glyph = it && it.icon ? it.icon : undefined; continue }
    if (p.deposit) { const it = p.deposit.ore && itemIndex && itemIndex.get(p.deposit.ore); p.title = it ? loc(it.name) : layerName(LAYER[p.cat]); p.sub = p.deposit.purity ? purityOf(p.deposit.purity) : ''; p.glyph = it && it.icon ? it.icon : undefined; continue }
    p.title = entityTitle(p.raw, p.cat); p.sub = layerName(LAYER[p.cat])
    // A name given by the players (a teleporter…): the title, the kind of building under it.
    if (p.label) { p.sub = p.title; p.title = p.label }
  }
}

// ---- Texts that do not change while the page lives ----------------------------------------------------
const worldName = () => (S.status && S.status.game && S.status.game.world) || ''
function applyStatic() {
  document.documentElement.lang = I18n.lang
  document.querySelectorAll('[data-t]').forEach(e => { e.textContent = tt(e.dataset.t) })
  document.querySelectorAll('[data-t-aria]').forEach(e => e.setAttribute('aria-label', tt(e.dataset.tAria)))
  document.querySelectorAll('[data-t-title]').forEach(e => { e.title = tt(e.dataset.tTitle) })
  document.title = pageTitle(); S.eventTitle = null
  $('#conn').textContent = tt('connectionLost')
  renderFooter()
}
const link = (url, text) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${text}</a>`
// Common footer of every page, the sign-in page included: credits, unofficial notice, donation
// (only when the server gives a link) and the language choice.
function renderFooter() {
  // Always shown: the link of the project (project.cjs) once there is one, a visible but inactive button until then.
  const donate = S.donationUrl && /^https?:\/\//i.test(S.donationUrl)
    ? `<a class="donate" href="${esc(S.donationUrl)}" target="_blank" rel="noopener noreferrer" title="${esc(tt('supportText'))}"><span aria-hidden="true">♥</span> ${t('donate')}</a>`
    : '' // no link yet: nothing is shown
  // Two columns: credits and legal mentions on the left, language and donation on the right.
  setHtml($('#site-footer'), `<div class="foot-inner foot-cols">
    <div class="foot-left">
      <span class="foot-by">${I18n.tRaw(SITE ? 'siteMadeBy' : 'madeBy', '<b>Zar3leck</b>')}</span>
      <p class="foot-legal">${I18n.tRaw('gameCredits', link(SITE_STUDIO, 'Creepy Jar'))} ${link(SITE_GAME, esc(tt('officialSite')) + ' ↗')}</p>
      <p class="foot-legal dim">${t('unofficial')} ${t('trademarks')}</p>
    </div>
    <span class="foot-tools"><select id="lang" class="lang" aria-label="${esc(tt('language'))}" title="${esc(tt('language'))}">${I18n.LANGS.map(l => `<option value="${l}" lang="${l}" ${l === I18n.lang ? 'selected' : ''}>${esc(I18n.NAMES[l])}</option>`).join('')}</select>${donate}</span>
  </div>`)
}

// The person's own Steam identifier, shown to them alone (the server sends it only in their own answer).
function ownIdBlock() {
  if (!S.ownSteamId) return ''
  return `<div class="own-id"><b>${t('ownIdTitle')}</b><div class="own-id-row"><code class="selectable">${esc(S.ownSteamId)}</code><button type="button" data-act="copyid">${t('copy')}</button></div><p class="note">${t(S.noAdmin ? 'ownIdAdminHint' : 'ownIdPlayerHint')}</p></div>`
}
// Copies a text: Clipboard API first, then a hidden field and execCommand; when both fail the visible text is selected for a manual copy.
async function copyText(text, shown) {
  try { await navigator.clipboard.writeText(text); return true } catch { /* no Clipboard API (plain HTTP page) or refused */ }
  const ta = document.createElement('textarea'), prev = document.activeElement
  ta.value = text; ta.readOnly = true; ta.className = 'clip-helper'
  document.body.append(ta); ta.select()
  let ok = false
  try { ok = document.execCommand('copy') } catch { ok = false }
  ta.remove()
  if (prev && prev.focus) prev.focus({ preventScroll: true })
  if (!ok && shown) { const r = document.createRange(); r.selectNodeContents(shown); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r) }
  return ok
}
// Announces a short text to screen readers (the live region of index.html).
function announce(text) {
  const el = $('#live')
  if (!el) return
  el.textContent = ''
  setTimeout(() => { el.textContent = text }, 50)
}
async function copyOwnId(btn) {
  const ok = await copyText(S.ownSteamId, btn.closest('.own-id').querySelector('code'))
  btn.textContent = tt(ok ? 'copied' : 'copyFailed'); announce(tt(ok ? 'copied' : 'copyFailed')); setTimeout(() => { btn.textContent = tt('copy') }, 2000)
}
// The server address: a button (keyboard and screen reader friendly) that copies it, with a short "Copied" feedback that survives repaints.
const copyShown = kind => (S.ui.copied[kind] || 0) > Date.now()
function copyButton(kind, text) {
  const done = copyShown(kind)
  const pw = kind === 'pw'
  return `<button type="button" class="copy-btn${pw ? ' plain' : ''}" data-act="copy" data-arg="${kind}" aria-label="${esc(pw ? tt('copyPassword') : tt('copyAddress', text))}" title="${esc(tt('copy'))}"><code>${esc(text)}</code>${done ? `<span class="copy-tag ok" aria-hidden="true">${t('copied')}</span>` : ''}</button>`
}
// The address (blurred until hover, for screenshots) and the join password once shown: a click copies them.
async function copyAddress(btn) {
  const kind = btn.dataset.arg === 'pw' ? 'pw' : 'addr'
  // Touch screens have no hover: the first tap reveals the address, the next one copies it.
  if (kind === 'addr' && matchMedia('(hover: none)').matches && !btn.classList.contains('revealed')) { btn.classList.add('revealed'); btn.addEventListener('blur', () => btn.classList.remove('revealed'), { once: true }); return }
  const text = kind === 'pw' ? S.ui.pw && S.ui.pw.value : S.status && S.status.game && S.status.game.address
  if (!text) return
  const ok = await copyText(text, btn.querySelector('code'))
  announce(tt(kind === 'pw' ? (ok ? 'copyPasswordDone' : 'copyPasswordFailed') : (ok ? 'copyAddressDone' : 'copyAddressFailed')))
  if (ok) { S.ui.copied[kind] = Date.now() + 2000; renderServer(); setTimeout(renderServer, 2050) }
}

// ---- Sign-in page ----------------------------------------------------------------------------------------
// The only page a visitor gets: no server data, no map tile, no header.
function showLogin(kind) {
  stopLive()
  S.ui.pw = null; clearTimeout(S.ui.pwTimer)
  document.body.classList.remove('on-map')
  $('#app').hidden = true
  const root = $('#login')
  root.hidden = false
  const refused = kind === 'refused'
  const NOTICE = { expired: 'sessionExpired', offline: 'connectionLost', login_failed: 'loginFailed', address_not_declared: 'addressNotDeclared', steam_unavailable: 'steamUnavailable' }
  const notice = NOTICE[kind] ? `<p class="notice warn" role="alert">${t(NOTICE[kind])}</p>` : ''
  // The demo: its first screen says what the tool is and opens it three ways, with no sign-in.
  if (S.demo && !refused && !notice) {
    const door = (as, icon, title, hint, main) => `<a class="demo-door${main ? ' main' : ''}" href="/dev/login?as=${as}"><svg class="ti" aria-hidden="true"><use href="#i-${icon}"/></svg><span><b>${t(title)}</b><small>${t(hint)}</small></span></a>`
    const site = S.siteUrl && /^https:\/\//.test(S.siteUrl) ? `<p class="demo-site"><a href="${esc(S.siteUrl)}" target="_blank" rel="noopener">${t('demoSite')} ↗</a></p>` : ''
    root.innerHTML = `<main id="login-main" class="login-main" tabindex="-1"><div class="demo-card">
      <div class="demo-head"><img class="login-logo" src="/assets/icons/round-96.png" width="96" height="96" alt=""><div><h1>Rupture Atlas</h1><p class="login-for">for StarRupture · ${t('demoWord')}</p></div></div>
      <p class="demo-intro">${t('promoIntro')}</p>
      <div class="demo-doors">${door('admin', 'admin', 'openDemo', 'demoAdminHint', true)}${door('player', 'map', 'demoPlayer', 'demoPlayerHint')}${door('new', 'server', 'demoSetup', 'demoSetupHint')}</div>
      <p class="note">${t('demoIntro')} ${t('demoNote')}</p>${site}
    </div></main>`
    document.body.classList.remove('loading')
    document.title = 'Rupture Atlas · ' + tt('demoWord')
    renderFooter()
    return
  }
  root.innerHTML = `<main id="login-main" class="login-main" tabindex="-1"><div class="login-card">
      <img class="login-logo" src="/assets/icons/round-96.png" width="96" height="96" alt="">
      <h1>Rupture Atlas</h1>
      <p class="login-for">for StarRupture</p>
      ${refused && S.setupLocked ? `<div class="notice warn" role="alert"><b>${t('setupLockedTitle')}</b><p>${t('setupLockedText')}</p></div>` : refused ? `<div class="notice bad" role="alert"><b>${t('refusedTitle')}</b><p>${t('refusedText')}</p></div>` : `<p class="login-intro">${t(S.demo ? 'demoIntro' : 'loginIntro')}</p>`}
      ${notice}
      ${S.setupLocked && refused ? "" : ownIdBlock()}
      <a class="steam-button" href="${S.demo ? '/dev/login?as=admin' : '/auth/steam'}">${S.demo ? t('openDemo') : t(refused ? 'signInAgain' : 'signInSteam')}</a>
      ${S.demo ? `<p class="demo-ways"><a href="/dev/login?as=player">${t('demoPlayer')}</a><a href="/dev/login?as=new">${t('demoSetup')}</a></p>` : `<p class="note">${t('steamNote')}</p>`}
    </div></main>`
  document.body.classList.remove('loading')
  document.title = 'Rupture Atlas'
  renderFooter()
}

// ---- Header ---------------------------------------------------------------------------------------------------
function renderHeader() {
  if (SITE) { Site.header(); return }
  const state = gameState(), tone = stateTone()
  const label = settingsLabel() || (isPaused() ? tt('state_paused') : state === 'online' ? tt('pillOnline', playerCount()) : tt('state_' + state))
  const pill = $('#pill')
  pill.className = 'pill ' + tone
  pill.title = settingsLabel() || (isPaused() ? tt(pausedKey()) : label)
  // The phase of the fire wave in progress and its countdown, the same as the main timer of the wave band (calm: until the
  // announcement; announcement: until the front arrives; fire: until it ends; night and regrowth: until the phase ends).
  const wm = !settingsPhase() && gameOnline() ? curWave() : null, ph = wm && wavePhaseTimer(wm)
  const chip = ph ? ` · <span class="wchip" data-label="${esc(ph.label)}" ${ph.live && !wm.frozen && ph.sec > 0 ? `data-end="${Date.now() + ph.sec * 1000}"` : ''}>${esc(ph.sec == null ? ph.label : waveChipText(ph.sec * 1000, ph.label))}</span>` : ''
  pill.innerHTML = `<i></i><span class="txt">${esc(label)}${SITE ? '' : Restarts.chipHtml() || chip}</span>`
  const u = S.user
  $('#account').innerHTML = `<button class="account" data-act="signout" title="${esc(tt('signOut'))}" aria-label="${esc(tt('signOut') + ' · ' + u.name)}">${avatarHtml(u.name, S.me && S.me.profession)}<span class="who"><b>${esc(u.name || tt('rolePlayer'))}</b><small>${S.demo ? esc(tt(isAdmin() ? 'roleAdmin' : 'rolePlayer').replace('Steam', tt('demoWord'))) : isAdmin() ? t('roleAdmin') : t('rolePlayer')}</small></span></button>`
  $('#tab-admin').hidden = !isAdmin()
  $('#subtitle').textContent = worldName()
}

// ---- Server view ---------------------------------------------------------------------------------------------------
// A failure while building one block (data of an unexpected shape, decoding...) is a console error and an
// "unavailable" block, never a lost connection: the rest of the page keeps working.
function guarded(fn, fallback) { try { return fn() } catch (e) { console.error(e); return fallback } }
const unavailableBlock = (title, cls = '') => `<article class="block ${cls}"><h2>${title}</h2><p class="empty">${t('unavailable')}</p></article>`
const block = (title, body, cls = '') => `<article class="block ${cls}"><h2>${title}</h2>${body}</article>`
const row = (k, v, cls = '') => `<div class="row ${cls}"><span>${k}</span><b>${v}</b></div>`
const bar = (v, max, color = 'var(--green)') => `<div class="bar"><i data-w="${max ? Math.min(100, Math.round(100 * v / max)) : 0}" data-c="${color}"></i></div>`
const ofTotal = (a, b) => `${I18n.nb(a)} / ${I18n.nb(b)}`
const CORPORATIONS = { FutureCorporation: 'FHSCorp', SelenianCorporation: 'SelCorp', GriffithsCorporation: 'GriffithCorp', MoonCorporation: 'MoonCorp', CleverCorporation: 'CleverCorp' }
// The starting corporation is called by its text of the game ("Training Corporation").
const corporationName = c => CORPORATIONS[c] ? G('CorporationsName/' + CORPORATIONS[c]) : c === 'StartingCorporation' ? G('CorporationsName/TutorialCorp') : t('startingCorp')
// The game's corporation status screen lists five corporations: the starting one leaves it once it is maxed out.
const worldProgress = s => s.progress || {dataPoints: s.world?.dataPoints, corporations: s.corporations || [], startingCorporationMaxedOut: s.startingCorporationMaxedOut}
function hiddenCorporation(c, progress) {
  if (c.name !== 'StartingCorporation') return false
  const max = corpData?.corporations?.find(d => d.id === c.name)?.levels?.at(-1)?.level
  return progress.source === 'live' && Number.isFinite(max) ? c.level >= max : progress.startingCorporationMaxedOut === true
}
const level = n => G('UIBaseCore/BaseCoreUpgradeLevelHeader', n)
// The engine (save, live readings) counts the levels of a base core from 0; the game shows them from 1: a core just built is level 1
//. Every level shown on the page goes through here; the data keep the engine value.
const gameLevel = n => (n == null || !Number.isFinite(Number(n)) ? n : Number(n) + 1)
const yesNo = b => G(b ? 'UICommon/ButtonYes' : 'UICommon/ButtonNo')
const profession = p => I18n.has('profession_' + p) ? t('profession_' + p) : esc(p || '')
const secondsSince = iso => iso ? Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000) : null

function settingValue(v, kind) {
  if (kind === 'x') return '× ' + I18n.nb(v)
  if (kind === 'n') return I18n.nb(v)
  return I18n.hasGame('UICustomGame/' + kind + v) ? G('UICustomGame/' + kind + v) : esc(v)
}

const mmss = ms => { const t = Math.max(0, Math.ceil(ms / 1000)); return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0') }
const countdownText = (iso, key = 'opensIn') => tt(key, mmss(new Date(iso).getTime() - Date.now()))
const lockedAttr = () => (settingsLocked() ? `disabled title="${esc(tt('settingsLockedShort'))}"` : '')
// ---- State of the server: shared by the full-width band of the Server view and the card of the Administration tab ----
function stateParts() {
  const g = S.status.game, st = g.state, paused = isPaused(), tone = stateTone(), ph = settingsPhase()
  const extra = []
  if (ph) {
    if (isAdmin() && g.world) extra.push(`<small>${t('settingsWorld', g.world)}</small>`)
    if (isAdmin() && ph === 'ready' && g.settingsUntil) extra.push(`<small class="countdown" data-until="${esc(g.settingsUntil)}" data-key="settingsReturnsIn">${esc(countdownText(g.settingsUntil, 'settingsReturnsIn'))}</small>`)
  } else {
    // Paused: the title stays short ("Paused"); the session stays open (detail), the reason comes below in smaller type, and when a
    // player paused their game, a short warning: joining starts the game again for them.
    if (paused && playerCount()) extra.push(`<small class="pause-warn">${t('pausedJoinWarn')}</small>`)
    // Docker does not publish the port of the game: nobody can join (administrators).
    if (isAdmin() && g.portClosed && ['online', 'waiting', 'loading'].includes(st)) extra.push(`<small class="pause-warn">${t('portClosed', String(g.portClosed))}</small><button type="button" class="linkbtn" data-act="portsettings">${t('portFix')}</button>`)
    // Crashed or in error: see why, in the container log (administrators).
    if (isAdmin() && (st === 'crashed' || st === 'error')) extra.push(`<button type="button" class="linkbtn crash-log" data-act="openlog" aria-haspopup="dialog">${t('crashSeeLog')}</button>`)
    if (st === 'waiting' && g.openAt) extra.push(`<small class="countdown" data-until="${esc(g.openAt)}">${esc(countdownText(g.openAt))}</small>`)
    else if (st === 'loading' && g.openAt) extra.push(`<small>${t('opensAround', I18n.time(g.openAt))}</small>`)
    // The game answers but waits on its start map: no world is loaded.
    if (g.level === 'start' && st === 'online') extra.push(`<small>${t('levelStart')}</small>`)
  }
  const title = settingsLabel() || tt(paused ? 'state_paused' : 'state_' + st)
  // A start that stopped says why, in words (typed problem of the supervisor), never a generic error.
  const why = st === 'error' && g.problem && I18n.has(problemKey(g.problem)) ? tt(problemKey(g.problem)) : ''
  const detail = settingsDetail() || why || (I18n.has('stateDetail_' + st) ? tt('stateDetail_' + st) : '')
  // Paused: the reason goes right under the title, in its colour.
  const lead = !ph && paused ? tt(playerCount() ? 'pausedAloneShort' : 'pausedEmptyShort') : ''
  return { tone, title, lead, detail, extra }
}
function stateCard() {
  const p = stateParts()
  return `<div class="state ${p.tone}"><i></i><div><b>${esc(p.title)}</b><small>${esc(p.detail)}</small>${p.extra.join('')}</div></div>`
}
// ---- The page follows the world (22 December 2026, for a second screen) ----------------------------------------------------------
// What is going on, the most urgent first: a base attack, the Forgotten Engine, the charge of a Geo Scanner, the fire wave.
function worldEvents() {
  if (!gameOnline() || isPaused()) return []
  const out = [], a = attackInfo(), r = reactorBandState(), g = (S.mapLive?.scanners || []).find(x => x.state === 'Charging'), w = curWave()
  if (a && !['charging', 'secured', 'lost'].includes(a.phase)) out.push({ kind: 'attack', text: tt('attackTitle'), act: a.x != null ? 'attackpos' : '', focus: a })
  if (r && !r.done) out.push({ kind: r.step === 'paused' ? 'alert' : 'engine', text: tt('reactorBandTitle'), act: 'reactorpos' })
  if (g) out.push({ kind: 'scanner', text: tt('geoTitle'), act: 'geopos', arg: g.x + ',' + g.y })
  if (w && w.live && !w.frozen && (w.idx === 1 || w.idx === 2)) out.push(w.cold ? { kind: 'cold', text: `${tt('blockWaveCold')} · ${tt(WAVE_NAME[w.step.id])}` } : { kind: w.idx === 1 ? 'warning' : 'fire', text: tt(w.idx === 1 ? 'alert_announce' : 'wave_fire') })
  return out
}
// The frame of the page takes the colour of the most urgent event, the map names each of them, the tab of the browser says it.
function paintEvents() {
  const list = S.user ? guarded(worldEvents, []) || [] : [], glow = Alerts.get().glow
  const kind = glow && list[0] ? list[0].kind : ''
  if ((document.body.dataset.event || '') !== kind) { if (kind) document.body.dataset.event = kind; else delete document.body.dataset.event }
  const at = list.find(e => e.focus)
  if (at && at.act && S.view !== 'server') S.attackFocus = { x: at.focus.x, y: at.focus.y }
  if (S.user) { const title = (kind ? '● ' + list[0].text + ' · ' : '') + (worldName() || 'Rupture Atlas'); if (S.eventTitle !== title) { S.eventTitle = title; document.title = kind ? title : pageTitle() } }
  const html = list.map(e => `<span class="event ev-${e.kind}"><i></i>${esc(e.text)}${e.act ? `<button data-act="${e.act}" ${e.arg ? `data-arg="${e.arg}"` : ''}>${t('attackPosition')}</button>` : ''}</span>`).join('')
  if (S.eventHtml !== html) { S.eventHtml = html; if (S.view === 'map' && S.mapReady) updateBanner() }
}
// Public site: the title says what the page is, for the search engines and the tabs ("Map · Rupture Atlas for StarRupture").
const SITE_TITLES = { map: 'tabMap', codex: 'tabCodex', planner: 'tabPlanner', passwords: 'tabPasswords' }
const pageTitle = () => (SITE ? (SITE_TITLES[S.view] ? `${tt(SITE_TITLES[S.view])} · Rupture Atlas for StarRupture` : `Rupture Atlas · ${tt('siteTagline').replace(/[.。]$/, '')}`)
  : S.user && worldName() ? `Rupture Atlas · ${worldName()}` : 'Rupture Atlas')
// A live countdown: computed here from an absolute time, no request. The header chip, the wave timers and the progress of the strip tick too.
function tickCountdowns() {
  const now = Date.now()
  document.querySelectorAll('.countdown[data-until]').forEach(e => { e.textContent = countdownText(e.dataset.until, e.dataset.key || 'opensIn') })
  document.querySelectorAll('.ago[data-at]').forEach(e => { e.textContent = agoText(e.dataset.at) })
  Restarts.tick()
  tickEffects()
  tickWave(now)
  // The times of the alerts follow the wave on every page, not only while the server page is drawn.
  if (S.view !== 'server') guarded(() => { const w = curWave(); if (w) collectAlertTimes(w); else S.alertTimes = {} })
  alertTick(now)
  guarded(paintEvents)
  if (S.view === 'server' && S.mapLive?.scanners) paintGeoscan()
  if (S.view === 'map' && S.map) guarded(followSeason)
}
// The fire wave strip and its countdowns are painted at every frame of the screen: the fill moves smoothly and each second changes
// at its exact time (the 1 s timer above only covers a hidden tab). When a step ends, the band is painted again at once: the page
// moves on to the next step by itself (waveModel), the next reading of the game only puts it back in place.
let waveRolledAt = 0
// A segment of the strip filled to pct %: a scale of the bar (see .seg i). The night keeps its gradient on the whole segment.
function setFill(e, pct) {
  e.style.setProperty('--f', String(Math.max(0, Math.min(100, pct)) / 100))
  if (e.dataset.grad) e.style.backgroundSize = (pct > 0 ? 10000 / pct : 100) + '% 100%'
}
function tickWave(now) {
  let due = false
  document.querySelectorAll('.remain[data-end]').forEach(e => {
    const ms = Number(e.dataset.end) - now, tx = ms > 0 ? mmss(ms) : tt('waveSoon')
    if (e.textContent !== tx) e.textContent = tx
    if (ms <= 0) due = true
  })
  document.querySelectorAll('.wchip[data-end]').forEach(e => {
    const ms = Number(e.dataset.end) - now, tx = waveChipText(Math.max(0, ms), e.dataset.label)
    if (e.textContent !== tx) e.textContent = tx
    if (ms <= 0) due = true
  })
  document.querySelectorAll('.seg i[data-end]').forEach(e => {
    const dur = Number(e.dataset.sd), left = Math.max(0, Math.min(dur, (Number(e.dataset.end) - now) / 1000))
    const pct = Math.max(0, Math.min(100, 100 * (Number(e.dataset.base) + dur - left) / Number(e.dataset.total)))
    setFill(e, pct)
    if (Number(e.dataset.end) <= now) due = true
  })
  if (due && now - waveRolledAt > 1000 && S.user && S.status) {
    waveRolledAt = now
    live(() => { waveCache.at = 0; renderHeader(); if (S.view === 'server') renderServer() })
  }
}
function waveFrames() {
  requestAnimationFrame(() => { if (!document.hidden) guarded(() => tickWave(Date.now())); waveFrames() })
}
const waveChipText = (ms, label) => (label ? `${label} · ${ms > 0 ? mmss(ms) : tt('waveSoon')}` : tt('pillWaveIn', mmss(ms)))
// The arrival of the wave as the game counts it: the explosion (1.9 s before the end of the announcement), not the end of the
// announcement; our count was seen about 3 s behind the game. The announcement itself is unchanged.
const toFront = (m, sec) => (sec == null ? sec : Math.max(0, sec - Math.max(0, m.d.pre - m.d.explosionAt)))
function wavePhaseTimer(m) {
  // A cold wave: the name of its stage, no countdown.
  if (m.cold) return { label: `${tt('blockWaveCold')} · ${tt(WAVE_NAME[m.step.id])}`, sec: null, live: m.live }
  const id = m.step.id, grow = m.d.moon + m.d.regrowStart + m.d.regrow
  const name = id === 'calm' ? tt('phase_None') : ['explosion', 'moving', 'fire', 'burnt', 'fading'].includes(id) ? tt('waveSegFire') : tt('wave_' + id)
  let sec = null, live = m.live
  if (id === 'calm') { const e = m.announce || m.next; if (e) { sec = e.sec; live = e.live } }
  else if (id === 'announce') sec = toFront(m, m.remainingPhase)
  else if (['explosion', 'moving', 'fire', 'burnt', 'fading'].includes(id)) sec = m.toEnd == null ? null : Math.max(0, m.toEnd - grow)
  else sec = m.remaining
  return sec == null ? null : { label: name, sec, live }
}
// "3 min ago": short relative time, in the language of the page.
function agoText(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000), rf = new Intl.RelativeTimeFormat(I18n.lang, { numeric: 'auto', style: 'short' })
  if (s < 3600) return rf.format(-Math.max(0, Math.floor(s / 60)), 'minute')
  if (s < 172800) return rf.format(-Math.floor(s / 3600), 'hour')
  return rf.format(-Math.floor(s / 86400), 'day')
}
// Shapes of /api/status (see web/server/api.cjs): the world block is summed up by the server.
// The Forgotten Engine: the live state of the game first (map-live, every 5 s), else the save.
const reactorLive = () => S.mapLive && S.mapLive.reactor && S.mapLive.reactor.state ? S.mapLive.reactor : null
const reactorOn = () => { const l = reactorLive(); if (l) return l.state !== 'Inactive'; const r = S.status && S.status.world && S.status.world.reactor; return !!r && r.forgotten_Engine !== 'Inactive' }
// Progress of its sequence while it is not active yet (0 to 1), live only.
const reactorProgress = () => { const l = reactorLive(); return l && l.state === 'Inactive' && typeof l.progress === 'number' ? l.progress : null }
// Step of its sequence, as the game names it: ready, running, paused by an alien attack. Other names: no label.
const REACTOR_STEPS = { ReadyToStart: 'reactorStepReady', Starting: 'reactorStepRunning', AlienFormDetected: 'reactorStepPaused' }
function reactorText() {
  if (reactorOn()) return t('reactorActive')
  const l = reactorLive(), p = reactorProgress(), step = l && REACTOR_STEPS[l.sequence]
  // After an alien attack the engine is ReadyToStart again with its progress kept (35 %…): shown as soon as it is above 0.
  const waiting = l && l.sequence === 'ReadyToStart' && p > 0
  return [t('reactorInactive'), p > 0 ? I18n.pct(p) : '', waiting ? t('reactorStepWaiting') : step ? t(step) : ''].filter(Boolean).join(' · ')
}
// ---- Fire wave -----------------------------------------------------------------------------------------------
// Cycle of a wave, as a strip of steps. The durations are those of a heat wave (wavetimes.js): constants measured on the
// game, or the settings of a save written DURING a wave. A save written between two waves holds other values: never used.
// The live values (stage, substage, progress, world time) come from the game through the server; without them the strip is
// placed from the save alone. The times of the waiting phase come from the timer actor of the save and the world time.
const WAVE_STAGES = ['None', 'PreWave', 'Moving', 'Fadeout', 'Growback']
// Countdowns are anchored on the last reading of the game and advance only while the world runs (waveclock.js).
const waveClock = WaveClock.createClock()
const cdStep = WaveClock.createCountdown(), cdPhase = WaveClock.createCountdown(), cdEnd = WaveClock.createCountdown()
const cdAnnounce = WaveClock.createCountdown(), cdNext = WaveClock.createCountdown()
function waveModel(s) {
  const sw = s.savedWave || {}
  const saved = sw.wave && typeof sw.wave === 'object' ? sw.wave : null
  const timer = sw.timer || {}, actor = sw.timerActor || null
  const live = s.wave && typeof s.wave.stage === 'string' ? s.wave : null
  if (!live && !(saved && saved.stage) && !actor) return null
  const d = WaveTimes.durations(saved), steps = WaveTimes.steps(d)
  // Two different pauses: the world (nobody connected, or the only player paused), and the wave alone while the world goes on.
  const worldFrozen = !gameOnline() || isPaused(), wavePaused = Boolean(live && live.paused), frozen = worldFrozen || wavePaused
  const now = Date.now()
  const advance = live ? waveClock.adv(now, { key: [live.stage, live.substage, live.progress, live.sinceLast, live.worldTime].join('|'), ageSec: live.ageSec }, frozen) : 0
  const stage = live ? live.stage : (saved && saved.stage) || 'None'
  const progress = typeof (live ? live.progress : saved && saved.progress) === 'number' ? (live ? live.progress : saved.progress) : null
  // The type said by the game itself; a cold wave has its own steps, and no time that could be counted down.
  if (stage !== 'None' && WaveTimes.isCold(live ? live.type : saved && saved.wave)) return coldModel({ live, d, stage, progress, worldFrozen, wavePaused, frozen, gs: s.gameSettings, timer })
  let loc = WaveTimes.locate(d, stage, live ? live.substage : null, progress) || WaveTimes.locate(d, 'None')
  const gs = s.gameSettings
  const wait = WaveTimes.wait(gs && gs.fireWaveFrequency, timer.currentWaitingDuration)
  const worldNow = live && typeof live.worldTime === 'number' ? live.worldTime + advance : null
  // The end of a cold wave is when the calm was seen; its save tells the end of its last stage only. A fire wave cannot end after the calm was seen.
  const over = live && live.pausedWave, seenCalm = live && typeof live.calmSince === 'number' ? live.calmSince : null
  const counted = over && !WaveTimes.isCold(over.type) ? WaveTimes.endOf(d, over) : null
  let ended = !over ? null : counted == null ? seenCalm : seenCalm == null ? counted : Math.min(counted, seenCalm)
  const told = actor && saved && WaveTimes.isCold(saved.wave) && actor.nextPhase !== 3 ? null : actor
  const plan = () => WaveTimes.schedule({ d, actor: told, saveWorld: sw.worldTime, worldNow, wait, ended, waiting: timer.bWaitingForNextWave === true, timerLeft: timer.nextWaveTimer })
  // The game is read every 10 s: in between, the place moves on here, step after step, with the time the world ran since the reading.
  // The strip never waits on a step that is over (the announcement after the calm, the fire after the announcement); the next reading
  // puts it back on the game. From the calm, only when the time of the announcement is known (timer of the game, or a confirmed wait).
  let taken = 0, held = false
  if (live) {
    const next = WaveTimes.follow(d, loc, advance, live.pausedOnce === true)
    if (next) {
      // The count reaches the calm before the game is read again. A wave that was paused, shortened or started by hand ends at another time
      // than the save says: its end is the one of this count, as it will be once the calm is read.
      if (next.loc.idx === 0 && live.pausedOnce && typeof live.worldTime === 'number') ended = live.worldTime + loc.toEnd
      loc = next.loc; held = next.held; taken = advance
    }
    else if (loc.idx === 0) {
      const sch = plan()
      // The schedule already counts the time the world ran since the reading (worldNow): not taken off a second time.
      if (sch && sch.announceIn <= 0 && (sch.kind === 'exact' || (sch.kind === 'estimated' && wait && wait.confirmed))) { loc = WaveTimes.at(d, -sch.announceIn); taken = advance }
    }
  }
  const idx = loc.idx, step = steps[idx]
  // Seconds left, as of now: the reading of the game minus what the world ran since (already counted when the place moved on).
  // Counted down smoothly while live.
  const left = (cd, key, v) => (v == null ? null : live ? cd.set(key, Math.max(0, v - (advance - taken)), now, frozen, wavePaused) : Math.max(0, v))
  const inStage = steps.filter(x => x.stage === step.stage)
  const m = { live: Boolean(live), frozen, worldFrozen, wavePaused, pausedOnce: Boolean(live && live.pausedOnce), held,
    // Seconds since the calm began, and since the last wave began, as of now (the bar of the calm).
    calmFor: worldNow == null || (ended ?? seenCalm) == null ? null : Math.max(0, worldNow - (ended ?? seenCalm)), sinceLast: live && typeof live.sinceLast === 'number' ? live.sinceLast + advance : null, idx, step, stage: step.stage, steps, d, wait, count: timer.numWaves, remaining: null, remainingPhase: null, toEnd: null, announce: null, next: null }
  if (idx > 0) {
    m.remaining = left(cdStep, step.id, loc.stepLeft)
    if (step.stage !== 'Growback' && inStage.length > 1) m.remainingPhase = left(cdPhase, step.stage, loc.stageLeft)
    m.toEnd = left(cdEnd, 'end', loc.toEnd)
    const after = WaveTimes.afterWave(m.toEnd, wait)
    if (after) m.next = { sec: after.arrivalIn, kind: 'estimated', live: Boolean(live) }
  } else {
    const sch = plan()
    if (sch) {
      const running = sch.kind !== 'save' && Boolean(live)
      const val = (cd, key, v) => (running ? cd.set(key + sch.kind, Math.max(0, v), now, frozen) : Math.max(0, v))
      if (sch.announceIn > 0) m.announce = { sec: val(cdAnnounce, 'announce', sch.announceIn), kind: sch.kind, live: running }
      m.next = { sec: val(cdNext, 'next', sch.arrivalIn), kind: sch.kind, live: running }
    }
  }
  return m
}
// A cold wave in progress: the stage and how far it is, as last read. Every time left stays unknown.
function coldModel({ live, d, stage, progress, worldFrozen, wavePaused, frozen, gs, timer }) {
  const steps = WaveTimes.coldSteps(), idx = Math.max(1, steps.findIndex(x => x.stage === stage))
  return { cold: true, live: Boolean(live), frozen, worldFrozen, wavePaused, pausedOnce: Boolean(live && live.pausedOnce), held: false, calmFor: null, sinceLast: null, idx, step: steps[idx], stage, steps, d,
    wait: WaveTimes.wait(gs && gs.fireWaveFrequency, timer.currentWaitingDuration), count: timer.numWaves, part: progress == null ? null : Math.min(1, Math.max(0, progress)),
    remaining: null, remainingPhase: null, toEnd: null, announce: null, next: null }
}
// A time left: ticks in the browser (data-end), static while the world is frozen. exact: no approximation sign.
function remainHtml(sec, frozen, exact = false) {
  const sign = ''
  if (sec <= 0) return `<b>${t('waveSoon')}</b>`
  return frozen ? `<b>${sign}${mmss(sec * 1000)}</b>` : `<b class="remain" data-end="${Date.now() + sec * 1000}" ${exact ? 'data-exact="1"' : ''}>${sign}${mmss(sec * 1000)}</b>`
}
// A duration to the second below one hour ("1 min 58 s"), for the strip.
function preciseDuration(sec) {
  const n = Math.round(sec)
  if (n < 60) return I18n.unit(n, 'second')
  return n % 60 ? `${I18n.unit(Math.floor(n / 60), 'minute')} ${I18n.unit(n % 60, 'second')}` : I18n.unit(n / 60, 'minute')
}
// ---- Fire wave band ---------------------------------------------------------------------------------------------
// Four segments gather the steps of wavetimes.js, their widths close to their durations (square root, at least 10 %, so that
// the announcement and the fire stay visible next to the calm). Night and regrowth share one segment, grey, that turns
// green from the start of the regrowth. The segment in progress is framed and filled with the real progress of its step.
const WAVE_SEGMENTS = [
  { k: 'calm', ids: ['calm'], name: () => t('phase_None') },
  { k: 'announce', ids: ['announce'], name: () => t('wave_announce') },
  { k: 'fire', ids: ['explosion', 'moving', 'fire', 'burnt', 'fading'], name: () => t('waveSegFire') },
  { k: 'night', ids: ['night', 'regrowth'], name: () => t('waveSegNight') },
]
// A cold wave: one segment a stage.
const WAVE_NAME = { coldAnnounce: 'wave_announce', coldMoving: 'waveColdMoving', coldFading: 'phase_Fadeout', coldLast: 'waveColdLast' }
const COLD_SEGMENTS = [WAVE_SEGMENTS[0], ...['coldAnnounce', 'coldMoving', 'coldFading', 'coldLast'].map(id => ({ k: id, ids: [id], name: () => t(WAVE_NAME[id]) }))]
const segmentsOf = m => (m.cold ? COLD_SEGMENTS : WAVE_SEGMENTS)
function segmentShares(m) {
  const w = segmentsOf(m).map(seg => Math.sqrt(Math.max(1, segmentTotal(m, seg))))
  let share = w.map(x => x / w.reduce((a, b) => a + b, 0))
  for (let i = 0; i < 3; i++) {
    const low = share.map(x => x < 0.1), fixed = low.filter(Boolean).length * 0.1, rest = share.reduce((a, x, k) => a + (low[k] ? 0 : x), 0)
    share = share.map((x, k) => (low[k] ? 0.1 : x * (1 - fixed) / rest))
  }
  return share.map(x => Math.round(x * 1000) / 10)
}
const WAVE_COLOR = { calm: 'var(--green)', announce: 'var(--orange)', explosion: 'var(--red)', moving: 'var(--red)', fire: 'var(--red)', burnt: 'var(--red)', fading: 'var(--red)', night: 'var(--grey)', regrowth: 'var(--green)',
  coldAnnounce: 'var(--cyan)', coldMoving: 'var(--blue)', coldFading: 'var(--indigo)', coldLast: 'var(--ice)' }
const SEG_COLOR = { calm: 'var(--green)', announce: 'var(--orange)', fire: 'var(--red)', night: 'var(--grey)', coldAnnounce: WAVE_COLOR.coldAnnounce, coldMoving: WAVE_COLOR.coldMoving, coldFading: WAVE_COLOR.coldFading, coldLast: WAVE_COLOR.coldLast }
// Total length of a segment in seconds (the calm one lasts from the end of the regrowth to the start of the warning).
function segmentTotal(m, seg) {
  if (seg.k === 'calm') return m.wait ? Math.max(0, m.wait.sec - m.d.pre) : 0
  return seg.ids.reduce((a, id) => a + (m.steps.find(x => x.id === id) || { dur: 0 }).dur, 0)
}
// Fill of a segment: {pct, tick} where tick lets the page keep the bar moving between two readings of the game.
function segmentFill(m, seg) {
  const now = Date.now(), idxs = seg.ids.map(id => m.steps.findIndex(x => x.id === id)), first = Math.min(...idxs), last = Math.max(...idxs)
  if (m.idx > last) return { pct: 100 }
  if (m.idx < first) return { pct: 0 }
  if (m.cold) return { pct: 100 * (m.part || 0) }
  if (seg.k === 'calm') {
    if (!m.next) return { pct: 0 }
    if (!m.announce) return { pct: 100 }
    const left = m.announce.sec, total = WaveTimes.calmLength(left, segmentTotal(m, seg), m.calmFor, m.sinceLast)
    if (!(total > 0)) return { pct: 0 }
    return { pct: 100 * (total - left) / total, tick: m.announce.live && !m.frozen && m.announce.sec > 0 ? { end: now + m.announce.sec * 1000, sd: total, base: 0, total } : null }
  }
  const total = segmentTotal(m, seg), base = idxs.filter(i => i < m.idx).reduce((a, i) => a + m.steps[i].dur, 0), sd = m.step.dur, left = m.remaining
  if (!(total > 0)) return { pct: 0 }
  const elapsed = left == null ? 0 : sd - Math.min(sd, left)
  return { pct: 100 * (base + elapsed) / total, tick: left > 0 && m.live && !m.frozen ? { end: now + left * 1000, sd, base, total } : null }
}
// The countdown boxes above the strip, by step.
function waveTimers(m) {
  if (m.cold) return m.part == null ? '' : `<div class="timer"><span>${t('waveProgress')}</span><b class="wpct">${I18n.pct(m.part)}</b></div>`
  const frozen = m.frozen || !m.live
  const KIND = { exact: 0, estimated: 1, save: 2 }
  const box = (label, sec, live, exact) => (sec == null ? '' : `<div class="timer"><span>${label}</span>${remainHtml(sec, frozen || !live, exact)}</div>`)
  const kinded = (keys, e) => (e ? box(t(keys[KIND[e.kind]]), e.sec, e.live, e.kind === 'exact') : '')
  const grow = m.d.moon + m.d.regrowStart + m.d.regrow
  const id = m.step.id
  if (id === 'calm') return kinded(['waveAnnounceIn', 'waveAnnounceIn', 'waveAnnounceFromSave'], m.announce) + kinded(['waveArrivalIn', 'waveArrivalIn', 'waveArrivalFromSave'], m.next && { ...m.next, sec: toFront(m, m.next.sec) })
  if (id === 'announce') return box(t('waveArrivalIn'), toFront(m, m.remainingPhase), m.live, m.live)
  if (['explosion', 'moving', 'fire', 'burnt', 'fading'].includes(id)) return box(t('waveFireEndsIn'), m.toEnd == null ? null : Math.max(0, m.toEnd - grow), m.live, m.live)
  const next = m.next ? box(t('waveNextIn'), m.next.sec, m.next.live, false) : ''
  return box(t(id === 'night' ? 'waveRegrowthIn' : 'waveResourcesIn'), m.remaining, m.live, m.live) + next
}
function waveSection(s, m) {
  const gs = s.gameSettings, step = m.step, tm = (s.savedWave && s.savedWave.timer) || {}, fixedFreq = gs && gs.fireWaveFrequency
  const shares = segmentShares(m)
  // Where the regrowth starts in the night segment, in % of that segment (the gradient starts there).
  const growAt = Math.round(1000 * m.d.moon / Math.max(1, m.d.moon + m.d.regrowStart + m.d.regrow)) / 10
  const segs = segmentsOf(m).map((seg, k) => {
    const f = segmentFill(m, seg), now = seg.ids.includes(step.id), pct = Math.round(f.pct * 10) / 10
    const tick = f.tick ? ` data-end="${f.tick.end}" data-sd="${f.tick.sd}" data-base="${f.tick.base}" data-total="${f.tick.total}"` : ''
    const grad = seg.k === 'night' ? ` data-grad="${growAt}" style="--gx:${growAt}%;background-size:${pct > 0 ? Math.round(10000 * 100 / pct) / 100 : 100}% 100%"` : ''
    return `<div class="seg k-${seg.k} ${now ? 'now' : ''}" style="flex:${shares[k]} 1 0"><i data-w="${pct}" data-c="${SEG_COLOR[seg.k]}"${tick}${grad}></i></div>`
  }).join('')
  const legend = segmentsOf(m).map((seg, k) => {
    const total = segmentTotal(m, seg), sub = seg.k === 'calm' ? (m.wait ? I18n.duration(m.wait.sec) : '') : total ? (m.cold ? tt('waveAbout', preciseDuration(total)) : preciseDuration(total)) : ''
    return `<div class="k-${seg.k} ${seg.ids.includes(step.id) ? 'now' : ''}" style="flex:${shares[k]} 1 0"><b>${seg.name()}</b>${esc(sub)}</div>`
  }).join('')
  const freq = fixedFreq
    ? `<span>${G('UICustomGame/Option_FireWaveFrequency_Name')} <b>${m.wait ? I18n.tRaw('waveFrequencyValue', settingValue(gs.fireWaveFrequency, 'Option_FireWaveFrequency_'), I18n.duration(m.wait.sec)) : settingValue(gs.fireWaveFrequency, 'Option_FireWaveFrequency_')}</b></span>`
    : tm.currentWaitingDuration ? `<span>${t('waveInterval')} <b>${esc(I18n.duration(tm.currentWaitingDuration))}</b></span>` : ''
  const exact = !m.cold && m.live && !m.frozen && !m.pausedOnce && (m.step.id === 'calm' ? m.next && m.next.kind === 'exact' : true)
  const notes = [m.live ? '' : t('waveFromSave'), m.wait && !m.wait.confirmed && m.next ? t('waveWaitUnconfirmed') : '', m.cold ? t('waveColdNote') : '', m.wavePaused ? t(m.cold ? 'wavePausedNoteCold' : 'wavePausedNote') : '', m.worldFrozen ? t('wavesFrozen') : ''].filter(Boolean).join(' ')
  // Two columns, as the footer: on the left the title with its sound button and the phase; on the right the countdowns, level with the title.
  const name = m.cold ? WAVE_NAME[step.id] : 'wave_' + step.id
  return `<div class="wavehead"><div class="wmain"><h2 id="wave-title">${m.cold ? `${t('blockWaveCold')}<small class="exp">${t('waveExperimental')}</small>` : t('blockWave')}<button class="ghost bell" data-act="sounds" aria-expanded="${S.ui.soundsOpen}" aria-controls="sounds">${t('waveBell')}</button></h2>
      <div class="wcur" data-c="${WAVE_COLOR[step.id]}">${t(name)}</div><div class="wdesc">${t('wave_d_' + step.id)}</div></div><div class="timers">${waveTimers(m)}</div></div>
    <div class="wbar" role="img" aria-label="${esc(tt(name))}">${segs}</div><div class="wleg" aria-hidden="true">${legend}</div>
    <div class="wavefoot">${freq}<span>${t('wavesSoFar')} <b>${I18n.nb(m.count ?? 0)}</b></span>${exact ? `<span>${t('waveMentionExact')}</span>` : ''}</div>${notes ? `<p class="note">${notes}</p>` : ''}${waveActions(s)}`
}
// Actions of the administrators on the wave, in a row at the foot of the band (wave-live.cjs). The buttons are always
// there: when the game would refuse, one is greyed (aria-disabled, so that it still takes the pointer and the focus) and its hover card
// says why. The server asks the game again before anything: this is only what the last reading allows.
const WAVE_PAUSABLE = ['PreWave', 'Moving', 'Fadeout', 'Growback']
const WAVE_NEAR_END = 0.97
// Name of a stage of the game, in the words of the band.
function stageName(stage, cold) {
  const id = cold ? { PreWave: 'coldAnnounce', Moving: 'coldMoving', Fadeout: 'coldFading', Growback: 'coldLast' }[stage] : null
  return tt(id ? WAVE_NAME[id] : { PreWave: 'wave_announce', Moving: 'phase_Moving', Fadeout: 'waveSegFire', Growback: 'waveSegNight' }[stage] || 'phase_None')
}
function waveActions(s) {
  if (!isAdmin() || SITE || !s.waveLive) return ''
  const w = s.wave, resume = Boolean(w && w.paused && w.inProgress), task = s.waveCalming, cold = Boolean(w && WaveTimes.isCold(w.type))
  const running = Boolean(w && w.inProgress === true && !w.paused && WAVE_PAUSABLE.includes(w.stage))
  const never = settingsLocked() ? tt('settingsLockedShort') : !gameOnline() ? tt('err_gameState') : isPaused() ? tt(pauseKind() === 'alone' ? 'pausedAlone' : 'pausedEmpty')
    : task && task.running ? tt('waveCalming', stageName(task.stage, cold)) : ''
  const start = w && w.inProgress === false && w.stage === 'None' && !w.paused ? '' : tt('waveStartWhen'), stage = running ? '' : tt('waveStageWhen')
  const btn = (action, label, why, tag = '') => `<button type="button" data-act="wave" data-arg="${action}" ${never || why ? `aria-disabled="true" ${tipAttrs(tt(label) + (tag ? ` (${tag})` : ''), never || why)}` : ''}>${t(label)}${tag ? `<small class="exp">${esc(tag)}</small>` : ''}</button>`
  const note = task && task.running ? tt('waveCalming', stageName(task.stage, cold)) : task && task.error && w && w.inProgress ? calmStopped(task.error) : ''
  return `<div class="wave-acts" role="group" aria-label="${esc(tt(cold ? 'blockWaveCold' : 'blockWave'))}">${btn('start-heat', 'waveStartHeat', start)}${btn('start-cold', 'waveStartCold', start, tt('waveExperimental'))}${
    btn(resume ? 'resume' : 'pause', resume ? 'waveResume' : 'wavePause', resume || running ? '' : tt('wavePauseWhen'))}${
    btn('next-stage', 'waveNextStage', stage || (w.progress >= WAVE_NEAR_END ? tt('err_waveStageEnding') : ''))}${btn('to-calm', 'waveToCalm', stage)}</div>${
    note ? `<p class="note wave-task${task.running ? ' on' : ''}" role="status">${esc(note)}</p>` : ''}`
}
const calmStopped = code => tt('waveCalmStopped', errorText(new ApiError(code, 409)))
// The return to calm goes on by itself on the server: the page says how it ended.
function calmEnded(before, after) {
  if (!isAdmin() || !before || !before.running || !after || after.running) return
  toast(after.error ? calmStopped(after.error) : tt('waveCalmDone'))
}
// What the answer of the game means: done, accepted without effect, or not read.
const WAVE_DONE = {
  pause: ['wavePauseDone', w => w.paused === true], resume: ['waveResumeDone', w => w.paused === false],
  'start-heat': ['waveStartDone', w => w.stage !== 'None'], 'start-cold': ['waveStartDone', w => w.stage !== 'None'],
  'next-stage': ['waveNextDone', () => true], 'to-calm': ['waveCalmStarted', () => true],
}
async function waveAction(action, speed) {
  const r = await api('/api/admin/wave', { method: 'POST', body: { action, ...(speed ? { speed } : {}) } }), [done, ok] = WAVE_DONE[action]
  if (S.status) S.status = { ...S.status, ...(r.wave ? { wave: r.wave } : {}), waveCalming: r.calming ?? null }
  toast(tt(!r.wave ? 'waveUnread' : ok(r.wave) ? done : 'waveSame'))
  live(() => { renderHeader(); if (S.view === 'server') renderServer() })
}
// What the person reads before each action: [title, texts].
function waveConfirm(action) {
  const w = S.status && S.status.wave, cold = Boolean(w && WaveTimes.isCold(w.type)), stage = stageName(w && w.stage, cold)
  return {
    pause: ['wavePause', t('wavePauseText'), t(cold ? 'wavePauseTriedCold' : 'wavePauseTried')],
    'start-heat': ['waveStartHeat', t('waveStartHeatText'), t('waveStartPlayers'), t('waveStartCount')],
    'start-cold': ['waveStartCold', t('waveStartColdText'), t('waveStartColdTimes'), t('waveStartPlayers'), t('waveStartCount')],
    'next-stage': ['waveNextStage', t('waveNextText', stage), t('waveNextPlayers')],
    'to-calm': ['waveToCalm', t('waveToCalmText'), t('waveNextPlayers')],
  }[action]
}
// The two ways of shortening a stage (wave-live.cjs), each with its own button. The main one, last, is the smooth one.
const WAVE_SPEEDS = [['smooth', 'waveSmooth', 'waveSmoothText'], ['fast', 'waveFast', 'waveFastText']]
function askWave(b) {
  // A tap or Enter on the greyed button shows its hover card too.
  if (b.getAttribute('aria-disabled') === 'true') { tipShow(b); return }
  if (lockedGuard()) return
  const action = b.dataset.arg
  if (action === 'resume') { waveAction('resume').catch(err => toast(errorText(err))); return }
  const [label, first, ...rest] = waveConfirm(action), title = tt(label) + (action === 'start-cold' ? ` (${tt('waveExperimental')})` : '')
  const speeds = action === 'next-stage' || action === 'to-calm' ? WAVE_SPEEDS : []
  modal(title, `<p>${first}</p>${speeds.map(([id, name, text]) => `<p><b>${t(name)}</b><br><span id="wave-${id}">${t(text)}</span></p>`).join('')}${rest.map(x => `<p class="note">${x}</p>`).join('')}`, [{ label: tt('cancel'), kind: 'ghost' },
    ...(speeds.length ? [...speeds].reverse().map(([id, name]) => ({ label: tt(name), kind: 'caution', describedBy: 'wave-' + id, run: () => waveAction(action, id) })) : [{ label: tt(label), kind: 'caution', run: () => waveAction(action) }])])
}
// The band is painted again only when its shape changes (step, texts, frozen or not). Otherwise only its times move (data-end and the
// fills), in place: a status event every 5 s never restarts the fill nor stops the countdown for a moment.
const waveShape = html => html.replace(/ data-(?:end|w|sd|base|total)="[^"]*"/g, '').replace(/background-size:[^;"]*/g, '').replace(/(<b class="(?:remain|wpct)"[^>]*>)[^<]*/g, '$1')
function paintWave(el, html) {
  const shape = waveShape(html)
  if (el._shape === shape && el.firstElementChild) {
    const tpl = document.createElement('div'); tpl.innerHTML = html
    const sel = '[data-end], [data-w], .wpct', a = [...el.querySelectorAll(sel)], b = [...tpl.querySelectorAll(sel)]
    if (a.length === b.length) {
      b.forEach((n, i) => {
        for (const k of ['end', 'sd', 'base', 'total', 'w']) { if (n.dataset[k] != null) a[i].dataset[k] = n.dataset[k]; else delete a[i].dataset[k] }
        if (n.classList.contains('wpct') && a[i].textContent !== n.textContent) a[i].textContent = n.textContent
        if (a[i].dataset.w != null && a[i].dataset.end == null) setFill(a[i], Number(a[i].dataset.w) || 0)
      })
      tickWave(Date.now())
      return
    }
  }
  el._shape = shape
  setHtml(el, html)
  // The button under an open hover card may have been replaced.
  if ($('#tip')?._el?.isConnected === false) tipHide()
  el.querySelectorAll('.seg i').forEach(i => setFill(i, Number(i.dataset.w) || 0))
  tickWave(Date.now())
}
// The model is computed once per paint (header and band share it): its countdowns hold state.
let waveCache = { at: 0, src: null, m: null }
function curWave() {
  const now = Date.now()
  if (waveCache.src === S.status && now - waveCache.at < 300) return waveCache.m
  const m = S.status ? guarded(() => waveModel(S.status), null) : null
  waveCache = { at: now, src: S.status, m }
  return m
}

// ---- Sound alerts ------------------------------------------------------------------------------------------------
// The times (absolute, ms) of the next events come from the countdowns of the wave band; nothing is kept while the world is frozen.
// An event sounds once: at its time, up to 90 s late (a hidden tab ticks slowly), never again within 15 minutes (kept in this tab's session).
const ALERT_WINDOW = 90000, ALERT_ONCE = 15 * 60000
function collectAlertTimes(m) {
  // After a pause of the wave, the explosion is told by the game, not by the count (WaveTimes.follow).
  if (m && m.live && m.idx < 2) S.arrivalAwaited = m.idx === 1 && m.pausedOnce
  if (m && m.live && m.idx === 1 && m.cold) S.arrivalAwaited = true
  if (!m || m.frozen || !m.live) { S.alertTimes = {}; return }
  const now = Date.now(), keep = {}
  for (const [k, v] of Object.entries(S.alertTimes || {})) if (v > now - 2 * ALERT_WINDOW) keep[k] = v
  const set = (k, sec) => { if (typeof sec === 'number' && Number.isFinite(sec)) keep[k] = now + sec * 1000 }
  if (m.idx === 0) { if (m.announce && m.announce.live) set('announce', m.announce.sec); if (m.next && m.next.live) set('arrival', toFront(m, m.next.sec)) }
  else { if (S.arrivalAwaited) { delete keep.arrival; if (m.idx > 1) { set('arrival', 0); S.arrivalAwaited = false } } else if (m.idx === 1) set('arrival', toFront(m, m.remainingPhase)); set('regrown', m.toEnd)
    // A wave started by an administrator during the calm: the announcement that was waited for is not this one.
    if (keep.announce > now + ALERT_WINDOW) delete keep.announce
    if (m.cold) delete keep.regrown }
  S.alertTimes = keep
}
const alertFired = ev => { try { return Number(sessionStorage.getItem('sr.alert.' + ev) || 0) } catch { return 0 } }
const alertMark = (ev, at) => { try { sessionStorage.setItem('sr.alert.' + ev, String(at)) } catch { /* private mode */ } }
function alertTick(now) {
  if (!S.user || !S.alertTimes) return
  const a = Alerts.get(), T = S.alertTimes
  if (!a.on) return
  const due = []
  if (a.before && T.announce) { const t0 = T.announce - a.beforeMin * 60000; if (now >= t0 && now < t0 + ALERT_WINDOW) due.push('before') }
  for (const ev of ['announce', 'arrival', 'regrown']) if (a[ev] && T[ev] && now >= T[ev] && now < T[ev] + ALERT_WINDOW) due.push(ev)
  const fresh = due.filter(ev => now - alertFired(ev) > ALERT_ONCE)
  if (!fresh.length) return
  for (const ev of fresh) alertMark(ev, now)
  Alerts.play()
  toast(tt('alert_' + fresh[fresh.length - 1], a.beforeMin))
  paintSoundLock()
}
function soundsHtml() {
  const a = Alerts.get()
  const chk = (k, label) => `<label><input type="checkbox" data-snd="${k}" ${a[k] ? 'checked' : ''}> ${label}</label>`
  const sel = (k, opts, label, id = '') => `<select ${id ? `id="${id}"` : ''} data-snd="${k}" aria-label="${esc(label)}">${opts.map(([v, text]) => `<option value="${esc(v)}" ${String(a[k]) === String(v) ? 'selected' : ''}>${esc(text)}</option>`).join('')}</select>`
  const test = type => `<button data-act="soundtest" data-arg="${type}">${t('soundsTest')}</button>`
  return `<h3>${t('soundsTitle')}</h3>
    <div class="opt">${chk('on', t('soundsOn'))}<span class="note">${t('soundsNote')}</span></div>
    <div class="opt">${chk('before', t('soundsBefore'))}${sel('beforeMin', Alerts.BEFORE.map(m => [m, I18n.unit(m, 'minute')]), tt('soundsBefore'))}<span class="note">${t('soundsBeforeNote')}</span></div>
    <div class="opt">${chk('announce', t('soundsAnnounce'))}</div>
    <div class="opt">${chk('arrival', t('soundsArrival'))}</div>
    <div class="opt">${chk('regrown', t('soundsRegrown'))}</div>
    <div class="opt"><label for="snd-kind">${t('soundsKind')}</label>${sel('kind', [['beep', tt('soundBeep')], ['bell', tt('soundBell')], ['siren', tt('soundSiren')]], tt('soundsKind'), 'snd-kind')}${test('wave')}</div>
    <h4>${t('soundsGameTitle')}</h4>
    ${['baseAttack', 'reactor', 'geoscanner'].map(k => `<div class="opt">${chk(k, t({ baseAttack: 'soundsBaseAttack', reactor: 'soundsReactor', geoscanner: 'soundsGeoscanner' }[k]))}${test(k)}</div>`).join('')}
    <p class="note">${t('soundsBaseAttackNote')}</p>
    <div class="opt"><label for="snd-vol">${t('soundsVolume')}</label><input id="snd-vol" type="range" min="0" max="100" step="5" value="${a.vol}" data-snd="vol"></div>
    <h4>${t('eventsTitle')}</h4>
    <div class="opt">${chk('glow', t('eventsGlow'))}<span class="note">${t('eventsGlowNote')}</span></div>
    <p class="note sounds-lock" role="status" hidden>${t('soundsLocked')}</p>`
}
function paintSounds() {
  const n = $('#sounds')
  if (!n) return
  n.innerHTML = soundsHtml(); n.dataset.lang = I18n.lang
  paintSoundLock()
}
// Browsers keep the sound blocked until the person acts on the page: the note says so while alerts are on but the sound is still blocked.
function paintSoundLock() {
  const n = $('#sounds .sounds-lock')
  if (n) n.hidden = !(Alerts.get().on && Alerts.state() !== 'running')
}
function soundSet(el) {
  Alerts.set(el.dataset.snd, el.type === 'checkbox' ? el.checked : el.value)
  if (el.dataset.snd === 'on' && el.checked) Alerts.unlock()
  paintSoundLock()
}
const unlockAudio = () => { if (Alerts.get().on && Alerts.state() !== 'running') { Alerts.unlock(); paintSoundLock() } }
document.addEventListener('pointerdown', unlockAudio, true)
document.addEventListener('keydown', unlockAudio, true)

// ---- Server view: band of the state, wave band, columns of cards ---------------------------------------------------------
const secsText = sec => { const s = Math.max(0, Math.round(sec)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h ? (m ? `${I18n.unit(h, 'hour')} ${I18n.unit(m, 'minute')}` : I18n.unit(h, 'hour')) : m ? I18n.unit(m, 'minute') : I18n.unit(s, 'second') }
function dayLabel(iso) {
  const d = new Date(iso), now = new Date(), day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(now) - day(d)) / 86400000)
  if (diff <= 0) return I18n.time(d)
  if (diff === 1) return new Intl.RelativeTimeFormat(I18n.lang, { numeric: 'auto' }).format(-1, 'day')
  return new Intl.DateTimeFormat(I18n.lang, { day: 'numeric', month: 'short' }).format(d)
}
// Small gear of the interface (drawn for the project), shown instead of a text link when there is not enough room.
const GEAR = '<svg class="gear" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M13.50 6.95 L15.34 7.07 L15.34 8.93 L13.50 9.05 L12.63 11.15 L13.85 12.54 L12.54 13.85 L11.15 12.63 L9.05 13.50 L8.93 15.34 L7.07 15.34 L6.95 13.50 L4.85 12.63 L3.46 13.85 L2.15 12.54 L3.37 11.15 L2.50 9.05 L0.66 8.93 L0.66 7.07 L2.50 6.95 L3.37 4.85 L2.15 3.46 L3.46 2.15 L4.85 3.37 L6.95 2.50 L7.07 0.66 L8.93 0.66 L9.05 2.50 L11.15 3.37 L12.54 2.15 L13.85 3.46 L12.63 4.85 Z M8 5.6 A2.4 2.4 0 1 0 8 10.4 A2.4 2.4 0 1 0 8 5.6 Z"/></svg>'
// A value followed by a link: the link shows as a gear when the full value and the link text do not fit together. Both widths are
// measured at their natural size (scrollWidth, label width), so the choice never flips back and forth.
function fitLinkTiles() {
  for (const b of document.querySelectorAll('.tile b.with-link')) {
    const name = b.querySelector('.tile-name'), btn = b.querySelector('.linkbtn'), lbl = btn && btn.querySelector('.lbl')
    if (!name || !lbl) continue
    b.classList.remove('compact')
    const need = name.scrollWidth + 8 + lbl.getBoundingClientRect().width
    b.classList.toggle('compact', need > b.clientWidth + .5)
  }
}
const tile = (label, value, cls = '') => `<div class="tile"><span title="${esc(String(label).replace(/<[^>]*>/g, ''))}">${label}</span><b class="${cls}">${value}</b></div>`
// The password to join: "Required" and a button that asks the server for it; shown here only, hidden again after a minute.
function joinPasswordHtml(required) {
  if (!required) return t('v_none')
  const pw = S.ui.pw
  if (pw && pw.state === 'shown') return `${copyButton('pw', pw.value)} <button type="button" class="linkbtn" data-act="hidepw">${t('pwHide')}</button>`
  if (pw && pw.state === 'na') return `${t('v_required')} <small>${t('pwUnavailable')}</small> <button type="button" class="linkbtn" data-act="hidepw">${t('pwHide')}</button>`
  return `${t('v_required')} <button type="button" class="linkbtn" data-act="showpw" ${pw ? 'disabled' : ''}>${t('pwShow')}</button>`
}
async function showJoinPassword() {
  if (S.ui.pw) return
  S.ui.pw = { state: 'loading' }; renderServer()
  try {
    const r = await api('/api/join-password')
    S.ui.pw = r && r.available === true && typeof r.value === 'string' ? { state: 'shown', value: r.value } : { state: 'na' }
  } catch (e) { S.ui.pw = null; renderServer(); throw e }
  clearTimeout(S.ui.pwTimer); S.ui.pwTimer = setTimeout(hideJoinPassword, 60000)
  renderServer()
}
function hideJoinPassword() { clearTimeout(S.ui.pwTimer); S.ui.pw = null; if (S.user) renderServer() }
function memoryText(m) {
  if (!m || typeof m.usedBytes !== 'number') return ''
  return typeof m.limitBytes === 'number' ? `${esc(I18n.size(m.usedBytes))} <small>/ ${esc(I18n.size(m.limitBytes))}</small>` : esc(I18n.size(m.usedBytes))
}
function stateActions(g) {
  const st = g.state, lock = settingsLocked(), stopped = st === 'stopped' || st === 'crashed' || st === 'error', moving = st === 'stopping'
  const btn = (id, label, cls, disabled) => `<button class="act ${cls}" data-act="game" data-arg="${id}" ${disabled || lock ? 'disabled' : ''}>${label}</button>`
  const log = `<button class="act" data-act="openlog" aria-haspopup="dialog" title="${esc(tt('blockLog'))}">${t('actLog')}</button>`
  return `<div class="actions"><div class="agrid">${btn('save', t('actSave'), '', st !== 'online')}${log}${stopped ? btn('start', t('startGame'), 'primary', false) : btn('restart', t('restartGame'), 'caution', moving)}${btn('stop', t('stopGame'), 'caution', stopped || moving)}<button class="act rs-open" data-act="restarts" aria-haspopup="dialog">${t('rsChange')}</button></div>${lock ? `<p class="note">${t('settingsLockedNote')}</p>` : ''}</div>`
}
function stateBand(s) {
  const g = s.game || {}, p = stateParts(), since = secondsSince(g.since)
  const gv = s.gameVersion, saved = gv && typeof gv === 'object' ? [gv.major, gv.minor, gv.pATCH ?? gv.patch].filter(v => v !== undefined).join('.') : gv
  const version = g.version || saved || ''
  const sub2 = ''
  // The name shortens itself (full name on hover); the "Settings" link stays visible beside it, whatever the width.
  // When both do not fit, the link becomes a small gear (fitLinkTiles), "Settings" on hover.
  const tiles = [tile(t('world'), `<span class="tile-name" title="${esc(g.world || '')}">${esc(g.world || '—')}</span>${s.gameSettings ? `<button type="button" class="linkbtn" data-act="gamesettings" aria-haspopup="dialog" aria-label="${esc(tt('tileWorldSettings'))}" title="${esc(tt('tileWorldSettings'))}"><span class="lbl">${t('tileWorldSettings')}</span>${GEAR}</button>` : ''}`, 'with-link')]
  if (g.address) tiles.push(tile(t('tileAddress'), copyButton('addr', g.address)))
  if (typeof g.passwordRequired === 'boolean') tiles.push(tile(t('tilePassword'), joinPasswordHtml(g.passwordRequired), 'wrap'))
  tiles.push(tile(t('gameVersion'), `${esc(version || '—')}${g.build ? ` <small>${t('buildN', g.build)}</small>` : ''}`))
  const at = s.lastSaveAt
  const auto = isAdmin() && S.admin.saved ? S.admin.saved.server.autosave : null
  const autoText = auto == null ? '' : auto === 'off' ? tt('v_off') : I18n.unit(Number(auto), 'minute')
  tiles.push(tile(t('lastSave'), at ? `<span title="${esc(autoText ? tt('autosave') + ' · ' + autoText : '')}">${esc(dayLabel(at) === I18n.time(at) ? I18n.time(at) : I18n.dateTime(at))} <small class="ago" data-at="${esc(at)}">${esc(agoText(at))}</small></span>` : '—'))
  // Eight tiles on four columns (then two, then one), never a hole: the time in this state and the players connected now take the
  // fourth column (they left the state zone); the last one is the memory of the game for an administrator, else the known players.
  const up = since != null && g.state !== 'unknown' ? tile(t(g.state === 'online' ? 'tileUptime' : 'tileStateFor'), esc(I18n.duration(since))) : null
  tiles.splice(3, 0, up || tile(t('tileUptime'), '—'))
  tiles.push(tile(t('tilePlayersNow'), g.state === 'online' && !settingsPhase() ? `${I18n.nb(playerCount())}${isPaused() && playerCount() ? ` <small>· ${t('state_paused')}</small>` : ''}` : '—'))
  const last = isAdmin() && memoryText(g.memory) ? tile(t('tileMemory'), memoryText(g.memory)) : Array.isArray(s.ranking) ? tile(t('tileKnownPlayers'), I18n.nb(s.ranking.length)) : null
  if (last) tiles.push(last)
  const steps = isAdmin() && settingsPhase() === 'entering' ? settingsStepsHtml(g) : ''
  return `<article class="block sband" aria-label="${esc(tt('blockStatus'))}">
    <div class="hero ${p.tone}"><span class="pulse"><i></i></span><div class="hero-t"><div class="hbig">${esc(p.title)}</div>${p.lead ? `<div class="hlead">${esc(p.lead)}</div>` : ''}<div class="hsub">${esc(p.detail)}</div>${p.extra.join('')}${Restarts.bandHtml()}${sub2 ? `<div class="hsub2">${sub2}</div>` : ''}</div></div>
    ${steps || `<div class="tiles">${tiles.join('')}</div>`}${isAdmin() ? stateActions(g) : ''}</article>`
}
// Passage to the settings mode, step by step (from the state of the game): save and stop the world, start the game on its start map,
// then the settings band replaces this one.
function settingsStepsHtml(g) {
  const st = g.state, steps = [['cfgStepSave', ['online', 'stopping']], ['cfgStepStart', ['stopped', 'starting', 'loading', 'waiting', 'prep', 'unknown']], ['cfgStepReady', ['settings']]]
  let cur = steps.findIndex(([, states]) => states.includes(st)); if (cur < 0) cur = 1
  return `<ol class="cfg-steps" aria-label="${esc(tt('state_settingsEntering'))}">${steps.map(([key], i) => `<li class="${i < cur ? 'done' : i === cur ? 'now' : ''}"><span aria-hidden="true">${i < cur ? '✓' : i + 1}</span>${t(key)}</li>`).join('')}</ol>`
}

// Cards. Their order is the order of reading; the column placement is computed by layoutCards().
const CARD_ORDER = ['world', 'corp', 'me', 'players', 'rank', 'hist']
const ELASTIC_MIN = 150, CARD_GAP = 18
const ico = n => `<img class="wicon" src="/assets/icons/${n}.png" width="20" height="20" alt="" loading="lazy">`
const wrow = (icon, label, value, cls) => row(`<span class="wl">${ico(icon)}${label}</span>`, value, cls)
// ---- My character: skills, L.E.M. (personal upgrades), gauges, effects, inventory ---------------------------------------------------
// The L.E.M. data (skill, tier and icon of each upgrade, read live in the game) and the item names: web/assets/data, read once.
const SKILLS = ['Movement', 'Combat', 'Survival']
const skillName = k => G(`Cr_NotificationsHud/${k}SkillNotification`)
const skillIcon = k => `/assets/items/sr_skill${String(k).toLowerCase()}_icon-64.png`
const refData = {}
function loadRef(name) {
  if (!refData[name]) refData[name] = fetch(`/assets/data/${name}.json`, { credentials: 'same-origin' }).then(r => (r.ok ? r.json() : null)).catch(() => null)
  return refData[name]
}
let lemIndex = null
async function ensureLems() {
  if (lemIndex) return lemIndex
  const d = await loadRef('lems')
  lemIndex = new Map(((d && d.lems) || []).map(l => [l.id, l]))
  return lemIndex
}
let itemIndex = null
async function ensureItems() {
  if (itemIndex) return itemIndex
  const d = await loadRef('items')
  const list = Array.isArray(d) ? d : (d && (d.items || Object.values(d))) || []
  itemIndex = new Map(list.filter(x => x && x.id).map(x => [String(x.id).replace(/_C$/, ''), x]))
  return itemIndex
}
const ROMAN = ['', 'I', 'II', 'III']
// Hover card of the interface (never the browser tooltip): data-tip (title), data-tip-text (description), data-tip-meta (small line).
const tipAttrs = (title, text = '', meta = '', icon = '') => `data-tip="${esc(title)}"${text ? ` data-tip-text="${esc(text)}"` : ''}${meta ? ` data-tip-meta="${esc(meta)}"` : ''}${icon ? ` data-tip-icon="${esc(icon)}"` : ''} aria-label="${esc([title, text, meta].filter(Boolean).join(', '))}" tabindex="0"`
function lemTip(l, id) {
  if (!l) return tipAttrs(id)
  return tipAttrs(loc(l.name) || id, loc(l.description), l.skill ? `${skillName(l.skill)} · ${ROMAN[l.tier] || l.tier}` : '', l.icon || '')
}
// What an item does (short effect of the game when it has one, else its description), for the hover card.
const itemWhat = it => (it ? loc(it.effect) || loc(it.description) : '')
function lemCell(item) {
  if (!item) return `<span class="lem-cell empty" ${tipAttrs(tt('lemEmpty'))}></span>`
  const l = lemIndex && lemIndex.get(item.id)
  return `<span class="lem-cell t${(l && l.tier) || 1}" ${lemTip(l, item.id)}>${l && l.icon ? `<img src="${esc(l.icon)}" width="34" height="34" alt="">` : '<i>?</i>'}<b>${ROMAN[(l && l.tier) || 1]}</b></span>`
}
function lemGrid(lem) {
  const cols = (lem && lem.columns) || 3, rows = (lem && lem.rows) || 3, at = new Map(((lem && lem.items) || []).map(i => [i.r * cols + i.c, i]))
  return `<div class="lem-grid" style="grid-template-columns:repeat(${cols},44px)">${Array.from({ length: cols * rows }, (_, k) => lemCell(at.get(k))).join('')}</div>`
}
let progData = null
function ensureProgression() { if (!progData) loadRef('progression').then(d => { if (d && !progData) { progData = d; renderServer() } }); return progData }
// The levels of the running game come from the server module. Without it they are those of the last save, said beside gauges that are live.
function skillsNote(connected) {
  const at = S.status?.lastSaveAt
  return connected && at ? `<p class="note">${t('skillsFromSave', dayLabel(at) === I18n.time(at) ? I18n.time(at) : I18n.dateTime(at))}</p>` : ''
}
// Card "My progress": a compact line per skill, the same data as the window (level, experience of the level, the 3 L.E.M. slots).
function skillLinesHtml(me) {
  const by = new Map((me.skills || []).map(k => [k.skill, k]))
  if (!by.size) return ''
  if (me.lem && !lemIndex) ensureLems().then(() => renderServer())
  const prog = ensureProgression(), items = (me.lem && me.lem.items) || []
  return `<div class="sk-lines">${SKILLS.map((k, row) => {
    const sk = by.get(k)
    if (!sk) return ''
    const p = prog && prog.skills && prog.skills[k], need = p && p.xpToReach ? p.xpToReach[String(sk.level + 1)] : null, xp = Number(sk.experience) || 0
    const slots = ((p && p.lemSlots) || []).map((lv, c) => {
      const it = items.find(i => i.r === row && i.c === c), l = it && lemIndex && lemIndex.get(it.id)
      if (it) return `<span class="sl on" ${lemTip(l, it.id)}>${l && l.icon ? `<img src="${esc(l.icon)}" width="20" height="20" alt="">` : ''}</span>`
      return sk.level >= lv ? `<span class="sl free" ${tipAttrs(tt('lemEmpty'))}></span>` : `<span class="sl lock" ${tipAttrs(tt('lemLocked', lv))}>${I18n.nb(lv)}</span>`
    }).join('')
    return `<div class="sk-line k-${k.toLowerCase()}" ${tipAttrs(skillName(k), need ? `${I18n.nb(Math.floor(xp))} / ${I18n.nb(need)} ${tt('xpUnit')}` : tt('skillMax'))}><img src="${skillIcon(k)}" width="24" height="24" alt=""><span class="nm">${skillName(k)}</span><b>${I18n.nb(sk.level)}</b><span class="sk-bar"><i style="width:${need ? Math.min(100, 100 * xp / need) : 100}%"></i></span><span class="sls">${slots}</span></div>`
  }).join('')}</div>${skillsNote(S.characterLive && !S.characterLive.skills)}`
}
function skillsHtml(skills, connected) {
  const by = new Map((skills || []).map(k => [k.skill, k.level]))
  if (!by.size) return ''
  return `<div class="skills3">${SKILLS.filter(k => by.has(k)).map(k => `<div class="sk"><img src="${skillIcon(k)}" width="28" height="28" alt=""><span>${skillName(k)}</span><b>${I18n.nb(by.get(k))}</b></div>`).join('')}</div>${skillsNote(connected)}`
}
function lemStripHtml(lem) {
  if (!lem || !Array.isArray(lem.items)) return ''
  if (!lemIndex) ensureLems().then(() => renderServer())
  const total = (lem.columns || 3) * (lem.rows || 3)
  return `<div class="lem-strip"><span class="lem-label">${t('lemTitle')} <small>${t('lemCount', lem.items.length, total)}</small></span><div class="lem-row">${lem.items.map(lemCell).join('') || `<small class="note">${t('lemNone')}</small>`}</div></div>`
}
// The four lasting gauges, in the order of the game; the passing states (toxicity, infection, radiation, heat) only while active.
const VIT_ORDER = ['shield', 'health', 'calories', 'hydration']
const VIT_EXTRA = ['energy']
const VIT_PASSING = ['toxicity', 'radiation', 'drain', 'corrosion', 'infection', 'heat']
const VIT_COLOR = { health: 'var(--red)', shield: 'var(--blue)', energy: 'var(--yellow)', hydration: 'var(--cyan)', calories: 'var(--orange)', toxicity: 'var(--violet)', infection: 'var(--violet)', radiation: 'var(--amber)', heat: 'var(--red)', drain: 'var(--cyan)', corrosion: '#ff72bc' }
const vitalName = k => k === 'drain' ? G('HUDCommon/DrainBarText') : k === 'corrosion' ? G('HUDCommon/CorrosionBarText') : t('vit_' + k)
const activeVitals = vitals => VIT_PASSING.filter(k => vitals?.[k]?.[0] > 0)
function characterView() {
  const saved = S.me, fresh = S.characterLive
  if (!fresh) return saved
  const vitals = { ...saved?.vitals }
  // A maximum of null is one the server knows to be wrong at this moment (effects.cjs): never filled with the one of the save.
  for (const [k, [value, max]] of Object.entries(fresh.vitals || {})) vitals[k] = [value, max === undefined ? saved?.vitals?.[k]?.[1] : max]
  return { name: S.user?.name, ...saved, ...fresh, vitals }
}
// Gauges that are at rest (toxicity, infection, radiation and heat at 0) are not shown.
// number: the connected player whose gauges the administrator can change (gaugeAct), or 0.
// A gauge, with its little button when it can be put to its maximum (ingame.js).
function gaugeLine(k, v, number, who) {
  const full = InGame.gaugeButton(who, k, v[0], v[1]), line = vitalHtml(k, v, number)
  return full ? `<div class="vit-w">${line}${full}</div>` : line
}
function vitalsHtml(v, number = 0, who = null) {
  return [...[...VIT_ORDER, ...VIT_EXTRA].filter(k => v?.[k]), ...activeVitals(v)].map(k => gaugeLine(k, v[k], number, who)).join('') + (number ? toxicityEntry(v, number) + maxNotes(number) + `<p class="note">${t('vitalsLiveHint')}</p>` : '')
}
const maxText = max => I18n.nb(Math.round(max))
function vitalHtml(k, [cur, max], number = 0) {
  const value = VIT_PASSING.includes(k) ? cur < 0.001 ? '‹ ' + I18n.nb(0.001) : I18n.nb(cur) : I18n.nb(Math.round(cur))
  const act = gaugeAct(number, k, cur)
  return `<div class="vit${act ? ' can' : ''}" ${act && `${act} aria-label="${esc(`${vitalName(k)} ${value}${max > 0 ? ' / ' + maxText(max) : ''}`)}"`}><span>${vitalName(k)}</span><span class="g${max > 0 ? '' : ' none'}">${max > 0 ? `<i style="width:${Math.max(0, Math.min(100, 100 * cur / max))}%;background:${VIT_COLOR[k]}"></i>` : ''}</span><b>${value}${max > 0 ? ` <small>/ ${maxText(max)}</small>` : ''}</b></div>`
}
// ---- Active effects (live/effects.cjs): the list, the pictures and the names come from assets/data/effects.json. Read in
// the running game they have an end (until, worked out here, null without end); those of the save have the time left then (left).
let fxIndex = null, fxAsked = false
async function ensureEffects() {
  const [d] = await Promise.all([loadRef('effects'), ensureItems()])
  return fxIndex ||= new Map((d?.effects || []).map(e => [e.id, e]))
}
// Each reading gives the seconds left: the end already known is kept while it agrees, so that the page is not drawn again for nothing.
const fxEnds = new Map()
function withEnds(who, data) {
  if (!data?.effects) return data
  return { ...data, effects: data.effects.map(e => {
    if ('until' in e) return e
    const key = who + ':' + e.id, until = e.left === null ? null : Date.now() + e.left * 1000, old = fxEnds.get(key)
    const end = until !== null && old && Math.abs(old - until) < 2500 ? old : until
    fxEnds.set(key, end)
    return { id: e.id, until: end }
  }) }
}
function fxOf(id) {
  const e = fxIndex?.get(id), item = e ? itemIndex?.get(e.item) : itemIndex?.get(id) || itemIndex?.get(String(id).replace(/^GE_/, 'I_'))
  return { name: (e?.name ? tt(e.name) : loc(item?.name)) || String(id).replace(/^GE_/, '').replace(/([a-z])([A-Z])/g, '$1 $2'), text: e?.text ? tt(e.text) : itemWhat(e?.textOf ? itemIndex?.get(e.textOf) : item), icon: (e ? e.icon : item?.icon) || '' }
}
// An effect whose picture is not there yet has its first letter, as an item without icon.
const fxIcon = (fx, size) => (fx.icon ? `<img src="${esc(fx.icon)}" width="${size}" height="${size}" alt="">` : `<i class="fx-none" aria-hidden="true">${esc([...fx.name][0] || '?')}</i>`)
function fxClock(until) {
  const s = Math.max(0, Math.round((until - Date.now()) / 1000)), two = n => String(n).padStart(2, '0'), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`
}
// number: the connected player whose effects the administrator can change, or 0. small: a line of icons, under the small gauges.
function effectsHtml(list, number = 0, small = false) {
  if (!fxIndex && !fxAsked) { fxAsked = true; ensureEffects().then(() => { renderServer(); paintPerson() }) }
  const one = e => {
    const fx = fxOf(e.id), live = 'until' in e, can = live && number
    const time = !live ? esc(I18n.duration(e.left)) : e.until === null ? (small ? '∞' : t('fxEndless')) : fxClock(e.until)
    const act = can ? `role="button" aria-haspopup="menu" data-act="fxmenu" data-arg="${number}:${esc(e.id)}"` : ''
    const left = live && e.until === null ? tt('fxEndless') : tt('effectLeft', I18n.duration(live ? Math.max(0, (e.until - Date.now()) / 1000) : e.left))
    return `<span class="fx-b${can ? ' can' : ''}" ${act} ${tipAttrs(fx.name, fx.text, left, fx.icon)}>${fxIcon(fx, small ? 20 : 28)}${small ? '' : `<b>${esc(fx.name)}</b>`}<small ${live && e.until !== null ? `data-fx-until="${e.until}"` : ''}>${time}</small></span>`
  }
  const add = number ? `<span class="vit-more" role="button" tabindex="0" aria-haspopup="dialog" data-act="fxadd" data-arg="${number}">${t('fxAdd')}</span>` : ''
  if (small) return list?.length || add ? `<span class="fx-line">${(list || []).map(one).join('')}${add}</span>` : ''
  return `<h4>${t('effectsTitle')}</h4>${list?.length ? `<ul class="fx">${list.map(e => `<li>${one(e)}</li>`).join('')}</ul>` : `<p class="note">${t('effectsNone')}</p>`}${add}${number && list?.length ? `<p class="note">${t('fxHint')}</p>` : ''}`
}
function tickEffects() {
  // The time of the world stops with the pause of the game.
  if (!isPaused()) document.querySelectorAll('[data-fx-until]').forEach(e => { e.textContent = fxClock(Number(e.dataset.fxUntil)) })
}
// The passing states that are active, under the gauges: the same on one's own card and on the card of the others.
const passingHtml = (v, number = 0, who = null) => activeVitals(v).map(k => gaugeLine(k, v[k], number, who)).join('')
const dangerRows = () => passingHtml(characterView()?.vitals, ownGauges(), S.characterLive?.vitals ? 'me' : null)
// One line per skill, laid out like the character screen of the game but drawn with the interface: icon, name, level, experience
// of the level (save) and what the next level asks (game data), then the 3 L.E.M. slots (row of the skill in the L.E.M. grid of
// the save), locked until the level the game data gives.
function skillRowsHtml(me, prog) {
  const by = new Map((me.skills || []).map(k => [k.skill, k])), lem = me.lem, items = (lem && lem.items) || []
  return SKILLS.map((k, row) => {
    const sk = by.get(k)
    if (!sk) return ''
    const p = prog && prog.skills && prog.skills[k], need = p && p.xpToReach ? p.xpToReach[String(sk.level + 1)] : null, xp = Number(sk.experience) || 0
    const unlock = (p && p.lemSlots) || []
    const slots = (unlock.length ? unlock : [0, 0, 0]).map((lv, c) => {
      const it = items.find(i => i.r === row && i.c === c)
      if (it) return lemCell(it)
      if (sk.level >= lv) return `<span class="lem-cell empty" ${tipAttrs(tt('lemEmpty'))}></span>`
      return `<span class="lem-cell locked" ${tipAttrs(tt('lemLocked', lv))}><b class="lk">🔒︎</b><small>${I18n.nb(lv)}</small></span>`
    }).join('') + ((prog && prog.futureSlots) || []).map(lv => `<span class="lem-cell locked future" ${tipAttrs(tt('lemFuture', lv), tt('lemFutureText'))}><b class="lk">🔒︎</b><small>${I18n.nb(lv)}</small></span>`).join('')
    return `<div class="sk-row k-${k.toLowerCase()}"><img src="${skillIcon(k)}" width="40" height="40" alt="">
      <div class="sk-main"><div class="sk-top"><b>${skillName(k)}</b><span>${level(sk.level)}</span><small>${need ? `${I18n.nb(Math.floor(xp))} / ${I18n.nb(need)} ${t('xpUnit')}` : t('skillMax')}</small></div>
      <div class="sk-bar"><i style="width:${need ? Math.min(100, 100 * xp / need) : 100}%"></i></div></div>
      <div class="sk-slots">${slots}</div></div>`
  }).join('')
}
// Equipment: the two firearms with their mods, the three tools (heal, extraction, throw), and the hotbar (weapon slots or objects).
const MOD_SLOTS = ['Front', 'Sight', 'Mag', 'Stock']
const hasTag = (w, tag) => !!(w && Array.isArray(w.type) && w.type.some(x => x && x.TagName === tag))
function equipmentHtml(me, eq, items, buildings) {
  const list = me.equipment || [], W = (eq && eq.weapons) || {}, M = (eq && eq.mods) || {}
  const fire = list.filter(e => hasTag(W[e.cls], 'Item.Type.Firearm'))
  const weaponCard = (e, n) => {
    const w = W[e.cls] || {}, name = loc(w.name) || e.cls
    const mods = MOD_SLOTS.map(slot => {
      const m = e.mods.find(x => x.slot === slot), d = m && M[m.folder]
      return d ? `<span class="mod-cell" ${tipAttrs(loc(d.name) || d.item, d.effects ? (d.effects[I18n.lang] || d.effects.en || d.effects.fr || []).join(' · ') : '', tt('mod' + slot), d.icon || '')}>${d.icon ? `<img src="${esc(d.icon)}" width="34" height="34" alt="">` : ''}</span>` : `<span class="mod-cell empty" ${tipAttrs(tt('mod' + slot), tt('modNone'))}></span>`
    }).join('')
    return `<div class="wpn"><h5>${t('weaponN', n)}</h5><div class="wpn-img" ${tipAttrs(name, loc(w.description))}>${w.icon ? `<img src="${esc(w.icon)}" alt="">` : ''}</div><b>${esc(name)}</b>${e.ammo != null ? `<small>${t('ammo', I18n.nb(e.ammo))}</small>` : ''}<div class="mods">${mods}</div></div>`
  }
  const tool = (tag, key) => {
    const e = list.find(x => hasTag(W[x.cls], tag)), w = e && W[e.cls]
    return `<div class="tool ${w ? '' : 'locked'}"><h5>${t(key)}</h5>${w ? `<div class="tool-img" ${tipAttrs(loc(w.name) || e.cls, loc(w.description))}>${w.icon ? `<img src="${esc(w.icon)}" alt="">` : ''}</div><small>${esc(loc(w.name) || e.cls)}</small>` : `<div class="tool-img"><b class="lk">🔒︎</b></div><small>${t('toolLocked')}</small>`}</div>`
  }
  const active = me.activeWeapon
  const inSlot = active && list.find(e => e.slot === active.slot && (e.cls === active.id || W[e.cls]?.item === active.id))
  const item = active && items.get(active.id)
  const activeName = active && (loc(W[active.id]?.name) || loc(W[inSlot?.cls]?.name) || loc(item?.name) || active.id)
  return `<h4>${t('weaponsTitle')}</h4>${activeName ? `<p class="note">${esc(activeName)} · ${t('active')} · ${t('live')}</p>` : ''}<div class="wpns">${fire.slice(0, 2).map((e, i) => weaponCard(e, i + 1)).join('') || `<p class="note">${t('unavailable')}</p>`}</div>
    <h4>${t('toolsTitle')}</h4><div class="tools">${tool('Item.Type.MedTool', 'toolHeal')}${tool('Item.Weapon.Harvester', 'toolMining')}${tool('Item.Weapon.Grenade', 'toolThrow')}</div>`
}
function hotbarHtml(me, eq, items, buildings) {
  const bar = me.hotbar
  if (!Array.isArray(bar)) return ''
  const W = (eq && eq.weapons) || {}, bySlot = new Map((me.equipment || []).map(e => [e.slot, e]))
  // The game numbers its slots by their key: slot 0 is the key 0, drawn last (keys 1 to 9 then 0; checked live on 17 December 2026,
  // the vertical connector of slot 1 showed under the key 2).
  const cells = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map(k => {
    const c = bar[k], key = k
    let inner = '', tip = ''
    if (c && c.weapon != null) { const e = bySlot.get(c.weapon), w = e && W[e.cls]; if (w) { inner = w.hud || w.icon ? `<img src="${esc(w.hud || w.icon)}" alt="">` : ''; tip = tipAttrs(loc(w.name) || e.cls, loc(w.description)) } }
    else if (c && c.object) { const it = items.get(c.object) || (buildings && buildings.get(c.object)), name = (it && (loc(it.name) || it.id)) || c.object; inner = it && it.icon ? `<img src="${esc(it.icon)}" alt="">` : `<i>${esc(name.slice(0, 2))}</i>`; tip = tipAttrs(name, itemWhat(it), '', it && it.icon) }
    return `<span class="hb-cell ${inner ? '' : 'empty'}" ${tip}>${inner}<kbd>${key}</kbd></span>`
  }).join('')
  return `<h4>${t('hotbarTitle')}</h4><div class="hotbar">${cells}</div>`
}
let buildingIndex = null
async function ensureBuildings() {
  if (buildingIndex) return buildingIndex
  const d = await loadRef('buildings'), list = Array.isArray(d) ? d : (d && (d.buildings || Object.values(d))) || []
  buildingIndex = new Map(list.filter(x => x && x.id).map(x => [x.id, x]))
  return buildingIndex
}
async function meWindowHtml() {
  const me = characterView()
  const equipment = me.equipment || me.activeWeapon
  const needBuildings = Array.isArray(me.hotbar) && me.hotbar.some(c => c && c.object && /^BD_/.test(c.object))
  const [, , prog, eq, buildings] = await Promise.all([ensureLems(), ensureItems(), loadRef('progression'), loadRef('equipment'), needBuildings ? ensureBuildings() : null, ensureEffects()])
  const inv = me.inventory, live = inv && ownInventoryLive()
  if (live) invLive = { number: S.me.number, inv, ref: await loadRef('item-stacks'), refresh: refreshOwnInventory }
  const invHtml = inv ? inventoryGrid(inv, live) : `<p class="note">${t('unavailable')}</p>`
  const invActs = !isAdmin() || !inv ? '' : live ? `<p class="note">${t('inventoryLiveHint')}</p><button class="ghost inv-edit" data-act="inventory">${t('inventoryOther')}</button>` : `<button class="ghost inv-edit" data-act="inventory">${t('inventoryEdit')}</button>`
  const tab = (id, label, on) => `<button type="button" class="me-tab ${on ? 'on' : ''}" role="tab" aria-selected="${on}" data-act="metab" data-arg="${id}">${label}</button>`
  return `<div class="me-screen">
    <aside class="me-side"><div class="me">${avatarHtml(me.name, me.profession, 'big')}<div><b>${esc(me.name)}</b><small>${profession(me.profession)}</small></div></div>
      <div class="me-vitals">${vitalsHtml(me.vitals, ownGauges(), S.characterLive?.vitals ? 'me' : null) || `<p class="note">${t('unavailable')}</p>`}${S.characterLive?.vitals ? InGame.movesHtml('me') : ''}</div>
      ${effectsHtml(me.effects, ownEffects())}
      <h4>${t('meFigures')}</h4><div class="rows compact">${(() => { const r = (S.status && Array.isArray(S.status.ranking) ? S.status.ranking : []).find(x => x.name === me.name); return r ? row(t('rankTime'), esc(secsText(r.totalSec))) : '' })()}
        ${me.share == null ? '' : row(t('mapDiscovered'), I18n.pct(me.share))}
        ${me.lem ? row(t('lemTitle'), ofTotal((me.lem.items || []).length, (me.lem.columns || 3) * (me.lem.rows || 3))) : ''}
        ${me.inventory ? row(t('inventoryTitle'), ofTotal((me.inventory.items || []).length, (me.inventory.columns || 0) * (me.inventory.rows || 0))) : ''}</div></aside>
    <section class="me-main"><div class="me-tabs" role="tablist">${tab('skills', t('tabSkills'), true)}${equipment ? tab('equipment', t('tabEquipment'), false) : ''}${tab('inventory', t('inventoryTitle'), false)}</div>
      <div class="me-panel" data-panel="skills">${skillRowsHtml(me, prog)}${skillsNote(S.characterLive && !S.characterLive.skills)}<p class="note">${t('lemSlotsNote')}</p></div>
      ${equipment ? `<div class="me-panel" data-panel="equipment" hidden>${equipmentHtml(me, eq, itemIndex, buildings)}</div>` : ''}
      <div class="me-panel" data-panel="inventory" hidden>${invHtml}${invActs}</div>
      ${hotbarHtml(me, eq, itemIndex, buildings)}</section>
    </div>`
}
const characterNote = () => {
  const at = S.status?.lastSaveAt
  return [S.characterLive ? t('live') : '', at ? t('saveFrom', I18n.dateTime(at)) : ''].filter(Boolean).join(' · ')
}
async function askMe() {
  if (!characterView()) return
  const html = await meWindowHtml()
  if (!S.user) return
  modal(`${S.user.name} · ${tt('meDetailsTitle')}`, html, [{ label: tt('close'), kind: 'ghost' }], { backdrop: true, size: 'xl', note: characterNote() })
}
let characterDraw = 0
async function refreshMeWindow() {
  const m = $('#modal'), body = m && m.querySelector('.body')
  const screen = body?.querySelector('.me-screen')
  // Never redrawn under an open menu of the inventory.
  if (!screen || m.hidden || invMenuOpen()) return
  if (!characterView()) { closeModal(); return }
  const revision = ++characterDraw, html = await meWindowHtml()
  if (m.hidden || body.querySelector('.me-screen') !== screen || revision !== characterDraw || invMenuOpen()) return
  const tab = body.querySelector('.me-tab.on')?.dataset.arg
  const scroll = body.scrollTop, cell = document.activeElement?.closest?.('.me-screen [data-act="invmenu"], .me-screen [data-act="vitmenu"], .me-screen [data-act="fxmenu"], .me-screen [data-act="fxadd"]')
  body.innerHTML = html; dyn(body)
  const b = tab && body.querySelector(`.me-tab[data-arg="${tab}"]`)
  if (b) b.click()
  if (cell) body.querySelector(menuSelector(cell))?.focus({ preventScroll: true })
  body.scrollTop = scroll
  const note = m.querySelector('.foot-note')
  if (note) note.textContent = characterNote()
}

// The hover card itself: one element for the page, placed above (or below) the element under the pointer or with the focus.
function tipShow(el, at) {
  let tip = $('#tip')
  if (!tip) { tip = document.createElement('div'); tip.id = 'tip'; tip.setAttribute('role', 'tooltip'); document.body.append(tip) }
  const text = el.dataset.tipText, meta = el.dataset.tipMeta
  const icon = el.dataset.tipIcon
  tip.innerHTML = `${icon ? `<img src="${esc(icon)}" width="44" height="44" alt="">` : ''}<div><b>${esc(el.dataset.tip)}</b>${text ? `<span>${esc(text)}</span>` : ''}${meta ? `<small>${esc(meta)}</small>` : ''}</div>`
  tip.hidden = false
  tip._el = el
  if (at) tipPlace(at.x, at.y)
  else { const r = el.getBoundingClientRect(); tipPlace(r.left + r.width / 2, r.bottom) }
}
// Beside the pointer (below right); near an edge it goes to the other side of the pointer, never out of the window.
function tipPlace(px, py) {
  const tip = $('#tip')
  if (!tip || tip.hidden) return
  // The pointer and the window are measured in screen pixels, the tip is placed in page pixels: on a large screen
  // the page is enlarged (layout.css), so one is brought back to the other.
  const z = uiZoom(), W = innerWidth / z, H = innerHeight / z
  px /= z; py /= z
  const w = tip.offsetWidth, h = tip.offsetHeight, gap = 14
  let x = px + gap, y = py + gap
  if (x + w > W - 8) x = px - gap - w
  if (y + h > H - 8) y = py - gap - h
  tip.style.left = Math.round(Math.max(8, Math.min(W - w - 8, x))) + 'px'
  tip.style.top = Math.round(Math.max(8, Math.min(H - h - 8, y))) + 'px'
}
// Enlargement of the page on large screens (the zoom set in layout.css), 1 elsewhere.
function uiZoom() { return parseFloat(getComputedStyle(document.documentElement).zoom) || 1 }
function tipHide() { const tip = $('#tip'); if (tip) tip.hidden = true }
document.addEventListener('mouseover', e => { const el = e.target.closest && e.target.closest('[data-tip]'); if (el) tipShow(el, { x: e.clientX, y: e.clientY }); else tipHide() })
document.addEventListener('mousemove', e => { const tip = $('#tip'); if (tip && !tip.hidden && tip._el && tip._el.contains(e.target)) tipPlace(e.clientX, e.clientY) }, { passive: true })
document.addEventListener('focusin', e => { const el = e.target.closest && e.target.closest('[data-tip]'); if (el) tipShow(el); else tipHide() })
document.addEventListener('focusout', tipHide)
document.addEventListener('scroll', tipHide, true)

// What the players built, with the icon of the building in the game.
const BUILT = [['cores', 't_basecore_icon', 'builtCores'], ['producing', 't_crafter_icon', 'builtProducing'], ['harvesting', 't_mechanicaldrill_icon', 'builtHarvesting'], ['energy', 't_solarpowergenerator_icon', 'builtEnergy']]
function builtHtml(b, cores) {
  if (!b || typeof b !== 'object') return ''
  // Cores lost to an attack, beside their count (from the save).
  const lost = Array.isArray(cores) ? cores.filter(c => c.infection || Number(c.infectionLevel) >= 2.995).length : 0
  const value = k => I18n.nb(Number(b[k]) || 0) + (k === 'cores' && lost ? ` <small class="lost-note">· ${t(lost === 1 ? 'builtCoresLost1' : 'builtCoresLost', I18n.nb(lost))}</small>` : '')
  const rowsHtml = BUILT.map(([k, icon, key]) => row(`<span class="wl"><img class="wicon" src="/assets/items/${icon}-64.png" width="20" height="20" alt="" loading="lazy">${t(key)}</span>`, value(k))).join('')
  return `<h3 class="sub-t">${t('builtTitle')}</h3><div class="rows">${rowsHtml}</div>`
}
function histHtml(s) {
  const list = Array.isArray(s.history) ? s.history : []
  if (!list.length) return `<p class="empty">${t('histEmpty')}</p>`
  return `<div class="hist elastic-body" tabindex="0" role="list" aria-label="${esc(tt('blockHistory'))}">${list.map(h => {
    const leave = h.kind === 'leave'
    const text = leave ? (typeof h.sessionSec === 'number' ? t('histLeaveSession', h.name, secsText(h.sessionSec)) : t('histLeave', h.name)) : t('histJoin', h.name)
    return `<div class="h" role="listitem"><time datetime="${esc(h.at)}" title="${esc(I18n.dateTime(h.at))}">${esc(dayLabel(h.at))}</time><span class="${leave ? 'out' : 'in'}">${text}</span></div>`
  }).join('')}</div>`
}
// The four gauges, small: my card and the people who are online.
// who: the player the little "Max" buttons of the gauges act on (ingame.js): 'me', a number, or null for none.
const gaugesHtml = (v, number = 0, who = null) => (v ? `<span class="me-vit4">${VIT_ORDER.filter(k => v[k]).map(k => { const [cur, max] = v[k], val = I18n.nb(Math.round(cur)); const act = gaugeAct(number, k, cur); const full = InGame.gaugeButton(who, k, cur, max); return `${full ? '<span class="v4-w">' : ''}<span class="v4${act ? ' can' : ''}" ${act} ${tipAttrs(t('vit_' + k), max > 0 ? `${val} / ${maxText(max)}` : val)}><span>${t('vit_' + k)}</span><b>${val}</b><span class="g${max > 0 ? '' : ' none'}">${max > 0 ? `<i style="width:${Math.max(0, Math.min(100, 100 * cur / max))}%;background:${VIT_COLOR[k]}"></i>` : ''}</span></span>${full ? full + '</span>' : ''}` }).join('')}${toxicityEntry(v, number)}</span>` : '')
// People who are online (gauges and levels, never the inventory): read again every 3 s while the server page is looked at.
async function readPeople() {
  if (S.view !== 'server' || document.hidden || !S.user || S.peopleOff || S.readingPeople) return
  if (!gameOnline() || !(playerCount() > 0)) { S.people = null; return }
  S.readingPeople = true
  try { S.people = ((await api('/api/players')).players || []).map(p => withEnds(p.name, p)) } catch (e) { S.people = null; if (e && e.status === 403) S.peopleOff = Date.now() } finally { S.readingPeople = false }
  live(() => { if (S.view === 'server' && S.status) syncCards(serverCards(S.status)); paintPerson() })
}
setInterval(() => { if (S.peopleOff && Date.now() - S.peopleOff > 60000) S.peopleOff = 0; readPeople().catch(() => {}) }, 3000)
function askPerson(name) {
  const where = () => S.live.find(p => p.name === name && p.position)
  modal(name, `<div class="ppl-x" data-person="${esc(name)}"></div>`, [{ label: tt('close'), kind: 'ghost' }, ...(where() ? [{ label: tt('seeOnMap'), kind: 'primary', run: () => { const p = where(); if (p) setTimeout(() => showPersonOnMap(p), 0) } }] : [])], { backdrop: true })
  paintPerson()
}
function paintPerson() {
  const box = $('#modal .ppl-x')
  if (!box || $('#modal').hidden) return
  const p = (S.people || []).find(x => x.name === box.dataset.person)
  setHtml(box, p ? `<div class="me me-head">${avatarHtml(p.name, p.profession, 'big')}<div><b>${esc(p.name)}</b><small>${profession(p.profession)}</small></div></div>${vitalsHtml(p.vitals, otherGauges(p), otherGauges(p) || null)}${InGame.movesHtml(otherGauges(p))}${p.effects || otherEffects(p) ? effectsHtml(p.effects, otherEffects(p)) : ''}${skillsHtml(p.skills, p.live && !p.skillsLive)}${p.live ? '' : `<p class="note">${t('otherFromSave')}</p>`}` : `<p class="empty">${t('personLeft')}</p>`)
}
async function showPersonOnMap(p) {
  goto('map')
  const floor = reactorFloorFor(p.position)
  await setPlace(floor === null ? 'island' : 'reactor', floor ?? undefined)
  S.prefs.layers.players = true; renderPanel(); updateMap()
  theMap().center(p.position.x, p.position.y, .03)
}
// History of the game (js/save/journey.js): asked again each time the save changes.
function loadJourney(s) {
  // On a server, also when a corporation gains a level or the data points pass a step: the history shows it at once, before the save.
  const steps = [1000, 5000, 10000, 25000, 50000, 100000, 250000, 500000, 1000000, 5000000].filter(n => ((s.world || {}).dataPoints || 0) >= n).length
  const stamp = SITE ? JSON.stringify([s.saveStamp, (AtlasLocal.info() || {}).older, ((AtlasLocal.info() || {}).edits || []).length]) : JSON.stringify([s.saveStamp ?? '', (s.corporations || []).map(c => c.level), steps])
  if (S.journeyStamp === stamp) return
  S.journeyStamp = stamp
  api('/api/journey').then(j => { S.journey = j; if (S.view === 'server') renderServer() }).catch(() => { S.journey = null })
}
// One line of the history: what happened, in the words of the page.
function journeyText(e) {
  if (e.kind === 'corp') return esc(tt('jr_corp', corporationName(e.name), I18n.nb(e.n)))
  return esc(tt('jr_' + e.kind, I18n.nb(e.n ?? 0)))
}
const JOURNEY_KINDS = new Set(['start', 'core', 'coreLevel', 'corp', 'reactor', 'geo', 'bases', 'player', 'built', 'data'])
function journeyHtml() {
  const j = S.journey, events = ((j && j.events) || []).filter(e => e && JOURNEY_KINDS.has(e.kind))
  const more = SITE ? `<div class="buttons"><button type="button" data-act="site-older">${t('journeyAdd')}</button></div><p class="note">${t('journeyAddHint')}</p>` : ''
  if (events.length < 2) return `<p class="empty">${t(SITE ? 'journeyEmpty_site' : 'journeyEmpty')}</p>${more}`
  // In the order things happened, the latest at the bottom, as in a chat (keepJourney).
  const rows = events.map(e => `<li class="jr-${e.kind}${e.live ? ' jr-live' : ''}"${e.live ? ` title="${esc(tt('journeyLiveHint'))}"` : ''}><span class="jr-w">${journeyText(e)}${e.live ? ` <span class="tag">${t('journeyLive')}</span>` : ''}</span><small>${e.at ? `<time datetime="${esc(e.at)}">${esc(I18n.dateTime(e.at))}</time> · ` : ''}${esc(tt('journeyPlay', I18n.duration(e.play)))}</small></li>`).join('')
  return `<ol class="journey" id="journey" tabindex="0" aria-label="${esc(tt('journeyTitle'))}">${rows}</ol>${more}`
}
// The list stays on its latest line, as a chat does, unless the person scrolled up to read; back at the bottom, it follows again.
// set, size: where the page itself put the list, and its heights then. A scroll event from our own move, from another width or another
// zoom says nothing of what the person wants.
const journeyAt = { end: true, top: 0, set: 0, size: '' }
const journeySize = el => el.clientHeight + '/' + el.scrollHeight
function journeyScrolled(el) {
  if (!el.clientHeight) return
  if (journeySize(el) !== journeyAt.size) { keepJourney(el); return }
  if (Math.abs(el.scrollTop - journeyAt.set) < 2) return
  journeyAt.set = -Infinity
  journeyAt.top = el.scrollTop
  journeyAt.end = el.scrollTop + el.clientHeight >= el.scrollHeight - 8
}
function keepJourney(el = $('#journey')) {
  if (!el || !el.clientHeight) return
  el.scrollTop = journeyAt.end ? el.scrollHeight : journeyAt.top
  Object.assign(journeyAt, { set: el.scrollTop, size: journeySize(el) })
}
document.addEventListener('scroll', e => { if (e.target && e.target.id === 'journey') journeyScrolled(e.target) }, true)
function serverCards(s) {
  const progress = worldProgress(s)
  loadJourney(s)
  const w = s.world || {}, me = characterView(), out = []
  const add = (id, title, fn, o = {}) => {
    const r = guarded(() => ({ html: `<h2>${title()}</h2>${fn()}` }), { html: `<h2>${guarded(title, '')}</h2><p class="empty">${t('unavailable')}</p>` })
    out.push({ id, cls: o.cls || '', html: r.html, after: o.after })
  }
  add('players', () => t('blockOnlineNow'), () => {
    const names = (s.players && s.players.names) || []
    const profs = (s.players && s.players.professions) || [], alone = pauseKind() === 'alone'
    // Gauges of everybody (readPeople), when the server shares them: a click gives the levels and the place on the map.
    const known = n => (S.people || []).find(p => p.name === n), shared = names.some(known)
    if (shared) return names.map((n, i) => {
      const p = known(n), number = p ? otherGauges(p) : 0, fx = p && (p.effects || otherEffects(p)) ? effectsHtml(p.effects, otherEffects(p), true) : '', passing = p ? `<div class="player-hazards">${passingHtml(p.vitals, number, n === S.user?.name ? 'me' : number)}</div>` : '', open = `data-act="person" data-arg="${esc(n)}"`
      const head = `${avatarHtml(n, profs[i])}<span><b>${esc(n)}</b><small>${profession(profs[i])}</small></span>${alone ? `<span class="live pause">⏸ ${t('playerPausedBadge')}</span>` : `<span class="live">${t('live')}</span>`}`
      // Gauges that open a menu cannot stand inside a button: the head is then the button, a click elsewhere still opens the card.
      return number ? `<div class="ppl" ${open}><button type="button" class="ppl-h" id="ppl-${number}" ${open} aria-haspopup="dialog">${head}</button>${gaugesHtml(p.vitals, number, n === S.user?.name ? 'me' : number)}${fx}${passing}${n === S.user?.name ? '' : InGame.movesHtml(number)}</div>`
        : `<button type="button" class="ppl" ${open} aria-haspopup="dialog"><span class="ppl-h">${head}</span>${p ? gaugesHtml(p.vitals) + fx + passing : ''}</button>`
    }).join('') + (names.length === 1 && names[0] === S.user?.name ? `<p class="note">${t('peopleAlone')}</p>` : '')
    const list = names.length
      ? names.map((n, i) => `<div class="person">${avatarHtml(n, profs[i])}<div><b>${esc(n)}</b></div>${alone ? `<span class="live pause">⏸ ${t('playerPausedBadge')}</span>` : `<span class="live">${t('live')}</span>`}</div>`).join('')
      : `<p class="empty">${t('nobody')}</p>`
    return list + (!gameOnline() && s.lastSaveAt ? `<p class="note">${t('positionsFromSave', I18n.time(s.lastSaveAt))}</p>` : '')
  })
  if (Array.isArray(s.ranking)) {
    add('rank', () => t('blockRanking'), () => {
      const max = Math.max(1, ...s.ranking.map(r => Number(r.totalSec) || 0))
      const seen = new Map()
      for (const h of Array.isArray(s.history) ? s.history : []) if (h && h.name && !seen.has(h.name)) seen.set(h.name, h)
      const sub = r => { const h = seen.get(r.name); return r.online ? `<small class="in">${t('rankOnlineNow')}</small>` : h ? `<small>${t('rankSeen', esc(dayLabel(h.at)))}</small>` : '' }
      return `${s.ranking.length ? `<div class="rank-list elastic-body" data-fit="1">${s.ranking.map((r, i) => `<div class="rank"><span class="n">${i + 1}</span><span class="nm"><span>${esc(r.name)}${r.online ? ` <span class="on-dot" role="img" aria-label="${esc(tt('rankOnline'))}"></span>` : ''}</span>${sub(r)}</span><span class="g"><i data-w="${Math.round(100 * (Number(r.totalSec) || 0) / max)}"></i></span><b>${esc(secsText(r.totalSec))}</b></div>`).join('')}</div>` : `<p class="empty">${t('rankEmpty')}</p>`}<p class="note">${t('rankNote')}</p>`
    })
  }
  if (Array.isArray(s.history)) add('hist', () => t('blockHistory'), () => histHtml(s))
  if (me) {
    add('me', () => t('blockMyProgress'), () => `<div class="me me-head">${avatarHtml(me.name, me.profession, 'big')}<div><b>${esc(me.name)}</b><small>${profession(me.profession)}</small></div>
        ${me.share == null ? '' : `<div class="me-map" ${tipAttrs(tt('mapDiscovered'), '', '', '/assets/items/t_mapcollection_icon-64.png')}><img src="/assets/items/t_mapcollection_icon-64.png" width="30" height="30" alt=""><div><b>${I18n.pct(me.share)}</b><small>${t('mapDiscoveredShort')}</small></div></div>`}</div>
      ${gaugesHtml(me.vitals, ownGauges(), S.characterLive?.vitals ? 'me' : null)}${S.characterLive?.effects ? effectsHtml(S.characterLive.effects, ownEffects(), true) : ''}
      <div class="player-hazards">${dangerRows()}</div>
      ${skillLinesHtml(me)}
      <div class="me-links"><button class="link" data-act="goto" data-arg="map">${t('seeMyMap')}</button>${me.vitals || me.lem || me.inventory ? `<button class="link" data-act="medetails" aria-haspopup="dialog">${t('meDetails')}</button>` : ''}${S.characterLive?.vitals ? InGame.movesHtml('me', true) : ''}</div>`, { cls: 'accent' })
  }
  add('world', () => t('blockWorld'), () => {
    const gb = (w.geoscanners && w.geoscanners.byState) || {}
    const geo = { total: (w.geoscanners && w.geoscanners.total) || 0, activated: gb.Activated || 0, malfunction: gb.Infected || 0, ready: gb.ReadyToCharge || 0 }
    const bases = { searched: (s.bases || []).filter(b => ['foundables', 'chests', 'story', 'cysts'].some(k => b[k] && b[k][0] > 0)).length, total: (s.bases || []).length }
    // Caves visited: places of type Cave around which the game depleted at least one gatherable (the total per cave is unknown).
    const caves = S.map ? S.map.markers.filter(m => m.cat === 'cave') : []
    const dp = typeof progress.dataPoints === 'number' ? row(`<span class="wl"><img class="wicon" src="/assets/items/t_sr_datapointsicon_128x128-64.png" width="20" height="20" alt="">${t('dataPoints')}</span>`, I18n.nb(progress.dataPoints)) : ''
    return `<div class="rows">
      ${dp}
      ${w.reactor ? wrow('forgottenEngine', G('Map/FECategory_name'), reactorText(), reactorOn() ? 'done' : 'waiting') : ''}
      ${wrow('antenna', t('geoActivated'), ofTotal(geo.activated, geo.total))}${bar(geo.activated, geo.total, 'var(--yellow)')}
      <p class="note">${t('geoStates', geo.malfunction, geo.ready)}</p>
      ${wrow('abandonedBase', t('basesSearched'), ofTotal(bases.searched, bases.total))}
      ${wrow('cave', t('cavesVisited'), w.caves && w.caves.total ? ofTotal(w.caves.visited, w.caves.total) : caves.length ? ofTotal(caves.filter(m => m.visited).length, caves.length) : '—')}
    </div>${builtHtml(w.built && { ...w.built, cores: s.attackLive?.cores ? currentCores().length : w.built.cores }, currentCores())}`
  })
  if (!corpData && !corpDataAsked) loadCorpData().then(d => { if (d) renderServer() })
  add('corp', () => G('InventoryUI/CorporationsTabTitle'), () => progress.corporations.filter(c => !c.hidden && !hiddenCorporation(c, progress)).map(c => {
    const id = CORP_ID[c.name], lv = Math.max(0, Number(c.level) || 0)
    const d = corpData && Array.isArray(corpData.corporations) ? corpData.corporations.find(x => x.id === c.name) : null
    const next = d && Array.isArray(d.levels) ? d.levels.find(l => l.level === lv + 1) : null, rep = Number(c.reputation) || 0
    const max = d && Array.isArray(d.levels) && !next
    const prog = next && next.reputationRequired > 0 ? `<div class="corp-bar" role="img" aria-label="${esc(tt('corpToNext', I18n.nb(rep), I18n.nb(next.reputationRequired), next.level))}" title="${esc(tt('corpToNext', I18n.nb(rep), I18n.nb(next.reputationRequired), next.level))}"><i style="width:${Math.min(100, 100 * rep / next.reputationRequired)}%"></i></div>` : max ? `<div class="corp-bar full" title="${esc(tt('corpMax'))}"><i style="width:100%"></i></div>` : ''
    return `<div class="corprow" role="button" tabindex="0" data-act="corp" data-arg="${esc(c.name)}" aria-haspopup="dialog" title="${esc(tt('corpOpen'))}">${id ? `<img class="corp-logo" src="/assets/corporations/${id}-64.png" srcset="/assets/corporations/${id}-128.png 2x" width="36" height="36" alt="" loading="lazy">` : '<span class="corp-logo"></span>'}<div class="cn"><div class="cn-top"><b>${corporationName(c.name)}</b><span class="lv">${level(c.level)}</span></div>${typeof c.reputation === 'number' ? `<small>${next ? esc(tt('corpPointsOf', I18n.nb(rep), I18n.nb(next.reputationRequired))) : t('corpPoints', c.reputation)}</small>` : ''}${prog}</div></div>`
  }).join('') + `<p class="note">${t('corpHint')}</p>${isAdmin() ? `<button class="ghost" data-act="progress">${t('progressEdit')}</button>` : ''}`)
  add('journey', () => t('journeyTitle'), journeyHtml)
  return out
}

// Sections. The cards that belong together stay together whatever the width: a section is a row of columns (a column holds one
// card or a short stack of related ones). When the width is short, the columns of a section wrap to the next row, never into another
// section. The heights are left to the CSS (equal columns, the last card of a column fills it).
const SECTIONS = [
  { id: 'world', title: () => t('secWorld'), headless: true, groups: [['world'], ['corp'], ['journey']] },
  { id: 'players', title: () => t('secPlayers'), groups: [['me'], ['players', 'rank'], ['hist']] },
]
const COL_MIN = 300
function layoutCards() {
  const root = $('#mas')
  if (!root || !S.cards) return
  const w = root.clientWidth
  if (!w) return
  const G = CARD_GAP, maxCols = Math.max(1, Math.floor((w + G) / (COL_MIN + G)))
  const focus = document.activeElement, scroll = [...root.querySelectorAll('.elastic-body')].map(b => [b, b.scrollTop])
  let at = 0
  for (const sec of SECTIONS) {
    const groups = sec.groups.map(g => g.filter(id => S.cards.has(id))).filter(g => g.length)
    let el = root.querySelector(`:scope > [data-sec="${sec.id}"]`)
    if (!groups.length) { if (el) el.remove(); continue }
    if (!el) {
      el = document.createElement('section'); el.className = 'sect'; el.dataset.sec = sec.id
      el.setAttribute('aria-labelledby', 'sec-' + sec.id)
      el.innerHTML = `<h2 class="sect-t" id="sec-${sec.id}"></h2><div class="sect-rows"></div>`
    }
    if (root.children[at] !== el) root.insertBefore(el, root.children[at] || null)
    at++
    const h = el.querySelector('.sect-t'), title = sec.title()
    if (h.textContent !== title) h.textContent = title
    h.hidden = !!sec.headless
    const n = Math.min(maxCols, groups.length), rows = []
    for (let i = 0; i < groups.length; i += n) rows.push(groups.slice(i, i + n))
    const box = el.querySelector('.sect-rows')
    rows.forEach((row, r) => {
      let rowEl = box.children[r]
      if (!rowEl) { rowEl = document.createElement('div'); rowEl.className = 'sect-row'; box.append(rowEl) }
      row.forEach((ids, c) => {
        let col = rowEl.children[c]
        if (!col) { col = document.createElement('div'); col.className = 'col'; rowEl.append(col) }
        ids.forEach((id, i) => { const node = S.cards.get(id); if (col.children[i] !== node) col.insertBefore(node, col.children[i] || null) })
        while (col.children.length > ids.length) col.lastElementChild.remove()
      })
      while (rowEl.children.length > row.length) rowEl.lastElementChild.remove()
    })
    while (box.children.length > rows.length) box.lastElementChild.remove()
  }
  while (root.children.length > at) root.lastElementChild.remove()
  // Heights: none set here. The CSS makes every column of a row as tall as the tallest one, the last card of a column fills it
  // (its last line at the bottom) and the scrollable lists take what is left (see .sect-row in style.css): always level,
  // whatever arrives later (a line, an image, a font), without any measure.
  for (const [b, top] of scroll) if (b.isConnected) b.scrollTop = top
  keepJourney()
  if (focus && focus !== document.body && focus.isConnected && document.activeElement !== focus) focus.focus({ preventScroll: true })
}
let layoutQueued = false
function scheduleLayout() {
  if (layoutQueued) return
  layoutQueued = true
  requestAnimationFrame(() => { layoutQueued = false; guarded(layoutCards) })
}
// Paints each card only when its content changed, then places the cards when something changed.
function syncCards(list) {
  const pool = $('#pool')
  let changed = false
  const seen = new Set()
  for (const c of list) {
    seen.add(c.id)
    let n = S.cards.get(c.id)
    if (!n) {
      n = document.createElement('article'); n.id = 'card-' + c.id; S.cards.set(c.id, n); pool.append(n); changed = true
      if (S.cardObserver) S.cardObserver.observe(n)
    }
    n.className = 'block' + (c.cls ? ' ' + c.cls : '')
    if (n._html !== c.html) {
      const sel = focusSelector(n)
      n.innerHTML = c.html; n._html = c.html; dyn(n); changed = true
      if (c.after) c.after()
      if (sel) { const f = n.querySelector(sel); if (f) f.focus({ preventScroll: true }) }
    }
  }
  for (const [id, n] of [...S.cards]) if (!seen.has(id)) { if (S.cardObserver) S.cardObserver.unobserve(n); n.remove(); S.cards.delete(id); changed = true }
  const order = CARD_ORDER.filter(id => seen.has(id))
  if (order.join() !== S.cardOrder.join()) changed = true
  S.cardOrder = order
  if (changed || [...S.cards.values()].some(n => n.parentNode === pool)) layoutCards()
}
// Alien attack on a base core, above the fire wave, while the game is online: the monolith waking up, then the attack with the
// integrity of the core (live when a player is near it), or the cores lost to an attack (tumours to destroy). A button shows the core
// on the map. A sound when an attack starts, if this browser asked for it (Alerts, off by default: the game plays its own).
// A core in words: "Base core · level N" (game level).
// With the name the players gave it in the game, when it has one: "Base core · North · level N".
const coreTextOf = c => esc([tt('coreTitle'), c && c.name, c && c.level != null ? tt('levelN', gameLevel(c.level)) : ''].filter(Boolean).join(' · '))
// The "alien signatures" of the game, the same animation (read on the running game, 1 January 2027: widget WBP_AlienObeliskWarning,
// 18 bars, the fill of each one followed frame by frame). Every 1/6 s the bars move one place to the left and a new one appears on the
// right, without sliding. A bar keeps for life the signature it was born with, and never stops moving around it: at constant speed
// (0.21 of the height per second), up to a random point at most 0.1 above, then down to one at most 0.1 below, and so on. The fill is
// the signature itself (about 0.005 per alien); past 1 the bar is full, so the bars of a big wave stand still at the top.
const SIG_N = 18, SIG_STEP = 1000 / 6, SIG_SPEED = 0.21, SIG_SWING = 0.1
const sigTarget = (level, up) => level + (up ? 1 : -1) * Math.random() * SIG_SWING
// A new bar: somewhere around its level, already on its way up or down.
const sigBar = level => { const up = Math.random() < 0.5; return { level, up, v: level + (Math.random() * 2 - 1) * SIG_SWING, to: sigTarget(level, up) } }
// One bar after dt seconds: it goes to its point, then turns back to one on the other side of its level.
function sigMove(b, dt) {
  const d = SIG_SPEED * dt
  if (Math.abs(b.to - b.v) > d) b.v += b.to > b.v ? d : -d
  else { b.v = b.to; b.up = !b.up; b.to = sigTarget(b.level, b.up) }
  return b
}
const sigCut = b => (100 * (1 - Math.min(1, Math.max(0, b.v)))).toFixed(1) // the part of the bar that is not filled, %
// The history belongs to one attack: a new one starts empty and fills from the right.
function sigBars(v, key) {
  const h = S.sigHist && S.sigHist.key === key ? S.sigHist : (S.sigHist = { key, list: [], level: 0 })
  if (v != null) h.level = v
  return `<div class="atk-sig"><i class="sig-logo" aria-hidden="true"></i><div class="bars" data-sig="1"><div class="row">${'<i></i>'.repeat(SIG_N)}</div></div><span>${G('HUDCommon/BaseAttack_AlienSignatures')}</span></div>`
}
// Drawn at each frame from the history, so the movement goes on whatever paints the banner again.
let sigLast = 0, sigNext = 0
function sigFrame(now) {
  requestAnimationFrame(sigFrame)
  const row = document.querySelector('#srv-attack .bars[data-sig] .row'), h = S.sigHist
  if (!row || !h) { sigLast = 0; return }
  if (!sigLast || now - sigLast > 1000) { sigLast = now; sigNext = now } // just shown, or the page was in the background
  for (const b of h.list) sigMove(b, (now - sigLast) / 1000)
  sigLast = now
  while (now >= sigNext) { sigNext += SIG_STEP; h.list.push(sigBar(h.level)); if (h.list.length > SIG_N) h.list.shift() }
  const empty = SIG_N - h.list.length
  for (let i = 0; i < SIG_N; i++) row.children[i].style.clipPath = `inset(${i < empty ? 100 : sigCut(h.list[i - empty])}% 0 0 0)`
}
requestAnimationFrame(sigFrame)
// Integrity of the core as in the HUD of the game: a dashed ring (cyan) that empties with the integrity, the base core logo inside,
// the percentage and its label beside it. The lit part of the dashes is cut by a mask.
const RING_C = 2 * Math.PI * 20
function integrityRing(v, label) {
  if (v == null) return ''
  const p = Math.max(0, Math.min(1, v)), pct = Math.round(p * 100)
  return `<div class="atk-ring${p < 0.35 ? ' low' : ''}"><svg viewBox="0 0 48 48" width="58" height="58" aria-hidden="true"><defs><mask id="atk-ring-mask"><circle cx="24" cy="24" r="20" fill="none" stroke="#fff" stroke-width="8" stroke-dasharray="${(p * RING_C).toFixed(2)} ${RING_C.toFixed(2)}" transform="rotate(-90 24 24)"/></mask></defs><circle class="trk" cx="24" cy="24" r="20"/><circle class="val" cx="24" cy="24" r="20" mask="url(#atk-ring-mask)"/><image href="/assets/icons/baseCore.png" x="13" y="13" width="22" height="22"/></svg><div><b>${I18n.nb(pct)} %</b><span>${label}</span></div></div>`
}
const sigText = (text, kind, more) => `<div class="atk-sig ${kind}"><b>${text}</b><span>${G('HUDCommon/BaseAttack_AlienSignatures')}</span>${more ? `<small>${more}</small>` : ''}</div>`
// ---- Forgotten Engine sequence, live ---------------------------------------------------------------------------
// From the start of its sequence to three minutes after its activation, a band in the spirit of the alien attack: the step, the progress of the sequence
// (about 120 s of sequence time), the pauses while an alien attack is on, then the activation (the map grows, the radiation level
// rises). Everything comes from the game through the live map (reactorLive): nothing is guessed from the save.
// Activated while the page followed it (seen Inactive before): shown for three minutes, then the band goes away.
const REACTOR_DONE_MS = 3 * 60000
function reactorBandState() {
  const l = reactorLive()
  if (!l) { S.reactorSeen = null; return null }
  const prev = S.reactorSeen
  if (l.state !== 'Inactive') {
    if (prev && prev.state === 'Inactive' && !S.reactorDoneAt) S.reactorDoneAt = Date.now()
    S.reactorSeen = l
    return S.reactorDoneAt && Date.now() - S.reactorDoneAt < REACTOR_DONE_MS ? { done: true } : null
  }
  S.reactorSeen = l
  const p = typeof l.progress === 'number' ? l.progress : 0
  // Running, but already at one of its fixed pauses (the page moves the ring between two reads): the pause shows at once.
  if (l.sequence === 'Starting') return reactorAtPause() ? { step: 'paused', p } : { step: 'running', p }
  if (l.sequence === 'AlienFormDetected') return { step: 'paused', p }
  // Between two attacks the engine waits for a player at its control station: ReadyToStart with a progress already made.
  if (l.sequence === 'ReadyToStart' && p > 0 && p < 1) return { step: 'waiting', p }
  return null
}
const reactorRunning = () => { const b = reactorBandState(); return !!b && !b.done }
// The band is ours, in the style of the attack band (icon, title, step, a segmented ring with the percentage); from the control
// station of the game it only keeps the colour of each step: cyan ready (to start or to restart after an
// attack), red blocked (an alien form is detected, the sequence waits), amber running, white activated. While it runs the page moves
// the ring itself, at the speed read from the game (about 120 s of sequence time for the whole of it), and sets it right at each read.
// The sequence is the same every time (three passes on 16 December 2026): 119.7 s of sequence time, an alien attack stops it at
// 41.9 s (35.0 %), 80.4 s (67.2 %) and 117.6 s (98.2 %). The ring stops there at once and turns red without waiting for the next read,
// and the number of pauses comes from where the sequence is (right after a reload of the page too).
const RX_FULL = 119.7
const RX_PAUSES = [41.9, 80.4, 117.6]
function reactorShownSeconds() {
  const l = reactorLive()
  if (!l || l.state !== 'Inactive') return RX_FULL
  const s0 = typeof l.seconds === 'number' ? l.seconds : (typeof l.progress === 'number' ? l.progress * RX_FULL : 0)
  if (l.sequence !== 'Starting') return s0
  const next = RX_PAUSES.find(c => c > s0 + 0.05)
  const s = s0 + Math.max(0, Date.now() - (S.reactorRecvAt || Date.now())) / 1000
  return Math.min(next != null ? next : RX_FULL - 0.01, s)
}
const reactorAtPause = () => { const s = reactorShownSeconds(); return RX_PAUSES.some(c => Math.abs(s - c) < 0.06) }
const reactorPausesDone = () => { const s = reactorShownSeconds(); return RX_PAUSES.filter(c => s >= c - 0.06).length }
const RX_GLYPHS = {
  ready: '<path d="M20 16 L32 24 L20 32 Z" fill="currentColor"/>',
  alert: '<path d="M19 19 L29 29 M29 19 L19 29" stroke="currentColor" stroke-width="3.4" stroke-linecap="round"/>',
  run: '<path d="M18 16 H30 M18 32 H30 M19 17 C19 22 29 25 29 31 M29 17 C29 22 19 25 19 31" stroke="currentColor" stroke-width="2.2" fill="none" stroke-linecap="round"/>',
  done: '<path d="M17 24.5 L22 29.5 L31 19" stroke="currentColor" stroke-width="3.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
}
function reactorShownProgress() {
  const l = reactorLive()
  if (!l || l.state !== 'Inactive') return 1
  return Math.min(0.999, reactorShownSeconds() / RX_FULL)
}
function reactorRingPaint() {
  const el = $('#srv-reactor')
  if (!el || el.hidden) { S.rxRaf = 0; return }
  const p = reactorShownProgress(), arc = el.querySelector('#rx-ring-mask circle'), pct = el.querySelector('.rx-pct')
  if (arc) arc.setAttribute('stroke-dasharray', `${(p * RING_C).toFixed(2)} ${RING_C.toFixed(2)}`)
  if (pct) { const txt = I18n.pct(Math.floor(p * 100) / 100); if (pct.textContent !== txt) pct.textContent = txt }
  // Reached a fixed pause: the band turns to the pause at once (paintReactor stops the moving ring).
  if (el.classList.contains('rx-run') && reactorAtPause()) { S.rxRaf = 0; paintReactor(); return }
  const running = el.classList.contains('rx-run') && !matchMedia('(prefers-reduced-motion: reduce)').matches
  S.rxRaf = running ? requestAnimationFrame(reactorRingPaint) : 0
}
// Charge of a Geo Scanner, in the same band as the Forgotten Engine: time left, next group of enemies, distance to keep; then for a
// minute how it ended. All of it is read in the game (live/geoscanners.cjs).
function paintGeoscan() {
  const el = $('#srv-geoscan')
  if (!el) return
  const rank = { Charging: 0, ReadyToActivate: 1, Failed: 2, Activated: 3 }
  const g = gameOnline() ? [...(S.mapLive?.scanners || [])].sort((a, b) => (rank[a.state] ?? 4) - (rank[b.state] ?? 4))[0] : null
  el.hidden = !g
  const kind = !g ? '' : { Charging: 'run', ReadyToActivate: 'ready', Failed: 'alert' }[g.state] || 'done'
  for (const k of ['ready', 'alert', 'run', 'done']) el.classList.toggle('rx-' + k, kind === k)
  if (!g) { if (el._html) { el._html = ''; el.innerHTML = '' } return }
  const spent = kind === 'run' && g.since != null ? Math.max(0, (Date.now() - g.since - (S.clockGap || 0)) / 1000) : null
  const p = kind === 'run' ? (spent != null && g.duration ? Math.min(.99, spent / g.duration) : null) : kind === 'alert' ? 0 : 1
  const next = spent == null ? null : (g.groups || []).find(d => d > spent)
  const detail = { ready: t('geoReadyNote'), done: t('geoDoneNote'), alert: t('geoFailedNote'),
    run: [spent != null && g.duration ? t('geoLeft', mmss((g.duration - spent) * 1000)) : t('geoRunning'), next != null ? t('geoNextGroup', secsText(next - spent)) : ''].filter(Boolean).join(' · ') }[kind]
  const html = `<div class="atk"><span class="atk-ico" aria-hidden="true"><img src="/assets/icons/antenna.png" width="28" height="28" alt=""></span>
    <div class="atk-t"><h2>${t({ run: 'geoTitle', ready: 'geoReady', done: 'geoDone', alert: 'geoFailed' }[kind])}</h2><p>${detail}</p>${kind === 'run' && g.fail ? `<small class="atk-note">${t('geoStay', I18n.nb(g.fail))}</small>` : ''}</div>
    ${p == null ? '' : `<div class="atk-hud"><div class="atk-ring rx-ring"><svg viewBox="0 0 48 48" width="58" height="58" aria-hidden="true"><defs><mask id="geo-ring-mask"><circle cx="24" cy="24" r="20" fill="none" stroke="#fff" stroke-width="8" stroke-dasharray="${(p * RING_C).toFixed(2)} ${RING_C.toFixed(2)}" transform="rotate(-90 24 24)"/></mask></defs><circle class="trk" cx="24" cy="24" r="20"/><circle class="val" cx="24" cy="24" r="20" mask="url(#geo-ring-mask)"/><g class="rx-glyph">${RX_GLYPHS[kind]}</g></svg><b>${I18n.pct(Math.floor(p * 100) / 100)}</b></div></div>`}
    <button class="atk-btn" data-act="geopos" data-arg="${g.x},${g.y}">${t('attackPosition')}</button></div>`
  if (el._html !== html) { const sel = focusSelector(el); el._html = html; el.innerHTML = html; if (sel) el.querySelector(sel)?.focus({ preventScroll: true }) }
}
async function showScannerOnMap(x, y) {
  goto('map')
  if (inside()) await setPlace('island')
  if (!S.map) await refreshMapData()
  S.prefs.layers.geoscanner = true
  renderPanel(); updateMap()
  const m = S.map && S.map.markers.filter(k => k.cat === 'geoscanner').sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y))[0]
  GameMap.center(x, y, .018)
  if (m && Math.hypot(m.x - x, m.y - y) < 5000) { GameMap.select(m); showCard(m) }
}
function paintReactor() {
  const el = $('#srv-reactor'), b = reactorBandState()
  el.hidden = !b
  const kind = !b ? '' : b.done ? 'done' : b.step === 'paused' ? 'alert' : b.step === 'running' ? 'run' : 'ready'
  for (const k of ['ready', 'alert', 'run', 'done']) el.classList.toggle('rx-' + k, kind === k)
  if (!b) { if (el._html) { el._html = ''; el.innerHTML = '' } return }
  const nb = I18n.nb, pauses = b.done ? 0 : reactorPausesDone()
  const level = S.mapLive && typeof S.mapLive.radiation === 'number' ? S.mapLive.radiation : null
  const title = t(b.done ? 'reactorBandDone' : 'reactorBandTitle')
  const detail = { ready: t('reactorStepWaiting'), alert: t('reactorStepPaused'), run: t('reactorStepRunning'),
    done: [t('reactorBandDoneMap'), level != null ? t('reactorBandRadiation', nb(level)) : ''].filter(Boolean).join(' · ') }[kind]
  const note = !b.done && pauses ? t(pauses === 1 ? 'reactorBandPause1' : 'reactorBandPauses', nb(pauses)) : ''
  const ring = `<div class="atk-ring rx-ring"><svg viewBox="0 0 48 48" width="58" height="58" aria-hidden="true"><defs><mask id="rx-ring-mask"><circle cx="24" cy="24" r="20" fill="none" stroke="#fff" stroke-width="8" stroke-dasharray="0 ${RING_C.toFixed(2)}" transform="rotate(-90 24 24)"/></mask></defs><circle class="trk" cx="24" cy="24" r="20"/><circle class="val" cx="24" cy="24" r="20" mask="url(#rx-ring-mask)"/><g class="rx-glyph">${RX_GLYPHS[kind]}</g></svg><div><b class="rx-pct"></b><span>${t('reactorRingLabel')}</span></div></div>`
  const html = `<div class="atk"><span class="atk-ico" aria-hidden="true"><img src="/assets/icons/forgottenEngine.png" width="28" height="28" alt=""></span>
    <div class="atk-t"><h2>${title}</h2><p>${detail}</p>${note ? `<small class="atk-note">${note}</small>` : ''}</div>
    <div class="atk-hud">${ring}</div>
    <button class="atk-btn" data-act="reactorpos">${t('attackPosition')}</button></div>`
  if (el._html !== html) { el._html = html; el.innerHTML = html }
  // Painted at once (a tab in the background gets no animation frame), then moved by the animation while it runs.
  if (S.rxRaf) cancelAnimationFrame(S.rxRaf)
  S.rxRaf = 0
  reactorRingPaint()
}
// ---- Enemies (enemies.cjs) -----------------------------------------------------------------------------------------------
// Functions of the game itself: nothing in the game is changed and no player is credited. Every player sees when the enemies are off;
// the administrator gets the three actions while the world runs.
const ENEMY_ICON = '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="7.5"/><path d="M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4"/><path d="M5 19 19 5"/></svg>'
// A custom game: a band above the enemies with the settings that are not those of a standard game, under the names the game gives
// them, and what it means for the achievements. Nothing on a standard game.
const CUSTOM_ICON = '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2.2"/><circle cx="10" cy="17" r="2.2"/></svg>'
function paintCustom(s) {
  const el = $('#srv-custom')
  if (!el) return
  const custom = (s.gameSettingsChanged || []).filter(k => s.gameSettings && k in s.gameSettings)
  const names = new Map([...GAME_SETTINGS.map(([k, key, kind]) => [k, [key, v => settingValue(v, kind)]]), ...GAME_OPTIONS.map(([k, key, inverted]) => [k, [key, v => I18n.gt((inverted ? !v : !!v) ? 'UICommon/ButtonYes' : 'UICommon/ButtonNo')]])])
  const chips = custom.filter(k => names.has(k)).map(k => { const [key, text] = names.get(k); return `<span class="cg-chip">${G('UICustomGame/' + key)} <b>${text(s.gameSettings[k])}</b></span>` }).join('')
  el.hidden = !chips
  const html = chips ? `<div class="atk"><span class="atk-ico enemy-ico">${CUSTOM_ICON}</span><div class="atk-t"><h2>${t('customGameTitle')}</h2><p>${t('customGameText', I18n.nb(custom.length))}</p><div class="cg-chips">${chips}</div><p class="note">${t('customGameAchievements')}</p></div></div>` : ''
  if (el._html !== html) { el._html = html; el.innerHTML = html }
}
function paintEnemies(s) {
  const el = $('#srv-enemies'), off = s.enemiesOff, admin = isAdmin() && gameOnline()
  el.hidden = !off && !admin
  el.classList.toggle('off', !!off)
  if (el.hidden) { if (el._html) { el._html = ''; el.innerHTML = '' } return }
  const since = off && off.since ? I18n.time(off.since) : ''
  const around = off && off.scope === 'around', state = around ? 'protect' : off ? 'off' : 'on'
  const title = around ? t('enemiesProtectTitle', off.player || '') : off ? t('enemiesOffTitle') : t('enemiesTitle')
  const detail = around ? t('enemiesProtectSince', I18n.nb(off.radius || 0), since) : off ? t('enemiesOffSince', since) : t('enemiesNormalNote')
  // Three states, one at a time; the single action (kill those present) stays apart. The protection is set in place, without a window.
  const panel = admin ? S.ui.enemyPanel : null
  const seg = (id, label) => `<button type="button" class="${state === id ? 'on' : ''}" data-act="enemies" data-arg="${id}" aria-pressed="${state === id}" ${id === 'protect' ? `aria-expanded="${!!panel}"` : ''} ${lockedAttr()}>${t(label)}</button>`
  const tools = admin ? `<div class="enemy-acts"><div class="seg" role="group" aria-label="${esc(tt('enemiesTitle'))}">${seg('on', 'enemiesStateOn')}${seg('protect', 'enemiesStateProtect')}${seg('off', 'enemiesStateOff')}</div><button class="ghost" data-act="enemies" data-arg="all" ${lockedAttr()}>${t('enemiesKillAll')}</button></div>` : ''
  const form = panel ? `<div class="enemy-panel"><fieldset><legend>${t('enemiesPlayer')}</legend>${panel.players.map((p, i) => `<label class="pick"><input type="radio" name="en-player" value="${p.number}" ${(panel.chosen ? p.name === panel.chosen : i === 0) ? 'checked' : ''}><span>${esc(p.name || tt('playerN', I18n.nb(p.number)))}</span></label>`).join('')}</fieldset>
    <label class="reach"><span>${t('enemiesRadius')}</span><input id="en-radius" type="range" min="${panel.min}" max="${panel.max}" step="5" value="${panel.radius}"><output id="en-radius-out">${I18n.nb(panel.radius)} m</output></label>
    <div class="enemy-go"><button class="ghost" data-act="enemies" data-arg="close">${t('cancel')}</button><button class="primary" data-act="enemies" data-arg="protect-go" ${lockedAttr()}>${t('enemiesProtectGo')}</button></div>
    <p class="note">${t('enemiesProtectText')} ${t('enemiesCredit')}</p></div>` : ''
  const html = `<div class="atk"><span class="atk-ico enemy-ico">${ENEMY_ICON}</span><div class="atk-t"><h2>${title}</h2><p>${detail}</p></div>${tools}</div>${form}`
  if (el._html !== html) { const sel = focusSelector(el); el._html = html; el.innerHTML = html; if (sel) el.querySelector(sel)?.focus({ preventScroll: true }) }
}
async function enemiesAction(action, body = {}) {
  await api('/api/admin/enemies', { method: 'POST', body: { action, ...body } })
  S.ui.enemyPanel = null
  toast(tt('toastDone'))
  await loadStatus(); renderServer()
}
function askEnemies(arg) {
  if (arg === 'close') { S.ui.enemyPanel = null; paintEnemies(S.status); return }
  if (lockedGuard()) return
  const off = S.status.enemiesOff
  if (arg === 'on' && !off) { S.ui.enemyPanel = null; paintEnemies(S.status); return }
  if (arg === 'off' && off && off.scope !== 'around') return
  if (arg === 'on') { enemiesAction('on').catch(err => toast(errorText(err))); return }
  if (arg === 'all') {
    modal(tt('enemiesKillAll'), `<p>${t('enemiesKillAllText')}</p><p class="note">${t('enemiesCredit')}</p>`, [{ label: tt('cancel'), kind: 'ghost' },
      { label: tt('enemiesKillAll'), kind: 'caution', run: () => enemiesAction('kill-all') }])
    return
  }
  if (arg === 'off') {
    modal(tt('enemiesOff'), `<p>${t('enemiesOffText')}</p><p class="note">${t('enemiesCredit')}</p>`, [{ label: tt('cancel'), kind: 'ghost' },
      { label: tt('enemiesOff'), kind: 'caution', run: () => enemiesAction('off') }])
    return
  }
  if (arg === 'protect') openEnemyPanel().catch(err => toast(errorText(err)))
  if (arg === 'protect-go') {
    const el = $('#srv-enemies'), player = el.querySelector('[name="en-player"]:checked')
    if (player) enemiesAction('protect', { player: Number(player.value), radius: Number(el.querySelector('#en-radius').value) }).catch(err => toast(errorText(err)))
  }
}
async function openEnemyPanel() {
  if (S.ui.enemyPanel) { S.ui.enemyPanel = null; paintEnemies(S.status); return }
  const r = await api('/api/admin/enemies')
  const players = Array.isArray(r.players) ? r.players : [], rad = r.radius || { min: 5, max: 500, default: 30 }, off = S.status.enemiesOff
  if (!players.length) { toast(tt('enemiesNoPlayer')); return }
  const now = off && off.scope === 'around' ? off : null
  S.ui.enemyPanel = { players, min: rad.min, max: rad.max, radius: (now && now.radius) || rad.default, chosen: now && players.some(p => p.name === now.player) ? now.player : null }
  paintEnemies(S.status)
}
function paintAttack(s) {
  const el = $('#srv-attack'), info = attackInfo(), at = s.lastSaveAt
  const on = !!info
  S.attackFocus = info && info.x != null ? { x: info.x, y: info.y } : null
  paintLost(info)
  el.hidden = !on
  el.classList.toggle('lost', on && info.phase === 'lost')
  el.classList.toggle('won', on && info.phase === 'secured')
  if (!on) { if (el._html) { el._html = ''; el.innerHTML = '' } S.sigHist = null; S.atkInteg = null; S.atkHitAt = 0; return }
  if (!S.map && !S.mapTried) { S.mapTried = true; refreshMapData().catch(() => {}) }
  const nb = I18n.nb, c = info.core, key = c ? c.id : null
  const where = coreTextOf(c)
  let title, detail, extra = '', side = '', note = ''
  if (info.src === 'live') {
    // Live, as the game shows it to every player (attack.cjs): each step of the attack, the waves, the integrity, the outcome.
    const ph = info.phase
    const waves = info.wave ? t('attackWaveOf', nb(info.wave), nb(Math.max(info.wave, info.maxWaves || info.wave))) : ''
    if (ph === 'charging') { title = t('attackChargingTitle'); detail = where; note = t('attackWaitingNote') }
    else if (ph === 'gathering') { title = t('attackTitle'); detail = where + ' · ' + t('attackGathering'); side = `<div class="atk-hud">${sigBars(null, key)}</div>` }
    else if (ph === 'attack') {
      title = t('attackTitle')
      detail = [where, waves].filter(Boolean).join(' · ')
      // Third line: the aliens on their way, or at the core; red and blinking while the core loses integrity (a loss in the last
      // 10 s), fixed once it stops losing (the aliens may still be there), gone with the attack.
      const hit = info.integrity != null && S.atkInteg != null && info.integrity < S.atkInteg - 0.001
      if (hit) S.atkHitAt = Date.now()
      S.atkInteg = info.integrity
      const hot = S.atkHitAt && Date.now() - S.atkHitAt < 10000
      const state = info.moving ? t('attackMoving') : hot || (info.integrity != null && info.integrity < 0.999) ? t('attackAtCore') : ''
      extra = state ? `<p class="atk-state${hot && !info.moving ? ' hit' : ''}">${state}</p>` : ''
      // The HUD of the game right after the text: the integrity ring, then the alien signatures (Position stays at the end).
      side = `<div class="atk-hud">${integrityRing(info.integrity, G('HUDCommon/BaseAttack_CoreIntegrity'))}${sigBars(info.signature, key)}</div>`
    } else if (ph === 'ending') { title = t('attackTitle'); detail = where + ' · ' + t('attackEnding'); side = `<div class="atk-hud">${sigBars(null, key)}</div>` }
    else if (ph === 'secured') {
      const n = info.outcome && info.outcome.waves
      title = G('HUDCommon/BaseCoreSecured'); detail = where
      note = G('Dialogue/BaseAttack_Win_1')
      // Under the gauge's own two lines, a third one: the waves fought.
      side = `<div class="atk-hud">${sigText(G('HUDCommon/BaseAttack_TextNoHostileActivity'), 'calm', n ? t(n === 1 ? 'attackAfterWave1' : 'attackAfterWaves', nb(n)) : '')}</div>`
    } else {
      const k = c && c.level != null ? gameLevel(c.level) : 0
      title = G('HUDCommon/BaseCoreLost'); detail = where + (k ? ' · ' + t(k === 1 ? 'coreLostFoci1' : 'coreLostFoci', nb(k)) : '')
      note = G('Dialogue/BaseAttack_Lose_1') + ' ' + t('coreLostText'); side = `<div class="atk-hud">${sigText(G('HUDCommon/BaseAttack_TextNoSignal'), 'nosignal')}</div>`
    }
  } else if (info.src === 'roaming') {
    // Aliens attacking a core with no monolith (no target in the game): its infection read live near a player.
    title = t('attackRoamingTitle'); detail = where + ' · ' + t('attackRoamingText')
    side = `<div class="atk-hud">${integrityRing(info.integrity, G('HUDCommon/BaseAttack_CoreIntegrity'))}</div>`
  } else {
    // Same banner as the live one: the third line says where the values come from; the save has no alien
    // signature, the gauge stays at rest.
    title = t(info.phase === 'obelisk' ? 'attackObeliskTitle' : 'attackTitle')
    detail = [where, info.wave ? t('attackWaveOf', nb(info.wave), nb(Math.max(info.wave, info.maxWaves || info.wave))) : '', info.phase === 'obelisk' ? t('attackSoon') : ''].filter(Boolean).join(' · ')
    const from = info.live ? t('attackLive') : at ? t('attackFromSave', I18n.time(at)) : ''
    extra = from ? `<p class="atk-state src">${from}</p>` : ''
    side = `<div class="atk-hud">${integrityRing(info.integrity, G('HUDCommon/BaseAttack_CoreIntegrity'))}${sigBars(null, key)}</div>`
  }
  const html = `<div class="atk"><span class="atk-ico" aria-hidden="true"><img src="${attackLogo(info)}" width="28" height="28" alt=""></span>
    <div class="atk-t"><h2>${title}</h2><p>${detail}</p>${note ? `<small class="atk-note">${note}</small>` : ''}${extra}</div>${side}
    ${S.attackFocus ? `<button class="atk-btn" data-act="attackpos">${t('attackPosition')}</button>` : ''}</div>`
  if (el._html !== html) {
    // The bars of the gauge are kept as they are (a new wave or value paints the banner again): no empty row, no blink.
    const row = el.querySelector('.bars[data-sig] .row')
    el._html = html; el.innerHTML = html
    const fresh = el.querySelector('.bars[data-sig] .row')
    if (row && fresh) fresh.replaceWith(row)
    // The integrity ring slides from its last value to the new one (the banner is painted again at each new value).
    const arc = el.querySelector('#atk-ring-mask circle'), dash = arc ? arc.getAttribute('stroke-dasharray') : null
    if (arc && S.integDash && S.integDash !== dash) { arc.style.strokeDasharray = S.integDash; requestAnimationFrame(() => requestAnimationFrame(() => { arc.style.strokeDasharray = dash })) }
    S.integDash = dash
  }
}
// The cores lost, apart from the attack (which passes): they stay until their tumours are destroyed. One line each, with its place,
// its tumours and its own Position button. The core the attack banner already shows as lost is not repeated here.
function paintLost(info) {
  const el = $('#srv-lost')
  if (!el) return
  const shown = info && info.src === 'live' && info.phase === 'lost' && info.core ? info.core.id : null
  const lost = lostCores().filter(c => c.id == null || c.id !== shown)
  el.hidden = !lost.length
  if (!lost.length) { if (el._html) { el._html = ''; el.innerHTML = '' } return }
  if (!S.map && !S.mapTried) { S.mapTried = true; refreshMapData().catch(() => {}) }
  const nb = I18n.nb
  const rows = lost.map(c => {
    const k = c.kystes || 0
    return `<li><b>${coreTextOf(c)}</b>${k ? `<span>${t(k === 1 ? 'coreLostFoci1' : 'coreLostFoci', nb(k))}</span>` : ''}${c.x != null ? `<button class="atk-btn" data-act="corepos" data-arg="${c.x},${c.y}">${t('attackPosition')}</button>` : ''}</li>`
  }).join('')
  const html = `<div class="atk"><span class="atk-ico" aria-hidden="true"><img src="${CORE_LOST_LOGO}" width="28" height="28" alt=""></span>
    <div class="atk-t"><h2>${lost.length > 1 ? t('coreLostTitleN', nb(lost.length)) : t('coreLostTitle')}</h2><p>${t('coreLostText')}</p><ul class="lost-list">${rows}</ul></div></div>`
  if (el._html !== html) { el._html = html; el.innerHTML = html }
}
// Position of a place (a lost core): the map, centred on the nearest core marker.
// The Forgotten Engine on the map: its own marker, layer shown, card open (the place of an attack goes to the nearest base core: not here).
async function showReactorOnMap() {
  goto('map')
  if (inside()) await setPlace('island')
  if (!S.map) await refreshMapData()
  S.prefs.layers.reactor = true
  renderPanel(); updateMap()
  const m = S.map && S.map.markers.find(x => x.cat === 'reactor')
  const at = m || REACTOR_ENTRY
  GameMap.center(at.x, at.y, .018)
  if (m) { GameMap.select(m); showCard(m) }
}
function showPlaceOnMap(x, y) { S.attackFocus = { x, y }; S.placeOnly = true; return showAttackOnMap() }
async function showAttackOnMap() {
  const only = S.placeOnly; S.placeOnly = false
  goto('map')
  if (inside()) await setPlace('island')
  if (!S.map) await refreshMapData()
  S.prefs.layers.core = true; S.prefs.layers.monolith = true
  linkCores(); renderPanel(); updateMap()
  const f = S.attackFocus, m = S.map && ((!only && S.map.markers.find(x => x.cat === 'core' && x.attacked)) || (f && S.map.markers.filter(x => x.cat === 'core').sort((p, q) => Math.hypot(p.x - f.x, p.y - f.y) - Math.hypot(q.x - f.x, q.y - f.y))[0]))
  if (m) { GameMap.center(m.x, m.y, .018); GameMap.select(m); showCard(m) } else if (f) GameMap.center(f.x, f.y, .018)
}
function ensureServerSkeleton() {
  if ($('#srv-top')) return
  $('#view-server').innerHTML = `<div id="srv-own"></div><div id="srv-top"></div><h2 class="sect-t sect-world-head" id="sec-world-live"></h2><article class="block attackband reactorband" id="srv-reactor" role="status" hidden></article><article class="block attackband reactorband" id="srv-geoscan" role="status" hidden></article><article class="block attackband" id="srv-attack" role="alert" hidden></article><article class="block attackband lost" id="srv-lost" hidden></article><article class="block enemyband customband" id="srv-custom" role="note" hidden></article><article class="block enemyband" id="srv-enemies" hidden></article><article class="block waveband" id="srv-wave" aria-labelledby="wave-title" hidden><div id="wave-main"></div><div id="sounds" class="sounds" hidden></div></article><article class="block im-chat" id="srv-chat" hidden></article><div class="sections" id="mas"></div><div id="pool" hidden></div>`
  S.cards = new Map(); S.cardOrder = []
  if (S.cardObserver) S.cardObserver.disconnect()
  S.cardObserver = window.ResizeObserver ? new ResizeObserver(() => scheduleLayout()) : null
  if (S.cardObserver) S.cardObserver.observe($('#mas'))
  if (S.tileObserver) S.tileObserver.disconnect()
  S.tileObserver = window.ResizeObserver ? new ResizeObserver(() => fitLinkTiles()) : null
  if (S.tileObserver) S.tileObserver.observe($('#srv-top'))
}
function renderServer() {
  ensureServerSkeleton()
  const top = $('#srv-top')
  // Public site: the home page and the save in hand, then the cards of its world. No server, so no state nor live band.
  if (SITE) {
    Site.home(top)
    const shown = !!S.status && S.status.saveAvailable
    $('#sec-world-live').textContent = shown ? tt('secWorld') : ''; $('#sec-world-live').hidden = !shown
    syncCards(shown ? serverCards(S.status).filter(c => c.id !== 'players') : [])
    return
  }
  if (!S.status) { paintGrid(top, unavailableBlock(t('blockStatus'), 'wide'), null); syncCards([]); $('#srv-wave').hidden = true; return }
  const s = S.status
  const cfgNode = guarded(syncCfg, null)
  const own = S.ownSteamId && S.noAdmin && !isAdmin() ? `<div class="notice warn">${ownIdBlock()}</div>` : ''
  setHtml($('#srv-own'), own)
  paintGrid(top, cfgNode ? '<div data-keep="cfg"></div>' : guarded(() => stateBand(s), unavailableBlock(t('blockStatus'), 'wide')), cfgNode)
  guarded(fitLinkTiles)
  // The world: its title right after the server management, above the fire wave, the Forgotten Engine
  // and the attacks, which belong to it; the cards of the world follow without a second title.
  const wh = $('#sec-world-live'); if (wh.textContent !== t('secWorld')) wh.textContent = t('secWorld')
  guarded(paintReactor)
  guarded(paintGeoscan)
  guarded(() => paintAttack(s))
  guarded(() => paintCustom(s))
  guarded(() => paintEnemies(s))
  const wave = curWave(), ws = $('#srv-wave')
  ws.hidden = !wave
  if (wave) {
    collectAlertTimes(wave)
    guarded(() => paintWave($('#wave-main'), waveSection(s, wave)))
    const snd = $('#sounds')
    snd.hidden = !S.ui.soundsOpen
    if (snd.dataset.lang !== I18n.lang) paintSounds()
  } else S.alertTimes = {}
  guarded(InGame.paintChat)
  syncCards(serverCards(s))
  tickCountdowns()
}
// The colour of a line is the one the console shows: it comes from levels[i] (good, note, hold, warn, error), never from the words.
const LOG_STAGES = ['Setup', 'Steam', 'Verify', 'Launch', 'EOS', 'Archive', 'Players', 'Server', 'Web', 'Stop', 'Game']
const LOG_LEVELS = new Set(['good', 'note', 'hold', 'warn', 'error'])
// Line format: "date time | Stage   | message".
const logStage = line => { const p = line.split(' | '); return p.length >= 3 ? p[1].trim() : '' }
const logFilter = { stage: '', problems: false, q: '', hideGame: false }
function logRows() {
  const q = logFilter.q.trim().toLocaleLowerCase(I18n.lang)
  return S.admin.log.map((line, i) => ({ line, level: (S.admin.levels || [])[i] || '', stage: logStage(line) })).filter(r =>
    (!logFilter.stage || r.stage === logFilter.stage) && (!logFilter.problems || r.level === 'warn' || r.level === 'error') &&
    (!logFilter.hideGame || r.stage !== 'Game') && (!q || r.line.toLocaleLowerCase(I18n.lang).includes(q)))
}
// A public address in clear (IPv4, optional port) is blurred until hover or focus, so screenshots never leak it.
const blurIp = html => html.replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{2,5})?\b/g, m => `<span class="ip-blur" tabindex="0">${m}</span>`)
function logHtml() {
  if (!S.admin.log.length) return `<span class="dim">${t('logEmpty')}</span>`
  const rows = logRows()
  if (!rows.length) return `<span class="dim">${t('logNoMatch')}</span>`
  return rows.map(r => `<span class="lv-${LOG_LEVELS.has(r.level) ? r.level : 'plain'}">${blurIp(esc(r.line))}</span>`).join('\n')
}
function logControls() {
  const stages = [...new Set([...LOG_STAGES, ...S.admin.log.map(logStage).filter(Boolean)])]
  return `<div class="log-filters">
    <select id="log-stage" aria-label="${esc(tt('logStage'))}"><option value="">${t('logAllStages')}</option>${stages.map(x => `<option value="${esc(x)}" ${logFilter.stage === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
    <select id="log-level" aria-label="${esc(tt('logLevel'))}"><option value="all">${t('logLevelAll')}</option><option value="problems" ${logFilter.problems ? 'selected' : ''}>${t('logLevelProblems')}</option></select>
    <input id="log-search" type="search" placeholder="${esc(tt('logSearch'))}" aria-label="${esc(tt('logSearch'))}" value="${esc(logFilter.q)}" autocomplete="off">
    <button class="ghost" data-act="loghide" aria-pressed="${logFilter.hideGame}">${t(logFilter.hideGame ? 'logShowGame' : 'logHideGame')}</button></div>`
}
// Repaints only the lines. The view stays where the user put it, and sticks to the end only when it was already there.
const logOpen = () => !$('#modal').hidden && !!$('#modal .body .log')
function paintLog() {
  const pre = $('#modal .body .log')
  if (!pre || $('#modal').hidden) return
  const atEnd = pre.dataset.painted !== '1' || pre.scrollHeight - pre.scrollTop - pre.clientHeight < 24, top = pre.scrollTop
  pre.innerHTML = logHtml(); pre.dataset.painted = '1'
  pre.scrollTop = atEnd ? pre.scrollHeight : top
}

// Container log, in a large window (administrators): filters, follows the end while the window is open (refreshed every 5 s).
function askLog() {
  modal(tt('blockLog'), `${logControls()}<pre class="log" tabindex="0" aria-label="${esc(tt('blockLog'))}"></pre>
    <div class="log-foot"><p class="note">${t('logNote')}</p><button class="ghost" data-act="refreshlog">${t('refresh')}</button></div>`,
  [{ label: tt('close'), kind: 'ghost' }], { backdrop: true, size: 'xl' })
  paintLog()
  refreshLog()
}
const gameSettingsRows = gs => `<div class="gs-cols"><div class="rows compact">${GAME_SETTINGS.map(([k, key, kind]) => row(G('UICustomGame/' + key), settingValue(gs[k], kind))).join('')}</div>
    <div><h4>${t('cheatOptions')}</h4><div class="rows compact">${GAME_OPTIONS.map(([k, key, inv]) => row(G('UICustomGame/' + key), yesNo(inv ? !gs[k] : gs[k]))).join('')}</div></div></div>`
// A warning at the bottom left of a window, level with its buttons: the word in orange, then the text.
const footWarn = key => `<b class="warn-tag">${t('attention')}</b> ${t(key)}`
// A change of the save: on a server the game stops and starts again, and the save of before is kept as an archive; on the public site
// only the copy in the browser changes, and the visitor downloads it afterwards.
const editFoot = () => (SITE ? t('siteEditFoot') : footWarn(gameOnline() && playerCount() > 0 ? 'discoveryStopPlayers' : 'discoveryStop'))
const edited = (key, site) => (SITE ? site : key)
// Details of a world or of one of its archives (administration): summary with the wave and the game settings of that save, players,
// progress, and a small map with the base cores and the last places of the players. Read on demand by the server.
const WAVE_PHASES = ['wave_calm', 'wave_moving', 'wave_burnt', 'wave_night']
function saveDownload(world, kind, saveName, archive) {
  const params = new URLSearchParams({world,kind})
  if (saveName) params.set('save',saveName)
  if (archive) params.set('archive',archive)
  return `<a class="save-download" href="/api/admin/download?${esc(params.toString())}" target="_blank" rel="noopener">${t(kind === 'world' ? 'downloadWorld' : 'downloadSave')}</a>`
}
async function askSaveDetails(world, archive, saveName) {
  if (!world) return
  const d = await api(`/api/admin/save-summary?world=${encodeURIComponent(world)}${archive ? `&archive=${encodeURIComponent(archive)}` : ''}${saveName ? `&save=${encodeURIComponent(saveName)}` : ''}`)
  const tab = (id, label, on) => `<button type="button" class="me-tab ${on ? 'on' : ''}" role="tab" aria-selected="${on}" data-act="sdtab" data-arg="${id}">${label}</button>`
  const wave = d.wave ? `${t(WAVE_PHASES[d.wave.phase] || 'wave_calm')} <small>${t(d.wave.phase ? 'sdWaveEnds' : 'sdWaveNext', esc(I18n.duration(d.wave.left)))}</small>` : '—'
  const players = (d.players || []).map(p => {
    const lv = k => { const x = (p.skills || []).find(s => s.skill === k); return x ? I18n.nb(x.level) : '—' }
    return `<tr><td>${avatarHtml(p.name || '?', p.profession)} <b>${esc(p.name || tt('playerN', p.number))}</b></td><td>${profession(p.profession)}</td>${SKILLS.map(k => `<td class="num">${lv(k)}</td>`).join('')}<td class="num">${I18n.nb(p.lem)}</td></tr>`
  }).join('')
  const b = d.built || {}
  const title = archive ? tt('sdTitleArchive', world, I18n.dateTime(d.savedAt)) : tt('sdTitleWorld', world)
  const actions = [{ label: tt('close'), kind: 'ghost' }]
  if (!archive && S.admin.worlds.some(w => w.name === world && !w.active && !w.pending) && !settingsLocked()) {
    actions.push({ label: tt('prepareWorldSettings'), kind: 'primary', run: () => { setTimeout(() => askEditSavedWorld(world), 0) } })
  }
  modal(title, `<div class="sd"><div class="me-tabs" role="tablist">${tab('sum', t('sdSummary'), true)}${tab('players', G('Map/PlayersMainFilter_name'), false)}${tab('prog', t('sdProgress'), false)}${tab('map', t('sdMap'), false)}</div>
    <div class="me-panel" data-panel="sum"><div class="rows">${row(t('sdSavedAt'), esc(I18n.dateTime(d.savedAt)))}${d.playtime != null ? row(t('sdPlaytime'), esc(I18n.duration(d.playtime))) : ''}${row(t('sdWave'), wave)}${row(G('Map/PlayersMainFilter_name'), I18n.nb((d.players || []).length))}${row(t('colSize'), esc(I18n.size(d.sizeBytes)))}</div>
      ${saveDownload(world,archive ? 'archive' : 'save',saveName,archive)}
      <h4>${t('blockGameSettings')} · ${d.customGame ? t('settingsCustom') : t('settingsDefault')}</h4>${d.gameSettings ? gameSettingsRows(d.gameSettings) : `<p class="note">${t('unavailable')}</p>`}</div>
    <div class="me-panel" data-panel="players" hidden>${players ? `<div class="table-wrap"><table class="sd-players"><thead><tr><th>${G('Map/player_name')}</th><th>${t('sdProfession')}</th>${SKILLS.map(k => `<th class="num">${skillName(k)}</th>`).join('')}<th class="num">${t('lemTitle')}</th></tr></thead><tbody>${players}</tbody></table></div><p class="note">${t('sdNamesNote')}</p>` : `<p class="empty">${t('nobody')}</p>`}</div>
    <div class="me-panel" data-panel="prog" hidden><div class="rows">${d.dataPoints != null ? row(t('dataPoints'), I18n.nb(d.dataPoints)) : ''}
      ${row(t('geoActivated'), ofTotal(d.geoscanners.activated, d.geoscanners.total))}${row(t('basesSearched'), ofTotal(d.bases.searched, d.bases.total))}${row(t('depletedDeposits'), I18n.nb(d.depleted))}
      ${row(t('builtCores'), (d.baseCores || []).length ? `${I18n.nb(d.baseCores.length)} <small>· ${t('sdMaxLevel', gameLevel(Math.max(...d.baseCores.map(c => c.level))))}</small>` : '0')}
      ${row(t('builtProducing'), I18n.nb(b.producing || 0))}${row(t('builtHarvesting'), I18n.nb(b.harvesting || 0))}${row(t('builtEnergy'), I18n.nb(b.energy || 0))}</div>
      <h4>${G('InventoryUI/CorporationsTabTitle')}</h4><div class="rows compact">${(d.corporations || []).map(c => row(corporationName(c.name), level(c.level))).join('')}</div></div>
    <div class="me-panel" data-panel="map" hidden><div class="sd-map stage"><canvas tabindex="0" aria-label="${esc(tt('sdMap'))}"></canvas><div class="bubble" hidden></div>
      <div class="zoom"><button type="button" data-sdzoom="1.6" aria-label="${esc(tt('zoomIn'))}" title="${esc(tt('zoomIn'))}">+</button><button type="button" data-sdzoom="0.625" aria-label="${esc(tt('zoomOut'))}" title="${esc(tt('zoomOut'))}">−</button><button type="button" data-sdzoom="places" aria-label="${esc(tt('sdMapPlaces'))}" title="${esc(tt('sdMapPlaces'))}">◎</button><button type="button" data-sdzoom="fit" aria-label="${esc(tt('wholeMap'))}" title="${esc(tt('wholeMap'))}">⤢</button></div></div><p class="note">${t('sdMapNote')}</p></div></div>`,
  actions, { backdrop: true, size: 'xl', note: footWarn('settingsPerWorld') })
  saveDetailsMap(d)
}
// The whole map of a save, with the engine of the map page (its own instance): move, zoom, the base cores and the last places of the
// players of THAT save, the background of its reactor state. Framed at first on those places; closed with the window.
function saveDetailsMap(d) {
  const panel = $('#modal .sd-map'), cv = panel && panel.querySelector('canvas')
  if (!cv || !GameMap.create) return
  const map = GameMap.create()
  map.init(cv, { bubble: panel.querySelector('.bubble') })
  const r = d.reactor, on = !!r && r.forgotten_Engine && r.forgotten_Engine !== 'Inactive'
  map.setBackground(S.prefs.bg === 'r1' || S.prefs.bg === 'r2' ? S.prefs.bg : on ? 'r2' : 'r1')
  map.setMode({ fog: aspect(), icons: iconsMode() })
  const markers = (d.baseCores || []).filter(c => c.x != null).map(c => ({ x: c.x, y: c.y, cat: 'core', state: null, color: LAYER.core.color,
    title: c.name || tt('coreTitle'), sub: tt('levelN', gameLevel(c.level)) }))
  const players = (d.players || []).filter(p => p.position).map(p => ({ x: p.position.x, y: p.position.y, name: p.name || tt('playerN', p.number), sub: tt('sdLastPlace'), live: false }))
  map.setData({ markers, players })
  const places = [...markers, ...players]
  const frame = () => {
    if (!places.length) return map.fit()
    const xs = places.map(p => p.x), ys = places.map(p => p.y)
    map.frame([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)])
  }
  frame()
  panel.querySelector('.zoom').addEventListener('click', e => {
    const b = e.target.closest('button[data-sdzoom]'); if (!b) return
    const z = b.dataset.sdzoom
    if (z === 'fit') map.fit(); else if (z === 'places') frame(); else map.zoom(Number(z))
  })
  modalCleanup = () => map.destroy()
}

// Game settings of the world, for everyone. An administrator changes them from here (settings mode).
function askGameSettings() {
  const s = S.status || {}, gs = s.gameSettings
  if (!gs) return
  const st = gameState(), canEdit = isAdmin() && !settingsLocked() && (st === 'online' || st === 'stopped')
  modal(tt('blockGameSettings'), `<p class="note">${gs.bCustomGameSettingsApplied ? t('settingsCustom') : t('settingsDefault')}${s.gameSettingsSource === 'save' ? ` <span class="tag">${t('settingsFromSave')}</span>` : ''}</p>
    <div class="gs-cols"><div class="rows compact">${GAME_SETTINGS.map(([k, key, kind]) => row(G('UICustomGame/' + key), settingValue(gs[k], kind))).join('')}</div>
    <div><h4>${t('cheatOptions')}</h4><div class="rows compact">${GAME_OPTIONS.map(([k, key, inv]) => row(G('UICustomGame/' + key), yesNo(inv ? !gs[k] : gs[k]))).join('')}</div></div></div>
    ${canEdit ? `<p class="note">${t('settingsModeDesc')}</p>` : ''}`,
  canEdit ? [{ label: tt('close'), kind: 'ghost' }, { label: tt('gsEdit'), kind: 'primary', run: async () => { setTimeout(askSettingsMode, 0) } }] : [{ label: tt('close'), kind: 'ghost' }],
  { backdrop: true, wide: true, note: footWarn('settingsPerWorld') })
}

// ---- Settings mode: enter, edit, apply or cancel --------------------------------------------------------------------
// The administrator puts the game on its start map (no world loaded), edits the game settings of the world, then applies (the world reloads
// with the new values) or cancels. The form lives in ONE persistent node (S.cfg.node): renderServer never redraws it (see paintGrid), only
// paintCfg() does, when the data arrive or the language changes. The form keeps the draft across repaints.
function cfgFormHtml() {
  const c = S.cfg, g = (S.status && S.status.game) || {}
  const until = g.settingsUntil ? `<p class="note"><span class="countdown" data-until="${esc(g.settingsUntil)}" data-key="settingsReturnsIn">${esc(countdownText(g.settingsUntil, 'settingsReturnsIn'))}</span></p>` : ''
  // Left: state, delay, count, wave notice, warning, Apply and Cancel. Right: the fields in two balanced columns.
  return `<div class="setband"><div class="set-left">
      <div class="state cfg" data-cfg-state><i></i><div><b data-cfg-title></b><small data-cfg-detail></small></div></div>
      ${until}
      <p class="cfg-count" role="status" data-cfg-count></p>
      <p class="notice cyan" role="note" data-cfg-wave hidden></p>
      <p class="notice warn" role="note">${t(c.custom ? 'cfgWarnAlready' : 'cfgWarn')}</p>
      <p class="notice cfg-applying" role="status" hidden>${t('cfgApplying')}</p>
    </div>
    ${c.form.html({ className: 'set-fields', intro: t('cfgIntro') })}
    <div class="buttons cfg-bar set-bar"><button class="ghost" data-act="cfgcancel">${t('cancel')}</button><button class="primary" data-act="cfgapply" disabled>${t('cfgApply')}</button></div></div>`
}
// The only place that rewrites the content of the form node.
function paintCfg() {
  const c = S.cfg, n = c.node
  if (!n) return
  const title = `<h2>${t('cfgBandTitle')}${c.world ? ' · ' + esc(c.world) : ''}</h2>`
  let body
  if (c.error) body = `${title}<p class="notice bad" role="alert">${esc(c.error)}</p><div class="buttons"><button data-act="cfgretry">${t('cfgRetry')}</button><button class="ghost" data-act="cfgcancel">${t('cancel')}</button></div>`
  else if (!c.form) body = `${title}<p class="note">${t('loading')}</p><div class="buttons"><button class="ghost" data-act="cfgcancel">${t('cancel')}</button></div>`
  else body = title + cfgFormHtml()
  n.innerHTML = body
  const fields = n.querySelector('.cfg-form')
  if (fields) c.form.bind(fields, cfgRefresh)
  dyn(n)
  c.frozen = null
  cfgRefresh()
}
// "With Often, the next fire wave will arrive in 57 s": the time since the last wave is kept (`wave` of GET /api/admin/game-settings).
function cfgWaveText(changes) {
  const c = S.cfg, w = c.wave
  const change = changes.find(d => d.field.key === 'fireWaveFrequency')
  if (!w || w.inWave || typeof w.elapsed !== 'number' || !change) return ''
  const v = change.after, wait = w.waits && w.waits[v]
  if (typeof wait !== 'number') return ''
  const text = GameSettingsForm.valueText(change.field, v), left = wait - w.elapsed
  return left > 0 ? tt('cfgWaveIn', text, I18n.duration(left)) : tt('cfgWaveNow', text)
}
// Derived state (highlights, count, buttons), updated in place after each edit.
function cfgRefresh() {
  const c = S.cfg, n = c.node
  const fields = n?.querySelector('.cfg-form')
  if (!fields) return
  const changes = c.form.differences(), applying = settingsPhase() === 'applying', frozen = c.busy || applying
  c.form.refresh(fields)
  n.querySelector('[data-cfg-count]').textContent = changes.length ? tt('unsavedChanges', changes.length) : tt('cfgNoChanges')
  const wn = n.querySelector('[data-cfg-wave]'), wt = cfgWaveText(changes)
  wn.hidden = !wt; wn.textContent = wt
  const stEl = n.querySelector('[data-cfg-state]')
  stEl.className = 'state ' + (applying ? 'cfg-wait' : 'cfg')
  n.querySelector('[data-cfg-title]').textContent = settingsLabel() || tt('state_settings')
  n.querySelector('[data-cfg-detail]').textContent = settingsDetail() || ''
  n.querySelector('[data-act="cfgapply"]').disabled = frozen || !changes.length || c.form.hasErrors
  n.querySelector('[data-act="cfgcancel"]').disabled = frozen
  n.querySelector('.cfg-applying').hidden = !applying
  if (c.frozen !== frozen) { c.frozen = frozen; n.querySelectorAll('[data-cfg]').forEach(i => { i.disabled = frozen }) }
}
async function loadCfg() {
  const c = S.cfg, gen = c.gen
  c.loading = true; c.error = null
  try {
    // Just after the start map comes up, the game control service may not answer yet (seen on the real server):
    // a few quiet tries, 3 s apart, before an error is shown.
    let r = null
    for (let i = 0; ; i++) {
      try { r = await api('/api/admin/game-settings'); break }
      catch (e) { if (c.gen !== gen) return; if (i >= 4 || (e && e.status && e.status < 500 && e.status !== 409)) throw e; await new Promise(done => setTimeout(done, 3000)); if (c.gen !== gen) return }
    }
    if (c.gen !== gen) return
    c.world = r.world || ((S.status.game && S.status.game.world) || '')
    c.form = new GameSettingsForm(r.settings || {}, Array.isArray(r.schema) ? r.schema : [])
    c.custom = !!r.customGame; c.wave = r.wave && typeof r.wave === 'object' ? r.wave : null
  } catch (e) {
    if (c.gen !== gen) return
    c.error = errorText(e)
  } finally { if (c.gen === gen) c.loading = false }
  paintCfg()
}
function resetCfg() {
  const c = S.cfg
  Object.assign(c, { node: null, gen: c.gen + 1, loading: false, error: null, world: '', form: null, custom: false, wave: null, busy: false, done: false, frozen: null })
}
// Called at each repaint of the server view: creates, keeps or drops the form node. Returns the node to keep, or null.
function syncCfg() {
  const c = S.cfg, ph = settingsPhase()
  if (!(isAdmin() && (ph === 'ready' || (ph === 'applying' && c.node)))) {
    if (c.node) { if (!c.done && c.form?.differences().length) toast(tt('cfgEnded')); resetCfg() }
    return null
  }
  if (!c.node) {
    c.node = document.createElement('article')
    c.node.className = 'block cfg-card'; c.node.id = 'cfg-card'
    paintCfg()
  }
  if (ph === 'ready' && !c.form && !c.loading && !c.error) loadCfg()
  const g = S.status.game, until = c.node.querySelector('.countdown[data-until]')
  if (until) { until.parentNode.hidden = !g.settingsUntil; if (g.settingsUntil) until.dataset.until = g.settingsUntil }
  cfgRefresh()
  return c.node
}
const lockedGuard = () => { if (!settingsLocked()) return false; toast(tt('settingsLockedShort')); return true }
function askSettingsMode() {
  if (lockedGuard()) return
  const n = playerCount(), stopped = gameState() !== 'online'
  modal(tt('settingsModeTitle'), `<p>${t('settingsModeText')}</p><ul class="plain"><li>${t(stopped ? 'settingsModeStarts' : 'settingsModeSaves')}</li><li>${t('settingsModeNobody')}</li><li>${t('settingsModeAuto', I18n.unit(15, 'minute'))}</li></ul>${n ? `<p class="notice warn">${t('settingsModePlayers', n)}</p>` : ''}`, [{ label: tt('cancel'), kind: 'ghost' }, {
    label: tt('confirm'), kind: n ? 'caution' : 'primary',
    run: async () => {
      await api('/api/admin/game-settings/mode', { method: 'POST', body: {} })
      toast(tt('state_settingsEntering')); await loadStatus(); renderAll()
    },
  }], { note: footWarn('settingsPerWorld') })
}
function gameSettingChangesHtml(form) {
  return `<ul class="changes">${form.differences().map(({ field, before, after }) => `<li><span>${esc(GameSettingsForm.label(field.key))}</span><b>${esc(GameSettingsForm.valueText(field, before))} → ${esc(GameSettingsForm.valueText(field, after))}</b></li>`).join('')}</ul>`
}
function askCfgApply() {
  const c = S.cfg
  const form = c.form, changes = form?.differences()
  if (c.busy || !changes?.length || form.hasErrors) return
  modal(tt('cfgApplyTitle'), `<p>${t('cfgApplyText', c.world)}</p>${gameSettingChangesHtml(form)}<p class="notice warn">${t(c.custom ? 'cfgWarnAlready' : 'cfgWarn')}</p>`, [{ label: tt('cfgKeepEditing'), kind: 'ghost' }, {
    label: tt('cfgApply'), kind: 'primary',
    run: async () => {
      const settings = form.editableValues()
      c.busy = true; cfgRefresh()
      try { await api('/api/admin/game-settings/apply', { method: 'POST', body: { settings } }) } catch (e) {
        c.busy = false; cfgRefresh()
        if (e instanceof ApiError && ['game_refused', 'not_in_settings_mode'].includes(e.code)) loadStatus().then(renderAll, () => {})
        if (e instanceof ApiError && e.code === 'game_refused') throw new UserError(tt('err_settingsRefused'))
        if (e instanceof ApiError && e.code === 'invalid_settings' && e.data && form.schema.some(f => f.key === e.data.field)) { form.invalid[e.data.field] = true; cfgRefresh() }
        throw e
      }
      c.done = true
      toast(tt('cfgAppliedToast')); await loadStatus(); renderAll()
    },
  }])
}
function askCfgCancel() {
  const c = S.cfg
  const lost = c.form?.differences().length ? `<p class="notice warn">${t('cfgCancelLost')}</p>` : ''
  modal(tt('cfgCancelTitle'), `<p>${t('cfgCancelText')}</p>${lost}`, [{ label: tt('cfgKeepEditing'), kind: 'ghost' }, {
    label: tt('confirm'), kind: 'primary',
    run: async () => {
      c.busy = true; cfgRefresh()
      try { await api('/api/admin/game-settings/cancel', { method: 'POST', body: {} }) } catch (e) {
        c.busy = false; cfgRefresh()
        if (e instanceof ApiError && e.code === 'not_in_settings_mode') loadStatus().then(renderAll, () => {})
        throw e
      }
      c.done = true
      toast(tt('toastDone')); await loadStatus(); renderAll()
    },
  }])
}

// Window of a corporation, close to the corporation status screen of the game: logo, description, level and progress to
// the next one, the next milestone with its rewards, the milestones already reached (history, unfolded on demand) and the
// later ones, locked. The levels come from the game data (web/assets/data/corporations.json, read once); the level and
// the reputation of the world come from the save. Without that file, the short view of before.
let corpData = null, corpDataAsked = null
async function loadCorpData() {
  if (corpData) return corpData
  if (!corpDataAsked) corpDataAsked = fetch('/assets/data/corporations.json', { credentials: 'same-origin' }).then(r => (r.ok ? r.json() : null)).catch(() => null)
  corpData = await corpDataAsked
  if (!corpData) corpDataAsked = null
  return corpData
}
// A text of the game data in the language chosen (12 languages of the game since 15 December 2026), else English, else French.
const loc = o => (o && typeof o === 'object' ? o[I18n.lang] || o.en || o.fr || '' : '')
const corpIcon = (icon, label) => (icon ? `<img src="${esc(icon)}" width="40" height="40" alt="" loading="lazy">` : `<span class="noicon" aria-hidden="true">${esc(String(label || '?').slice(0, 1))}</span>`)
// Blueprints that give reputation points at a level (recipes of the game that turn an item into points, measured 14 December 2026).
const repItemsHtml = list => `<ul class="rewards">${list.map(i => `<li class="reward" title="${esc(loc(i.name) || i.id)}">${corpIcon(i.icon, loc(i.name))}<span>${esc(loc(i.name) || i.id)} <b class="pts">+${I18n.nb(i.points)}</b></span></li>`).join('')}</ul>`
const FEATURE_COLLECTION = { BuildingDrone: 'BuildingDroneCollection', Map: 'MapCollection', Dash: 'DashCollection', Grenade: 'GrenadeCollection', MedTool: 'MedToolCollection', BiggerInventory: 'InventorySlotsCollection' }
function rewardsHtml(lv, repAtLevel = []) {
  const cells = []
  const cell = (icon, name, extra = '') => cells.push(`<li class="reward" title="${esc(name)}">${corpIcon(icon, name)}<span>${esc(name)}${extra}</span></li>`)
  for (const b of lv.buildings || []) cell(b.icon, loc(b.name) || b.id)
  for (const u of lv.upgrades || []) cell(u.icon, loc(u.name) || u.id, ` <small>${t('corpUpgrade')}</small>`)
  for (const i of lv.items || []) cell(i.icon, loc(i.name) || i.id, i.amount > 1 ? ` <small>× ${I18n.nb(i.amount)}</small>` : '')
  // A feature of the level (dash, grenade, map…) is also given as a collection with its name and icon: shown once, as the
  // collection. The inventory slots go with the inventory collection (the grenade was shown twice).
  const cols = new Set((lv.collections || []).map(c => c.id))
  for (const c of lv.collections || []) cell(c.icon, loc(c.name) || c.id, c.id === 'InventorySlotsCollection' && lv.inventorySlots > 0 ? ` <small>${t('corpSlots', I18n.nb(lv.inventorySlots))}</small>` : '')
  for (const f of lv.features || []) if (!cols.has(FEATURE_COLLECTION[f])) cells.push(`<li class="reward feat"><span class="noicon" aria-hidden="true">★</span><span>${esc(String(f).replace(/([a-z])([A-Z])/g, '$1 $2'))}</span></li>`)
  if (lv.inventorySlots > 0 && !cols.has('InventorySlotsCollection')) cells.push(`<li class="reward feat"><span class="noicon" aria-hidden="true">+</span><span>${t('corpSlots', I18n.nb(lv.inventorySlots))}</span></li>`)
  const rewards = cells.length ? `<ul class="rewards">${cells.join('')}</ul>` : `<p class="note">${t('corpNoReward')}</p>`
  return rewards + (repAtLevel.length ? `<p class="ms-sub">${t('corpLevelBlueprints')}</p>${repItemsHtml(repAtLevel)}` : '')
}
function corporationDetails(c) {
  const id = CORP_ID[c.name], lvNow = Math.max(0, Number(c.level) || 0)
  const data = corpData
  const d = data && Array.isArray(data.corporations) ? data.corporations.find(x => x.id === c.name) : null
  const logo = id ? `<img class="corp-logo" src="/assets/corporations/${id}-128.png" width="72" height="72" alt="">` : ''
  if (!d || !Array.isArray(d.levels) || !d.levels.length) {
    const val = v => (typeof v === 'number' ? I18n.nb(v) : '—')
    return `<div class="corp-top">${logo}<div><b class="corp-lv">${level(c.level)}</b></div></div>
      <div class="rows">${row(t('corpReputation'), val(c.reputation))}${row(t('corpRewards'), val(c.rewardsClaimed))}${row(t('corpBuildings'), val(c.upgradedBuildings))}</div>
      <p class="note">${t('corpSoon')}</p>`
  }
  const levels = [...d.levels].sort((a, b) => a.level - b.level), maxLv = levels[levels.length - 1].level
  const next = levels.find(l => l.level === lvNow + 1)
  const rep = Number(c.reputation) || 0
  const progress = next && next.reputationRequired > 0
    ? `<div class="corp-progress"><div class="bar"><i style="width:${Math.min(100, 100 * rep / next.reputationRequired)}%;background:var(--green)"></i></div><span>${t('corpToNext', I18n.nb(rep), I18n.nb(next.reputationRequired), next.level)}</span></div>`
    : `<p class="note">${t('corpMax')}</p>`
  const done = levels.filter(l => l.level <= lvNow), later = levels.filter(l => l.level > lvNow + 1)
  const allRep = Array.isArray(d.reputationItems) ? d.reputationItems : []
  const repAt = n => allRep.filter(i => Number(i.level) === n)
  const milestone = (l, state) => `<details class="ms ${state}" data-level="${l.level}" ${state === 'next' ? 'open' : ''}><summary><span class="ms-mark" aria-hidden="true">${state === 'done' ? '✓' : state === 'next' ? '●' : '🔒︎'}</span><b>${level(l.level)}</b>${l.reputationRequired ? `<small>${t('corpPoints', I18n.nb(l.reputationRequired))}</small>` : ''}</summary>${rewardsHtml(l, repAt(l.level))}</details>`
  // Current blueprints: those of the level the corporation is at in this world (the highest level below when it has none).
  const repLevels = [...new Set(allRep.map(i => Number(i.level)))].filter(n => n <= lvNow).sort((a, b) => b - a)
  const current = repLevels.length ? repAt(repLevels[0]) : []
  const repItems = current.length ? `<h4>${t('corpReputationItems')}</h4>${repItemsHtml(current)}` : ''
  return `<div class="corp-head">${logo}<div><p class="corp-desc">${esc(loc(d.description))}</p><b class="corp-lv">${level(lvNow)}${lvNow >= maxLv ? ` <small>${t('corpMaxShort')}</small>` : ''}</b>${progress}</div></div>
    ${next ? `<h4>${t('corpNextMilestone')}</h4>${milestone(next, 'next')}` : ''}
    ${repItems}
    ${done.length ? `<h4>${t('corpDone', I18n.nb(done.length))}</h4><div class="ms-list">${[...done].reverse().map(l => milestone(l, 'done')).join('')}</div>` : ''}
    ${later.length ? `<h4>${t('corpLater')}</h4><div class="ms-list">${later.map(l => milestone(l, 'later')).join('')}</div>` : ''}`
}

async function askCorp(name) {
  const world = S.status?.game?.world || ''
  await loadCorpData()
  if ((S.status?.game?.world || '') !== world) return
  const c = worldProgress(S.status || {}).corporations.find(x => x.name === name)
  if (!c) return
  const title = CORPORATIONS[name] ? I18n.gt('CorporationsName/' + CORPORATIONS[name]) : name === 'StartingCorporation' ? I18n.gt('CorporationsName/TutorialCorp') : tt('startingCorp')
  modal(title, `<div data-world-corp="${esc(name)}" data-world="${esc(world)}"></div>`,
    [{ label: tt('close'), kind: 'ghost' }], { backdrop: true, wide: true })
  refreshCorporationWindow()
}

function refreshCorporationWindow() {
  const panel = $('#modal:not([hidden]) [data-world-corp]')
  if (!panel) return
  const c = worldProgress(S.status || {}).corporations.find(x => x.name === panel.dataset.worldCorp)
  if ((S.status?.game?.world || '') !== panel.dataset.world || !c) { closeModal(); return }
  const key = JSON.stringify(c)
  if (panel.dataset.progress === key) return
  const details = new Map([...panel.querySelectorAll('details')].map(d => [d.dataset.level, d.open]))
  const box = panel.closest('.box'), top = box.scrollTop
  panel.innerHTML = corporationDetails(c)
  for (const d of panel.querySelectorAll('details')) {
    if (details.has(d.dataset.level)) d.open = details.get(d.dataset.level)
  }
  panel.dataset.progress = key
  box.scrollTop = top
}

// ---- Map view ------------------------------------------------------------------------------------------------------------
const canWhole = () => isAdmin() || (S.map && S.map.whole)
const wholeShown = () => S.prefs.fog === 'whole' && canWhole()
const shownRings = () => wholeShown() ? S.map.wholeRings : S.map.rings
const reactorActive = () => reactorOn()
const background = () => S.prefs.bg === 'auto' ? (reactorActive() ? 'r2' : 'r1') : S.prefs.bg
// Icons of the map: the person's own choice, else the default chosen by the administrators.
const iconsMode = () => S.prefs.icons || (((S.me && S.me.iconsDefault) || (S.map && S.map.iconsDefault)) === 'game' ? 'game' : 'ui')
const aspect = () => S.prefs.aspect || (((S.me && S.me.fogDefault) || (S.map && S.map.fogDefault)) === 'black' ? 'black' : 'light')
function fogSource() {
  const f = S.prefs.fog
  // The discovery being drawn by hand (public site): the copy the brush paints on.
  if (S.brush) return { grid: S.brush.grid, name: S.brush.name, share: SaveFog.share(S.brush.grid) }
  if (f === 'whole' && canWhole()) return { grid: null, name: '', share: 0 }
  if (f.startsWith('p:') && isAdmin()) {
    const o = S.others[f.slice(2)]
    if (o) return o
  }
  return { grid: S.meGrid || EMPTY_GRID, name: (SITE && S.me ? S.me.name : S.user.name) || '', share: S.me ? S.me.share : 0 }
}
let pointCache = null
function visiblePoints() {
  const src = fogSource(), key = S.prefs.fog + (S.map ? S.lastMapLoad : 0)
  if (pointCache && pointCache.key === key) return pointCache.list
  const list = S.map.points.filter(p => !p.indoor && (!src.grid || discovered(src.grid, p.x, p.y)))
  pointCache = { key, list }
  return list
}
// Base cores: level and upgrade from the save (same place), the monolith the attacks come from (the nearest one), and the attack in
// progress. Essay of 14 December 2026: an attack starts as soon as a core reaches level 1; the game logs nothing and does not save,
// so the infection of the cores near a player is read live (0, then up to 3 = core lost; integrity shown by the game = 1 - infection/3)
// and the save gives the rest (NoAttack, ObeliskVisualizationAttackEffect = the monolith wakes up, CooldownAfterAttack = over).
// Nothing alien is shown while the game is not online: no attack can run then.
const nearSaved = (list, x, y) => (Array.isArray(list) ? list.find(k => k.x != null && Math.hypot(k.x - x, k.y - y) < 150) : null) || null
// A core of the save by its id, with its level as the game has it now when the list of cores is read live; or what is known of it.
// The base cores as they are now. Read live, the list of the game decides: a core destroyed since the save is gone, a
// new one is there with its level and its place; the save only adds what the game does not list (name, tumours). Else, the save.
function currentCores() {
  const w = (S.status && S.status.world) || {}, saved = Array.isArray(w.baseCores) ? w.baseCores : [], L = S.status && S.status.attackLive
  if (!L || !Array.isArray(L.cores)) return saved
  return L.cores.map(k => {
    const c = saved.find(s => s.id === k.id)
    return { ...(c || { name: null }), foci: k.lost ? c?.foci || 0 : 0, id: k.id, x: k.x ?? c?.x ?? null, y: k.y ?? c?.y ?? null, level: k.level, upgradingTo: k.upgradingTo, infection: k.lost, infectionLevel: k.lost ? 3 : 0 }
  })
}
// Every live core has its place: only then can the map say that a core of the save no longer exists.
const CORE_RED = '#ff5a4d'
const coresPlaced = () => { const L = S.status && S.status.attackLive; return !!L && Array.isArray(L.cores) && L.cores.length > 0 && L.cores.every(k => k.x != null) }
const liveCore = id => { const L = S.status && S.status.attackLive; return L && Array.isArray(L.cores) ? L.cores.find(k => k.id === id) || null : null }
function coreById(id) {
  if (id == null) return null
  const l = liveCore(id), c = currentCores().find(k => k.id === id)
  if (c) return c
  return { id, level: l ? l.level : null, x: null, y: null }
}
function attackInfo() {
  const s = S.status
  if (!s || gameState() !== 'online') return null
  const w = s.world || {}, a = w.baseAttack || {}, saved = currentCores(), live = Array.isArray(s.coresLive) ? s.coresLive : []
  // The core being hit now, as the game shows it near a player.
  const hit = live.filter(c => c.infection > 0.005 && c.infection < 2.995).sort((p, q) => q.infection - p.infection)[0]
  const roaming = () => { const core = nearSaved(saved, hit.x, hit.y); return { src: 'roaming', phase: 'roaming', live: true, core: core ? coreById(core.id) : null, x: hit.x, y: hit.y, integrity: 1 - hit.infection / 3 } }
  // Read live (console commands of the server on): the game decides, a save never brings back an attack that is over. No phase: the
  // list of cores is known, the attack is not (late reading, nobody connected).
  const L = s.attackLive
  if (L && L.phase) {
    if (L.phase === 'none') {
      // No monolith attack: aliens may still attack a core near a player (roaming aliens).
      return hit ? roaming() : null
    }
    const core = coreById(L.core)
    return { src: 'live', phase: L.phase, live: true, core, x: core && core.x != null ? core.x : null, y: core && core.y != null ? core.y : null,
      integrity: L.integrity, signature: L.signature, wave: L.wave || null, maxWaves: L.maxWaves, moving: L.moving, outcome: L.outcome }
  }
  const running = !!(a.state && a.state !== 'NoAttack' && a.state !== 'CooldownAfterAttack')
  // The attack is not read live (game just started, save being written): without one in the save either, these are aliens with no monolith.
  if (hit && !running) return roaming()
  if (hit) {
    const core = nearSaved(saved, hit.x, hit.y)
    return { phase: 'attack', live: true, core, x: hit.x, y: hit.y, integrity: 1 - hit.infection / 3, wave: a.wave, maxWaves: a.maxWaves }
  }
  if (!running) return null
  const core = saved.find(k => k.id === a.target) || null
  const lc = core && core.x != null ? live.find(c => Math.hypot(c.x - core.x, c.y - core.y) < 150) : null
  const inf = lc ? lc.infection : core ? Number(core.infectionLevel) || 0 : null
  return { phase: a.state === 'ObeliskVisualizationAttackEffect' ? 'obelisk' : 'attack', live: !!lc, core, x: core ? core.x : null, y: core ? core.y : null,
    integrity: inf == null ? null : Math.max(0, 1 - inf / 3), wave: a.wave, maxWaves: a.maxWaves }
}
const attackActive = () => !!attackInfo()
// The logo of the monolith is for its attacks only. The rest is told by the pictures the game has for a base core: the core itself (aliens
// with no monolith), infected (lost, whatever took it), secured.
const CORE_LOST_LOGO = '/assets/icons/coreInfected.png'
const attackLogo = info => (info.src === 'roaming' ? '/assets/icons/baseCore.png' : info.phase === 'lost' ? CORE_LOST_LOGO : info.phase === 'secured' ? '/assets/icons/coreSecured.png' : '/assets/icons/obelisk.png')
/** Lost at the time of the save: infected, or with tumours still around it. */
const savedLost = c => Boolean(c.infection || Number(c.infectionLevel) >= 2.995 || Number(c.foci) > 0)
// Cores lost to an attack (infection 3, tumours to destroy), from the save, and live when the game has just lost one near a player.
function lostCores() {
  const s = S.status
  if (!s || gameState() !== 'online') return []
  const w = s.world || {}, saved = Array.isArray(w.baseCores) ? w.baseCores : []
  // Read live, the list of cores alone decides which ones are lost: a core reclaimed since the save is no longer lost, whatever tumours
  // the save still holds (31 December 2026: repaired, it stayed lost on the page until the next save), and a core just lost is, whatever
  // the save says. Its tumours come from the save only (InfectedBaseCoreLocalSpawners): as many as the game level of the core (HUD of
  // the game); a core lost since the last save shows no number until the next one.
  const L = s.attackLive
  if (L && Array.isArray(L.cores)) {
    return L.cores.filter(k => k.lost).map(k => {
      const c = saved.find(x => x.id === k.id)
      return { ...(c || { id: k.id }), x: k.x ?? c?.x ?? null, y: k.y ?? c?.y ?? null, level: k.level, kystes: c && savedLost(c) ? gameLevel(k.level) : 0 }
    })
  }
  const out = saved.filter(savedLost).map(c => ({ ...c, kystes: gameLevel(c.level) }))
  for (const l of Array.isArray(s.coresLive) ? s.coresLive : []) {
    if (l.infection < 2.995) continue
    const c = nearSaved(saved, l.x, l.y)
    if (!(c && out.some(o => o.id === c.id))) out.push(c || { id: null, level: null, x: l.x, y: l.y, foci: 0 })
  }
  return out
}
// A base core whose equipment exceeds its cooling capacity (read live for every core, even far from the players).
const coreOverloaded = id => { const k = liveCore(id); return !!k && !!k.capacity && k.used > k.capacity }
// How a core cools after a fire wave, read near a player (1 January 2027, build 27247824): the fire sets its heat to 600, which holds
// until the fire has passed, then goes down by 20 a second, or by 1 a second for an overloaded core (10 minutes instead of 30 seconds).
// null: no heat, or not read. {waiting} while the fire passes, else {until}: when it will be cold again (ms).
function coreCooling(near, overloaded, wave) {
  if (!near || !(near.heat > 0) || !Number.isFinite(near.heatAt)) return null
  if (wave && wave.inProgress !== false && ['Moving', 'Fadeout'].includes(wave.stage)) return { waiting: true }
  return { until: near.heatAt + near.heat / (overloaded ? 1 : 20) * 1000 }
}
function linkCores() {
  if (!S.map) return
  const w = (S.status && S.status.world) || {}, saved = currentCores(), a = w.baseAttack, placed = coresPlaced()
  const monoliths = S.map.markers.filter(m => m.cat === 'monolith')
  const nearest = (x, y) => monoliths.reduce((b, m) => { const d = Math.hypot(m.x - x, m.y - y); return !b || d < b.d ? { m, d } : b }, null)
  for (const m of monoliths) m.active = false
  // The Forgotten Engine pulses on the map while its sequence runs (live).
  const rx = reactorRunning()
  for (const m of S.map.markers) if (m.cat === 'reactor') m.active = rx
  const info = attackInfo(), lost = lostCores()
  for (const m of S.map.markers.filter(x => x.cat === 'core')) {
    const c = saved.find(k => k.x != null && Math.hypot(k.x - m.x, k.y - m.y) < 100)
    m.core = c ? coreById(c.id) : null
    m.gone = placed && !c
    m.title = c && c.name ? c.name : tt('coreTitle')
    const n = nearest(m.x, m.y)
    m.obelisk = n ? n.m : null; m.obeliskDist = n ? n.d : null
    m.attacked = !!info && info.x != null && Math.hypot(info.x - m.x, info.y - m.y) < 150
    m.integrity = m.attacked ? info.integrity : null
    const gone = lost.find(k => k.x != null && Math.hypot(k.x - m.x, k.y - m.y) < 150)
    m.lost = !!gone; m.kystes = gone ? gone.kystes || 0 : 0
    // Overloaded: red on the map, as a core that no longer protects its base from the heat.
    m.overloaded = !!c && coreOverloaded(c.id)
    m.color = m.overloaded ? CORE_RED : LAYER.core.color
    const hot = coreCooling(((S.status && S.status.coresLive) || []).find(k => Math.hypot(k.x - m.x, k.y - m.y) < 150), m.overloaded, S.status && S.status.wave)
    // Two readings of the same cooling differ by a second or two: the countdown shown does not jump.
    m.cooling = hot && hot.until && m.cooling && m.cooling.until && Math.abs(hot.until - m.cooling.until) < 3000 ? m.cooling : hot
    const shown = JSON.stringify([m.overloaded, m.cooling])
    if (S.cardItem === m && m.coolShown !== undefined && m.coolShown !== shown && !$('#card').hidden) { m.coolShown = shown; showCard(m) }
    m.coolShown = shown
  }
  // The monolith of the attack. Read live: the one nearest to the attacked core while the attack runs (charging to its end), the
  // place kept in the save being the one of an older attack; none for roaming aliens. From the save: its place.
  const running = info && (info.src === 'live' ? ['charging', 'gathering', 'attack', 'ending'].includes(info.phase) : info.src !== 'roaming')
  if (running) {
    const target = S.map.markers.find(x => x.cat === 'core' && x.attacked)
    // Read live, the game itself says which monolith attacks, for those near a connected player (1 January 2027: it is not always the
    // nearest to the core). That list read: only the monoliths it says are attacking pulse, none when theirs is far from everybody.
    const told = info.src === 'live' && S.status && S.status.attackLive && Array.isArray(S.status.attackLive.obelisks) ? S.status.attackLive.obelisks : null
    if (told) {
      for (const k of told) { if (k.state !== 'AttackInProgress') continue; const n = nearest(k.x, k.y); if (n && n.d < 2000) n.m.active = true }
    } else {
      const o = info.src !== 'live' && a && a.obelisk ? nearest(a.obelisk.x, a.obelisk.y) : target && target.obelisk ? { m: target.obelisk } : null
      if (o && o.m) o.m.active = true
    }
  }
}
// A position on the map: "X -2 046 m, Y -675 m" (axes named, a comma between them).
const posText = p => esc(tt('posXY', I18n.meters(p.x), I18n.meters(p.y)))
function visibleMarkers() {
  linkCores()
  const whole = S.prefs.fog === 'whole' && canWhole()
  return [...S.map.markers, ...deathMarkers()].filter(m => !m.gone && (S.prefs.layers[m.cat] ?? defaultLayers()[m.cat]) && (whole || (m.state !== 'Hidden' && !m.far)))
}
// The place of my last death, as the game shows it on my map only ("Death Spot"; survivalData of the save).
function deathMarkers() {
  const liveDeath = Object.hasOwn(S.characterLive || {}, 'death')
  const place = liveDeath ? S.characterLive.death : S.me?.death
  if (!place) return []
  return [{ ...place, cat: 'death', type: 'DeathSpot', state: null, color: LAYER.death.color, title: G('Map/DeathSpot_name'),
    sub: liveDeath ? tt('live') : S.status?.lastSaveAt ? tt('saveFrom', I18n.time(S.status.lastSaveAt)) : '', label: '' }]
}
const segments = (attr, value, options) => `<div class="segments">${options.map(([v, text]) => `<button data-${attr}="${esc(v)}" class="${value === v ? 'on' : ''}" aria-pressed="${value === v}">${esc(text)}</button>`).join('')}</div>`
function layerCount(id) {
  const m = S.map
  if (id === 'visited') return I18n.nb(m.markers.filter(x => x.visited && (S.prefs.fog === 'whole' && canWhole() || x.state !== 'Hidden')).length)
  if (['cave', 'monolith', 'geoscanner', 'base', 'reactor', 'lander'].includes(id)) {
    // While the places of the game are being read (after a start of the game or of the interface): "…", not "0 / 0".
    if (m.poisLoading && !m.markers.some(x => x.cat === id)) return '…'
    const all = m.markers.filter(x => x.cat === id), found = all.filter(x => x.state === 'VisibleDiscovered').length
    return S.prefs.fog === 'whole' ? I18n.nb(all.length) : ofTotal(found, all.length)
  }
  if (id === 'monster') return I18n.nb((S.monsters || []).filter(([, x, y, z]) => (inside() ? reactorFloorFor({ x, y, z }) === S.floor : reactorFloorFor({ x, y, z }) === null)).length)
  if (id === 'horizon') return I18n.nb(m.markers.filter(x => x.far).length)
  if (id === 'core') return I18n.nb(m.markers.filter(x => x.cat === 'core').length)
  if (id === 'steps') return I18n.nb(fogOwnSteps().length)
  if (id === 'death') return I18n.nb(deathMarkers().length)
  if (id === 'players') return I18n.nb(playerCount())
  // Lootable things on the whole map: those left out of all of them (the searched ones are gone from the map); else those in sight.
  if (m.loot[id] && S.prefs.fog === 'whole' && canWhole()) return ofTotal(m.loot[id].left, m.loot[id].all)
  if (id === 'rings') return I18n.nb(shownRings().length)
  if (id === 'nobuild') return I18n.nb(m.zones.filter(inEra).length)
  if (id === 'rad_obelisk') { const l = m.radiation.find(x => x.when === 'obelisk'); return I18n.nb(l ? l.squares.filter(inEra).length : 0) }
  if (id === 'radiation') {
    const level = S.mapLive?.radiation ?? S.status?.world?.radiationLevel
    const era = t(afterEngine() ? 'radAfter' : 'radBefore')
    return typeof level === 'number' ? `${era} ·\u00a0${I18n.nb(level)}` : era
  }
  if (id === 'heat') return I18n.nb(m.heat.filter(inEra).length)
  if (id === 'corrosion') return I18n.nb((m.corrosionGas[afterEngine() ? 'after' : 'before'] || []).length + m.dangerAreas.filter(z => z.kind === id && inEra(z)).length)
  if (['infection', 'killbox', 'safe'].includes(id)) return I18n.nb(m.dangerAreas.filter(z => z.kind === id && inEra(z)).length)
  // Rails: their total length (real length of each curve, save).
  if (id === 'rails') return esc(I18n.distance(m.rails.filter(r => r.kind !== 'zip').reduce((n, r) => n + (r.len || 0), 0) / 100))
  if (id === 'ziplines') return esc(I18n.distance(m.rails.filter(r => r.kind === 'zip').reduce((n, r) => n + (r.len || 0), 0) / 100))
  if (id.startsWith('pur_')) return I18n.nb(visiblePoints().filter(p => p.deposit && p.deposit.purity === id.slice(4) && inEra(p)).length)
  return I18n.nb(visiblePoints().filter(p => p.cat === id && inEra(p) && purityShown(p)).length)
}
// A deposit of a known purity is shown while its purity is ticked.
const purityShown = p => !p.deposit || !p.deposit.purity || S.prefs.layers['pur_' + p.deposit.purity] !== false
const fogOwnSteps = () => S.prefs.fog.startsWith('p:') && S.others[S.prefs.fog.slice(2)] ? S.others[S.prefs.fog.slice(2)].steps : (S.me ? S.me.stepList : [])
const GLYPH_ICON = id => GameMap.GLYPHS[id]
// Sections of the list of layers folded by the user (kept in this browser).
const closedGroups = () => new Set(String(I18n.store.get('sr.groupsClosed') || '').split(',').filter(Boolean))
const groupClosed = g => closedGroups().has(g)
function legendMark(l) {
  if (l.line) return `<i class="line" data-c="${l.color}"></i>`
  if (iconsMode() === 'game' && GLYPH_ICON(l.id)) return `<span class="glyph" data-c="${l.color}"><img src="/assets/icons/${GLYPH_ICON(l.id)}.png" alt="" width="16" height="16"></span>`
  return `<i class="${l.square ? 'square' : l.ring ? 'ring' : ''}" data-c="${l.color}"></i>`
}
function renderPanel() {
  if (!S.map) { setHtml($('#panel'), `<p class="empty">${t('unavailable')}</p>`); return }
  if (inside()) { renderInsidePanel(); return }
  const src = fogSource(), whole = wholeShown()
  const others = isAdmin() ? S.map.others.filter(o => !o.self) : []
  const fogOptions = [['me', tt('myDiscovery')], ...others.map(o => ['p:' + o.n, tt('discoveryOf', o.name)]), ...(canWhole() ? [['whole', tt('wholeMap')]] : [])]
  const sel = fogOptions.some(o => o[0] === S.prefs.fog) ? S.prefs.fog : 'me'
  const asp = aspect()
  const groups = Object.entries(GROUPS).map(([id, title]) => {
    const open = !groupClosed(id)
    const purityToggle = id === 'purity' ? `<label class="layer"><input id="purity-icons" type="checkbox" ${S.prefs.purityIcons ? 'checked' : ''}><span>${t('purityIcons')}</span></label>` : ''
    // Public site: nothing is live, so no layer for the monsters around the players.
    const layers = LAYERS.filter(l => l.group === id && (l.id !== 'horizon' || whole) && !(SITE && l.id === 'monsters')).map(l => {
      const visited = l.id === 'cave' ? `<div class="layer-legend" title="${esc(tt('caveVisitedNote'))}"><span class="visited-badge" aria-hidden="true">✓</span><span>${t('caveVisited')}</span><small>${layerCount('visited')}</small></div>` : ''
      return `<label class="layer"><input type="checkbox" data-layer="${l.id}" ${S.prefs.layers[l.id] ? 'checked' : ''}>${legendMark(l)}<span>${esc(layerName(l))}</span><small${l.id === 'monster' ? ' data-count="monster"' : ''}>${layerCount(l.id)}</small></label>${visited}`
    }).join('')
    return `<h3><button class="grp" data-act="grp" data-arg="${id}" aria-expanded="${open}">${title()}</button><input type="checkbox" data-group="${id}" aria-label="${esc(title())}"></h3>
      <div class="grp-body"${open ? '' : ' hidden'}>${purityToggle}${layers}</div>`
  }).join('')
  setHtml($('#panel'), `
    <div class="map-search"><input id="search" type="search" placeholder="${esc(tt('searchPlace'))}" aria-label="${esc(tt('searchPlace'))}" value="${esc(S.prefs.search)}" autocomplete="off">
      <div id="results" aria-live="polite"></div></div>
    <div class="choice"><label for="fog-source">${t('fog')}</label><select id="fog-source">${fogOptions.map(([v, text]) => `<option value="${esc(v)}" ${sel === v ? 'selected' : ''}>${esc(text)}</option>`).join('')}</select>
      ${whole ? '' : segments('aspect', asp, [['light', tt('fogSeeThrough')], ['black', tt('fogBlack')]])}</div>
    <p class="note">${whole ? t('wholeMapNote') : `${t('discoveryNote', src.name, I18n.pct(src.share))} ${asp === 'black' ? t('fogBlackNote') : t('fogSeeThroughNote')}`}</p>
    ${!whole && canWhole() ? `<button class="ghost discovery-open" data-act="fog-whole">${t('showWholeMap')}</button>` : ''}
    ${isAdmin() && S.map.others.length ? `<button class="ghost discovery-open" data-act="discovery">${t('discoveryEdit')}</button>` : ''}
    ${!SITE && isAdmin() && S.map.canBuildEdit ? `<button class="ghost discovery-open" data-act="build-eraser">${t('eraserEdit')}</button><button class="ghost discovery-open" data-act="build-repair">${t('repairEdit')}</button>` : ''}
    ${whole && shownRings().some(r => r.estimated) ? `<p class="note">${t('scannerAreasEstimate')}</p>` : ''}
    <details id="map-appearance" class="map-appearance"${I18n.store.get('sr.mapAppearance') === 'open' ? ' open' : ''}>
      <summary>${t('mapAppearance')}</summary>
      <div class="choice"><span>${t('mapBackground')}</span>${segments('bg', S.prefs.bg, [['auto', tt('backgroundCurrent')], ['r1', tt('backgroundBefore')], ...(isAdmin() ? [['r2', tt('backgroundAfter')]] : [])])}
        <small class="note">${t('backgroundNote')}</small></div>
      <div class="choice"><span>${t('mapIcons')}</span>${segments('icons', iconsMode(), [['ui', tt('iconsUi')], ['game', tt('iconsGame')]])}</div>
      ${inside() ? '' : `<div class="choice"><span>${t('mapGround')}</span>${segments('relief', S.prefs.relief ? 'on' : 'off', [['off', tt('groundFlat')], ['on', tt('groundRelief')]])}
        ${S.prefs.relief ? `<small class="note">${t('reliefNote')}</small>` : ''}</div>
      ${S.prefs.relief ? `<div class="choice"><span>${t('mapDetail')}</span>${segments('detail', S.prefs.detail, [['low', tt('detailLow')], ['mid', tt('detailMid')], ['high', tt('detailHigh')]])}<small class="note">${t('detailNote')}</small></div>` : ''}`}
    </details>
    <div class="buttons map-layer-actions"><button class="ghost" data-act="layers-all">${t('all')}</button><button class="ghost" data-act="layers-none">${t('none')}</button></div>
    ${groups}`)
  paintGroups()
  renderResults()
}
// Box of a section of the list: ticked, empty, or in between when only some of its layers are shown.
const groupLayers = g => LAYERS.filter(l => l.group === g && $(`#panel [data-layer="${l.id}"]`))
function paintGroups() {
  for (const box of document.querySelectorAll('#panel [data-group]')) {
    const list = groupLayers(box.dataset.group), on = list.filter(l => S.prefs.layers[l.id]).length
    box.checked = !!on && on === list.length; box.indeterminate = !!on && on < list.length; box.hidden = !list.length
  }
}
// A result inside the Forgotten Engine may be on another floor.
async function goToResult(m, then) {
  if (inside() && m.floor !== S.floor) await setPlace('reactor', m.floor)
  const map = theMap()
  map.center(m.x, m.y, inside() ? 0 : map.scale() < .004 ? .006 : 0); map.select(m); then()
}
function renderResults() {
  const box = $('#results')
  if (!box || !S.map) return
  const q = S.prefs.search.trim().toLocaleLowerCase(I18n.lang)
  if (q.length < 2) { box.innerHTML = ''; return }
  // Two numbers are a point of the map, in metres, as the cards write a position: "-1862 -482", "X -1 862 m, Y -482 m".
  const point = inside() ? null : typedPoint(S.prefs.search)
  if (point) {
    box.innerHTML = `<button class="result" data-act="goto-xy" data-arg="${point[0]},${point[1]}"><i data-c="#5ee0a0"></i><span>${t('searchCoords')}</span><small>${esc(tt('posXY', I18n.meters(point[0]), I18n.meters(point[1])))}</small></button>`
    dyn(box); box._list = []
    return
  }
  const places = inside() ? insidePoints() : [...visibleMarkers(), ...visiblePoints().filter(p => p.info && S.prefs.layers[p.cat] && inEra(p) && purityShown(p))]
  const list = places.filter(m => (m.title + ' ' + (m.sub || '')).toLocaleLowerCase(I18n.lang).includes(q)).slice(0, 12)
  box.innerHTML = list.length
    ? list.map((m, i) => `<button class="result" data-act="result" data-arg="${i}"><i data-c="${m.color}"></i><span>${esc(m.title)}</span><small>${posText(m)}</small></button>`).join('')
    : `<p class="note">${t('noPlace')}</p>`
  dyn(box)
  box._list = list
}
// A point typed in the search field, in centimetres, or null. With a comma or a semicolon the numbers may hold spaces ("-1 862").
function typedPoint(text) {
  const clean = String(text).replace(/[\u00a0\u202f]/g, ' ').replace(/−/g, '-').trim()
  const parts = /[,;]/.test(clean) ? clean.split(/[,;]/) : clean.split(/\s+/)
  if (parts.length !== 2) return null
  const n = parts.map(p => { const v = p.replace(/^[^\d-]*/, '').replace(/\s*m\s*$/i, '').replace(/\s+/g, ''); return /^-?\d{1,5}(\.\d+)?$/.test(v) ? Math.round(Number(v) * 100) : null })
  return n[0] === null || n[1] === null ? null : n
}
// Players on the map: the live ones (positions of the /events stream, everybody for an administrator and,
// unless the setting says otherwise, for a player), then the last saved position of the others (administrators) or of the
// signed-in player. Players are matched by their number in the save, else by name.
function mapPlayers(within = false) {
  if (!S.prefs.layers.players) return []
  const out = [], liveKeys = new Set()
  const alone = pauseKind() === 'alone'
  if (gameOnline()) {
    for (const p of S.live) {
      if (!p.position) continue
      liveKeys.add(p.number != null ? 'n' + p.number : 'name:' + p.name)
      const nm = p.name || playerLabel(null, p.number)
      // The only connected player paused the game: the world is frozen, the marker is dimmed with a pause sign.
      const indoors = reactorFloorFor(p.position) !== null
      const at = indoors && !within ? REACTOR_ENTRY : p.position
      out.push({ x: at.x, y: at.y, floor: reactorFloorFor(p.position), angle: p.angle ?? 0, name: nm, profession: p.profession || null, title: tt(alone ? 'playerPaused' : 'playerLive', nm), sub: indoors ? tt('reactorInterior') : alone ? tt(pausedKey()) : '', live: true, paused: alone, isPlayer: true, self: p.self, indoors })
    }
  }
  const saved = isAdmin() ? S.map.saved : (S.me && S.me.position ? [{ n: S.me.number, profession: S.me.profession, name: S.user.name, ...S.me.position, self: true }] : [])
  for (const p of saved) {
    if (liveKeys.has('n' + p.n) || liveKeys.has('name:' + p.name)) continue
    let angle = null
    if (p.self && S.me) {
      const st = S.me.stepList, a = st[st.length - 2] || [0, 0], b = st[st.length - 1] || [1, 0]
      angle = Math.atan2(b[1] - a[1], b[0] - a[0])
    }
    const indoors = reactorFloorFor(p) !== null
    const at = indoors && !within ? REACTOR_ENTRY : p
    out.push({ x: at.x, y: at.y, floor: reactorFloorFor(p), angle: angle ?? 0, name: p.name, profession: p.profession || null, title: tt('playerLastPosition', p.name), sub: indoors ? tt('reactorInterior') : S.status && S.status.lastSaveAt ? tt('saveFrom', I18n.time(S.status.lastSaveAt)) : '', live: false, isPlayer: true, self: p.self, indoors })
  }
  return out
}
function updateMap() {
  if (!S.mapReady) return
  if (!S.map) { updateBanner(); return }
  try { drawMap() } catch (e) { console.error('Map update failed:', e) }
}
// Blueprint chests on the map: the icon of the first blueprint still to collect, else the duplicate blueprint (all known, or empty).
function chestGlyphs() {
  if (!itemIndex) { ensureLootRefs().then(updateMap).catch(() => {}); return }
  const dup = itemIndex.get(DUPLICATE)
  for (const p of S.map.points) if (p.cat === 'chest' && p.loot && !p.glyph) {
    const fresh = p.loot.items.map(i => i[0]).find(id => /Blueprint$/.test(id) && id !== DUPLICATE && !blueprintKnown(id))
    const it = fresh ? itemIndex.get(fresh) : dup
    p.glyph = (it && it.icon) || ''
  }
}
// Monsters of the last reading; the card of the one chosen follows its health, and closes when it is dead or out of sight.
function mapMonsters() {
  if (!S.prefs.layers.monster) return []
  return (S.monsters || []).map(([id, x, y, z, kind, tier, hp]) => ({ id, x, y, monster: true, cat: 'monster', color: LAYER.monster.color, tier, hp, floor: reactorFloorFor({ x, y, z }),
    title: tier == null ? tt('monster_' + kind) : tt('monsterTier', tt('monster_' + kind), I18n.nb(tier)), sub: '' })).filter(m => (inside() ? m.floor === S.floor : m.floor === null))
}
function paintMonsters() {
  const list = mapMonsters(), m = S.cardItem && S.cardItem.monster && !$('#card').hidden ? S.cardItem : null
  theMap().setMonsters(list)
  const n = $('#panel [data-count=monster]'); if (n) n.textContent = layerCount('monster')
  if (!m) return
  const next = list.find(x => x.id === m.id)
  if (next) {
    S.cardItem = next
    const b = document.querySelectorAll('#card .rows b')
    if (b.length > 1) { b[0].textContent = tt('posXY', I18n.meters(next.x), I18n.meters(next.y)); b[b.length - 1].textContent = I18n.nb(next.hp) }
  } else { $('#card').hidden = true; S.cardItem = null }
}
// Geoscanners are both places and buildings of the save: each is drawn once, at its place of the save when it has one, in its own state.
// Drawn twice, the folded one showed through the open one (seen by Zar3leck).
function shownBuilt() {
  const own = (S.map.built || []).filter(b => b[0] === 'DA_Antena'), close = m => own.find(b => Math.hypot(b[1] - m.x, b[2] - m.y) < 500)
  return [...(S.map.built || []).filter(b => b[0] !== 'DA_Antena'), ...visibleMarkers().filter(m => m.cat === 'monolith' || m.cat === 'geoscanner').map(m => {
    if (m.cat === 'monolith') return ['DA_AlienObelisk', m.x, m.y, m.high ?? null, 0, 0, 0, 1, m.state === 'VisibleDiscovered' ? 1 : 0]
    const b = close(m); return [...(b ? b.slice(0, 8) : ['DA_Antena', m.x, m.y, m.high ?? null, 0, 0, 0, 1]), scannerGlow(m)]
  })]
}
// The 3D view shows the planet as the wave of the game leaves it: burning, burnt, growing again, alive. Followed every second: read only when
// the map was drawn again for another reason, a fire wave crossed a map left green (seen on 1 January 2027).
function followSeason() {
  if (typeof MapRelief === 'undefined' || !MapRelief.setSeason) return
  const now = WaveTimes.planet(S.status ? curWave() : null), was = MapRelief.season()
  if (Math.abs(now.grow - was.grow) < .004 && Math.abs(now.fire - was.fire) < .004) return
  MapRelief.setSeason(now); GameMap.request()
}
function drawMap() {
  paintMonsters()
  if (inside()) { drawInside(); updateBanner(); return }
  chestGlyphs()
  const src = fogSource()
  GameMap.setBackground(background())
  GameMap.setMode({ fog: aspect(), icons: iconsMode(), purityIcons: S.prefs.purityIcons })
  GameMap.setFog(src.grid)
  // A place the game still hides from this player shows nothing of itself: neither its point nor the areas drawn around it (no-build
  // area, radiation of a monolith, heat). With the whole map, everything is drawn.
  const unseen = wholeShown() ? [] : S.map.markers.filter(m => m.state === 'Hidden')
  const known = z => !unseen.some(m => Math.hypot(m.x - z.x, m.y - z.y) <= (z.r ?? Math.hypot(z.ex || 0, z.ey || 0)) + 200)
  followSeason()
  GameMap.setData({
    // In 3D: what the players built, and the obelisks and geoscanners the player may see. An obelisk glows once discovered; a
    // geoscanner shows the state the save gives it: at work (Activated), infected (its cyst is drawn with the buildings of the
    // save), or dark while it waits. Without that state (a player who does not see the whole map), it glows once discovered.
    built: shownBuilt(),
    markers: visibleMarkers(),
    points: visiblePoints().filter(p => S.prefs.layers[p.cat] && inEra(p) && purityShown(p)),
    rings: S.prefs.layers.rings ? shownRings() : [],
    zones: S.prefs.layers.nobuild ? S.map.zones.filter(z => inEra(z) && known(z)) : [],
    // Radiation, lines only: the edge of the state the background shows (reactor off: before; on: after) and the obelisks.
    radiation: S.map.radiation.filter(l => l.when === 'obelisk' ? S.prefs.layers.rad_obelisk : S.prefs.layers.radiation && l.when === (afterEngine() ? 'after' : 'before')).map(l => ({ ...l, ...RAD_STYLE[l.when], ...(l.squares ? { squares: l.squares.filter(z => inEra(z) && (l.when !== 'obelisk' || known(z))) } : {}) })),
    heat: S.prefs.layers.heat ? S.map.heat.filter(z => inEra(z) && known(z)) : [], erased: S.eraser ? S.eraser.circles : [],
    areas: S.map.dangerAreas.filter(z => S.prefs.layers[z.kind] && inEra(z)).map(z => ({ ...z, color: LAYER[z.kind].color })),
    // Corrosive sulphur gas around the sulphur rocks: merged outlines of the state the background shows.
    outlines: S.prefs.layers.corrosion ? [{ rings: S.map.corrosionGas[afterEngine() ? 'after' : 'before'] || [], color: LAYER.corrosion.color }] : [],
    rails: S.map.rails.filter(r => S.prefs.layers[r.kind === 'zip' ? 'ziplines' : 'rails']),
    steps: S.prefs.layers.steps ? fogOwnSteps() : [],
    players: mapPlayers(),
  })
  updateBanner()
}
// What a geoscanner shows in 3D: 2 at work, 3 infected, 0 dark.
function scannerGlow(m) {
  const g = (S.map.geoStates || []).find(g => Math.hypot(g.x - m.x, g.y - m.y) < 3000)
  if (!g) return m.state === 'VisibleDiscovered' ? 2 : 0
  return g.state === 'Activated' ? 2 : g.state === 'Infected' ? 3 : 0
}
function updateBanner() {
  paintPlace()
  const parts = S.eventHtml ? [S.eventHtml] : []
  if (SITE) parts.push(Site.banner())
  else if (!gameOnline() && S.status) parts.push(`<span class="${stateTone()}">${t('bannerOffline', S.status.lastSaveAt ? I18n.time(S.status.lastSaveAt) : '—')}</span>`)
  if (!S.map) parts.push(`<span class="warn">${t('unavailable')}</span>`)
  else if (!S.map.poisAvailable && !inside()) parts.push(`<span>${t(S.map.poisLoading ? 'placesLoading' : 'bannerNoPois')}</span>`)
  if (isPaused()) parts.push(`<span class="${stateTone()}">${t(pausedKey())}</span>`)
  if (background() === 'r2' && !reactorActive()) parts.push(`<span>${t('previewAfter')}</span>`)
  const b = $('#map-banner')
  const html = parts.join('')
  if (b._bannerHtml !== html) { b._bannerHtml = html; setHtml(b, html) }
  b.hidden = !parts.length
}
function coolingRow(m) {
  const k = m.cooling
  if (!k || (k.until && k.until <= Date.now())) return ''
  return row(t('coreCooling'), k.waiting ? t('coreCoolingWait') : `<span class="countdown" data-until="${new Date(k.until).toISOString()}" data-key="coreCoolingIn">${esc(countdownText(k.until, 'coreCoolingIn'))}</span>`)
}
function coreRows(m) {
  if (m.cat !== 'core') return ''
  const c = m.core
  return `${c && !m.lost && liveCore(c.id)?.capacity ? row(t('coreState'), m.overloaded ? `<span class="core-hot">${t('coreStateOver')}</span>` : `<span class="ok-text">${t('coreStateOk')}</span>`) : ''}${c ? row(t('coreLevelLabel'), level(gameLevel(c.level))) : ''}${c && c.upgradingTo != null ? row(t('coreUpgrading'), level(gameLevel(c.upgradingTo))) : ''}
    ${c && liveCore(c.id) && liveCore(c.id).capacity ? row(t('coreHeatLabel'), `${I18n.nb(Math.round(liveCore(c.id).used))} / ${I18n.nb(Math.round(liveCore(c.id).capacity))}`) + (m.overloaded ? `<p class="note core-hot">${t('coreOverloaded')}</p>` : '') : ''}${coolingRow(m)}
    ${m.obelisk ? row(t('coreObelisk'), esc(I18n.distance(m.obeliskDist / 100))) : ''}${m.attacked ? row(t('serverStatus'), `<span class="attack-tag">${t('coreAttacked')}</span>`) : ''}
    ${m.attacked && m.integrity != null ? row(t('attackIntegrity'), I18n.nb(Math.round(m.integrity * 100)) + ' %') : ''}
    ${m.lost ? row(t('serverStatus'), `<span class="attack-tag lost">${t('coreLostTag')}</span>`) + (m.kystes ? row(t('coreFociLabel'), I18n.nb(m.kystes)) : '') : ''}`
}
// ---- What lootable things hold, blueprint chests and abandoned bases (save) ----
// The analyzer turns data items into data points (recipes of the game): shown beside such items.
let pointsIndex = null, recipeIndex = null
async function ensureLootRefs() {
  await ensureItems()
  if (!pointsIndex) {
    const d = await loadRef('recipes'), list = Array.isArray(d) ? d : (d && d.recipes) || []
    pointsIndex = new Map(list.filter(r => r.kind === 'analyzer-datapoint' && r.output && r.inputs && r.inputs.length === 1).map(r => [r.inputs[0].item, r.output.count]))
    recipeIndex = new Map(list.map(r => [r.id, r]))
  }
}
const DUPLICATE = 'I_DataItemDuplicateBlueprint'
// A blueprint is known by the world when its recipe is unlocked or the blueprint was found (recipe CR_X, blueprint I_XBlueprint):
// the game then gives a "Duplicate Blueprint" in its place, worth data points.
const blueprintKnown = id => !!S.map && (S.map.bpFound.has(id) || S.map.unlocked.has('CR_' + id.slice(2).replace(/Blueprint$/, '')))
function lootList(items) {
  const nb = I18n.nb, dup = itemIndex && itemIndex.get(DUPLICATE)
  return `<ul class="loot">${items.map(([id, n]) => {
    const it = itemIndex && itemIndex.get(id), name = (it && loc(it.name)) || (itemIndex ? id : '…')
    const bp = /Blueprint$/.test(id) && id !== DUPLICATE, known = bp && blueprintKnown(id)
    const icon = known && dup ? dup.icon : it && it.icon, pts = pointsIndex && pointsIndex.get(known ? DUPLICATE : id)
    const note = bp && !known ? t('bpNew') : bp ? t('bpKnown', nb((pts || 0) * n)) : pts ? t('dataPointsN', nb(pts * n)) : ''
    return `<li${bp ? ` class="${known ? 'bp-known' : 'bp-new'}"` : ''}>${icon ? `<img src="${esc(icon)}" width="32" height="32" alt="" loading="lazy">` : '<i></i>'}<span><b>${esc(name)}</b>${n > 1 ? ` <em>× ${nb(n)}</em>` : ''}${note ? `<small>${note}</small>` : ''}</span></li>`
  }).join('')}</ul>`
}
// A machine (save): the recipe it runs, what goes in and out per minute (count × 60 / time of the recipe; the loop of
// the building only drives its animation, read in the code of the game on 23 December 2026), its state and its electricity; an extractor's
// recipe names the ore, the purity of its deposit and the extractor.
const cycleOf = r => (r && r.buildTime) || 0
const EXTRACT = /^CR_(\w+?)Ore(Impure|Pure)?_(MechanicalDrillTier2|MechanicalDrill|LaserDrill)$/
const purityOf = p => t(p === 'Impure' ? 'purityImpure' : p === 'Pure' ? 'purityPure' : 'purityNormal')
// The network of a building: production and consumption of all its buildings at full power, the balance in colour.
function gridRow(m) {
  const g = m.grid != null && S.map.grids && S.map.grids[m.grid]
  if (!g) return ''
  const ok = g.produced >= g.consumed
  return row(t('gridLabel'), `${t('gridTotals', I18n.nb(g.produced), I18n.nb(g.consumed))}<br><span class="${ok ? 'ok-text' : 'warn-text'}">${t(ok ? 'gridSurplus' : 'gridShort', I18n.nb(Math.abs(g.produced - g.consumed)))}</span>`)
}
function machineSection(m) {
  const c = m.craft
  if (!c && !m.desc && !m.power) return ''
  const desc = m.desc ? `<p class="note">${esc(loc(m.desc))}</p>` : ''
  // A generator, or a machine that runs nothing: its electricity only.
  if (!c) return desc + (m.power && m.power.value ? `<div class="rows compact">${row(t('powerLabel'), t(/Producer/.test(m.power.type) ? 'powerProduces' : 'powerConsumes', I18n.nb(m.power.value)))}${gridRow(m)}</div>` : '')
  const r = recipeIndex && recipeIndex.get(c.recipe), nb = I18n.nb
  const nameOf = id => { const it = itemIndex && itemIndex.get(id); return (it && loc(it.name)) || id }
  const rate = n => cycleOf(r) ? t('perMinute', nb(Math.round(n * 600 / cycleOf(r)) / 10)) : t('perCycle', nb(n))
  const x = EXTRACT.exec(c.recipe)
  const label = esc(r ? loc(r.name) || c.recipe : c.recipe)
  const rows = [row(t('machineRecipe'), r && r.output ? `<button class="linkbtn" data-act="codex" data-arg="${esc(r.output.item)}">${label}</button>` : label)]
  if (x) rows.push(row(t('depositPurity'), purityOf(x[2])))
  if (r && r.inputs && r.inputs.length) rows.push(row(t('machineIn'), r.inputs.map(i => `${esc(nameOf(i.item))} ${rate(i.count)}`).join('<br>')))
  if (r && r.output) rows.push(row(t('machineOut'), `${esc(nameOf(r.output.item))} ${rate(r.output.count)}`))
  if (m.power && m.power.value) rows.push(row(t('powerLabel'), t(/Producer/.test(m.power.type) ? 'powerProduces' : 'powerConsumes', nb(m.power.value))) + gridRow(m))
  rows.push(row(t('serverStatus'), c.full ? `<span class="warn-text saved-state">${t('machineOutputFull')}</span>` : c.missing ? `<span class="warn-text saved-state">${t('machineMissing')}</span>` : `<span class="saved-state">${t('machineRunning')}</span>`))
  return `${desc}<div class="rows compact">${rows.join('')}</div>`
}
// A deposit: its ore, its purity (known when an extractor sits on it, from its recipe) and what each extractor gets from it per cycle
// (recipes CR_<Ore>Ore<Impure|Pure>_<MechanicalDrill|MechanicalDrillTier2|LaserDrill>, game data).
// A log: the title, date and text of each of its entries (a computer can hold several), the text folded.
let journals = null
function loreSection(m) {
  if (!m.lore) return ''
  if (!journals) return `<p class="note">…</p>`
  const list = journals[m.lid] || []
  if (!list.length) return `<p class="note">${t('loreNone')}</p>`
  const txt = v => esc(loc(v)).replace(/\n/g, '<br>')
  return `<div class="lore">${list.map(e => `<details><summary><b>${e.title ? txt(e.title) : t('lore_' + m.lore)}</b>${e.date ? ` <small>${txt(e.date)}</small>` : ''}</summary>${e.content ? `<p>${txt(e.content)}</p>` : ''}</details>`).join('')}</div>`
}
function depositSection(m) {
  const d = m.deposit
  if (!d) return ''
  // The icon of the ore (the deposit pictures of the game are left aside).
  const it = d.ore && itemIndex && itemIndex.get(d.ore), pic = it && it.icon
  const rows = [row(t('depositPurity'), d.purity ? purityOf(d.purity) : t('purityUnknown'))]
  if (d.ore && d.purity && recipeIndex) {
    const base = 'CR_' + d.ore.slice(2).replace(/Ore$/, '') + 'Ore' + (d.purity === 'Normal' ? '' : d.purity)
    for (const [tier, suf] of [['T1', '_MechanicalDrill'], ['T2', '_MechanicalDrillTier2']]) {
      const r = recipeIndex.get(base + suf)
      if (r && r.output) rows.push(row(t('depositRate', tier), cycleOf(r) ? t('perMinute', I18n.nb(Math.round(r.output.count * 600 / cycleOf(r)) / 10)) : t('perCycle', I18n.nb(r.output.count))))
    }
  }
  return `${pic ? `<img class="deposit-pic" src="${esc(pic.replace(/-64\.png$/, '-128.png'))}" width="128" height="128" alt="">` : ''}<div class="rows compact">${rows.join('')}</div>${d.purity ? '' : `<p class="note">${t('depositNote')}</p>`}`
}
const lootSection = m => !m.loot ? '' : `<h4 class="card-sub">${t('lootContent')}</h4>${m.loot.items.length ? lootList(m.loot.items) : `<p class="note">${t('lootEmpty')}</p>`}`
// Abandoned base: what was searched (save), and its blueprint chest with what it holds while it is not collected.
function baseSection(m) {
  if (m.cat !== 'base' || !m.baseId) return ''
  const b = ((S.status && S.status.bases) || []).find(x => x.poiId === m.baseId)
  const frac = a => (a && a[1] ? `${I18n.nb(a[0])} / ${I18n.nb(a[1])}` : null)
  const rows = b ? [[t('baseSearched'), frac(b.foundables)], [t('baseStory'), frac(b.story)], [t('baseCysts'), frac(b.cysts)]].filter(r => r[1]).map(r => row(r[0], r[1])).join('') : ''
  const has = b && b.chests && b.chests[1], taken = has && b.chests[0] >= b.chests[1]
  const content = has && !taken ? S.map.points.filter(p => p.cat === 'chest' && p.loot && p.loot.base === m.baseId && p.loot.items.length).map(p => lootList(p.loot.items)).join('') : ''
  return `<div class="rows compact">${rows}${has ? row(tt('chestTitle'), taken ? `<span class="ok-text">${t('chestTaken')}</span>` : t('chestLeft')) : ''}</div>${content ? `<h4 class="card-sub">${t('chestContent')}</h4>${content}` : ''}`
}
// Several things on top of each other under the pointer: a short list at that place, nearest first; a click opens its card.
function chooseAt(list, x, y) {
  const c = $('#chooser'), max = 10, shown = list.slice(0, max)
  c._list = shown
  c.innerHTML = `<small>${t('chooseHere', I18n.nb(list.length))}</small>${shown.map((m, i) => `<button role="menuitem" data-act="choose" data-arg="${i}"><i data-c="${esc(m.color || (LAYER[m.cat] && LAYER[m.cat].color) || '#9aa')}"></i><span>${esc(m.title || (LAYER[m.cat] ? layerName(LAYER[m.cat]) : ''))}${m.sub ? `<small>${esc(m.sub)}</small>` : ''}</span></button>`).join('')}${list.length > max ? `<small>${t('chooseMore', I18n.nb(list.length - max))}</small>` : ''}`
  for (const i of c.querySelectorAll('i[data-c]')) i.style.background = i.dataset.c
  c.hidden = false
  const st = c.parentElement
  c.style.left = Math.min(x + 8, st.clientWidth - c.offsetWidth - 8) + 'px'
  c.style.top = Math.min(y + 8, st.clientHeight - c.offsetHeight - 8) + 'px'
}
function showCard(m) {
  const f = $('#card')
  if (!m) { f.hidden = true; return }
  S.cardItem = m
  // Names, icons and data points come from the references of the game: drawn again once they are loaded.
  // A log: its texts in 12 languages (journaux.json, heavy), loaded on the first log opened.
  if (m.lore && !journals) loadRef('journaux').then(d => { journals = (d && d.journaux) || {}; if (S.cardItem === m && !f.hidden) showCard(m) })
  if ((m.loot || m.cat === 'base' || m.craft || m.deposit) && (!itemIndex || !pointsIndex)) ensureLootRefs().then(() => { if (S.cardItem === m && !f.hidden) showCard(m) }).catch(() => {})
  const layer = LAYER[m.cat]
  const face = m.isPlayer ? avatarHtml(m.name, m.profession, 'big') : ''
  f.innerHTML = `<button class="close" aria-label="${esc(tt('close'))}">×</button>${face ? `<div class="card-face">${face}</div>` : ''}<small>${esc(layer ? layerName(layer) : I18n.gt('Map/player_name'))}</small><h3>${esc(m.title)}</h3>${m.sub && m.sub !== m.title && !(layer && m.sub === layerName(layer)) ? `<p>${esc(m.sub)}</p>` : ''}<div class="rows compact">${row(t('position'), `${posText(m.far || m)}`)}${m.state ? row(t('serverStatus'), t('placeState_' + m.state)) : ''}${m.visited ? row(t('depletedDeposits'), I18n.nb(m.depleted)) : ''}${m.cat === 'cave' && m.bodies != null ? row(t('caveBodies'), I18n.nb(m.bodies)) : ''}${coreRows(m)}${m.active && m.cat === 'monolith' ? row(t('monolithActive'), `<span class="attack-tag">${t('coreAttacked')}</span>`) : ''}</div>${m.visited ? `<p class="note">${t('caveVisitedNote')}</p>` : ''}${m.cat === 'cave' ? `<p class="note">${t('caveContent')}</p>` : ''}${m.cat === 'core' ? `<p class="note">${t('coreAttackNote')}</p>` : ''}${baseSection(m)}${lootSection(m)}${BUILT_LAYERS.has(m.cat) ? machineSection(m) : ''}${depositSection(m)}${loreSection(m)}`
  const small = f.querySelector('small')
  if (layer) small.style.color = layer.color
  if (m.self) f.insertAdjacentHTML('beforeend', `<div class="player-hazards">${dangerRows()}</div>`)
  if (m.live && !m.self) f.insertAdjacentHTML('beforeend', '<div class="player-other"></div>')
  if ((m.cat === 'reactor' || m.indoors) && !inside() && canInside()) f.insertAdjacentHTML('beforeend',`<button class="ghost" data-act="place" data-arg="reactor">${t('reactorInterior')}</button>`)
  // Inside the reactor, the nearest clear spot of the floor shown; on the island, a player who is inside has no place to land beside.
  if (m.monster) f.querySelector('.rows').insertAdjacentHTML('beforeend', row(t('monsterHealth'), I18n.nb(m.hp)))
  if (m.storage && isAdmin()) {
    f.querySelector('.rows').insertAdjacentHTML('beforeend', row(t('storageUsed'), t('storageCells', I18n.nb(m.storage[1]), I18n.nb(m.storage[2]))))
    f.insertAdjacentHTML('beforeend', `<button class="ghost tp-btn" data-act="storage" data-arg="${m.storage[0]}">${t('storageEdit')}</button>`)
  }
  // What the players built is renamed or removed from its card (js/build-edit.js): on the public site, and for the administrator.
  if ((SITE || isAdmin()) && m.entity && (m.cat === 'core' || !['crate', 'chest', 'machine', 'drone', 'body', 'enemyloot', 'rubble', 'tumor'].includes(m.cat))) {
    f.insertAdjacentHTML('beforeend', `<div class="card-edit"><button class="ghost" data-act="build-rename" data-arg="${m.entity}" aria-haspopup="dialog">${t('buildRename')}</button><button class="ghost caution" data-act="build-remove" data-arg="${m.entity}" aria-haspopup="dialog">${t('buildRemove')}</button></div>`)
  }
  if (m.power && isAdmin() && gameOnline()) f.insertAdjacentHTML('beforeend', '<div class="card-power" aria-live="polite"></div>')
  if (m.monster) { /* it moves: no teleportation beside it */ }
  else if (canTeleport() && inside() && !m.isPlayer) f.insertAdjacentHTML('beforeend', insideTeleport(m.x, m.y))
  else if (canTeleport() && !inside() && !m.indoors && Number.isFinite(m.x) && Number.isFinite(m.y)) f.insertAdjacentHTML('beforeend', `<button class="ghost tp-btn" data-act="teleport" data-arg="${m.far ? m.far.land.join(',') : `${Math.round(m.x)},${Math.round(m.y)},near${Number.isFinite(m.z) ? ',' + Math.round(m.z) : ''}`}" aria-haspopup="dialog">${t('teleportBeside')}</button>`)
  f.hidden = false
  if (m.live && !m.self) followPlayer(m)
  if (f.querySelector('.card-power')) followMachine(m)
  f.querySelector('.close').onclick = () => { theMap().select(null); f.hidden = true }
}
// A machine of the players (machines-live.cjs): on or off in the running game, read again while its card stays open.
async function followMachine(m, turn = null) {
  clearTimeout(S.machineTimer)
  const box = $('#card .card-power')
  const here = () => box && box.isConnected && !$('#card').hidden && S.cardItem === m && S.view === 'map'
  if (!here()) return
  const at = { x: m.x, y: m.y, z: m.z || 0 }
  if (turn !== null || !document.hidden) {
    try {
      const r = turn === null ? await api('/api/admin/machine?' + new URLSearchParams(at)) : await api('/api/admin/machine', { method: 'POST', body: { ...at, on: turn } })
      if (!here()) return
      // What the save says of its work no longer holds once it is off.
      const saved = $('#card .saved-state')
      if (saved) saved.closest('.rows > *').hidden = r.near && !r.on
      setHtml(box, r.near ? `<span class="${r.on ? 'on' : 'off'}">${t(r.on ? 'machineOn' : 'machineOff')}</span><button type="button" class="ghost" data-act="machine" data-arg="${r.on ? 'off' : 'on'}">${t(r.on ? 'machineTurnOff' : 'machineTurnOn')}</button>` : `<p class="note">${t('err_machine_far')}</p>`)
    } catch (e) {
      if (!here()) return
      if (turn !== null) toast(errorText(e)); else setHtml(box, `<p class="note">${esc(errorText(e))}</p>`)
    }
  }
  for (const b of box.querySelectorAll('button')) b.disabled = false
  clearTimeout(S.machineTimer)
  S.machineTimer = setTimeout(() => followMachine(m), 4000)
}
// Another player who is online: gauges and levels, read again every 3 s while the card stays open (never the inventory).
async function followPlayer(m) {
  clearTimeout(S.followTimer)
  const box = $('#card .player-other')
  if (!box || $('#card').hidden || S.cardItem !== m || S.view !== 'map') return
  let p = null
  if (!document.hidden) {
    try { p = await api('/api/player?name=' + encodeURIComponent(m.name)) } catch (e) { if (e && e.status === 403) return }
    if (S.cardItem !== m || !box.isConnected) return
    S.followed = p = withEnds(m.name, p)
    if (p) setHtml(box, `${skillsHtml(p.skills, p.live && !p.skillsLive)}${vitalsHtml(p.vitals, otherGauges(p), otherGauges(p) || null)}${InGame.movesHtml(otherGauges(p))}${p.effects || otherEffects(p) ? effectsHtml(p.effects, otherEffects(p)) : ''}${p.live ? '' : `<p class="note">${t('otherFromSave')}</p>`}`)
  }
  clearTimeout(S.followTimer)
  S.followTimer = setTimeout(() => followPlayer(m), 3000)
}
// ---- Teleportation (teleport.cjs): the administrator sends an online player to a point of the map, or to a thing
// of the map. The height comes from the ground of the level; the server refuses the sea, cave entrances and the reactor interior.
// Administrators send any online player; players send themselves when the main administrator allows it.
// Public site: a character of the save in hand is put on a point of the island, the game not being there to move it.
const canPlace = () => SITE && AtlasLocal.loaded && !inside()
const canTeleport = () => gameOnline() && !!S.status && (isAdmin() ? !!S.status.teleport : !!S.status.teleportPlayers && S.status.teleportPlayers !== 'off')
const insideTeleport = (x, y) => `<button class="ghost tp-btn" data-act="teleport" data-arg="${Math.round(x)},${Math.round(y)},floor:${S.floor}" aria-haspopup="dialog">${t('teleportInsideHere')}</button>`
function showSpotCard(x, y) {
  const f = $('#card')
  S.cardItem = null
  f.innerHTML = `<button class="close" aria-label="${esc(tt('close'))}">×</button><small>${t('teleportSpot')}</small><h3>${t('teleportSpotTitle')}</h3><div class="rows compact">${row(t('position'), esc(tt('posXY', I18n.meters(x), I18n.meters(y))))}${inside() ? row(t('reactorFloorLabel'), I18n.nb(S.floor)) : ''}</div>${canPlace() ? `<button class="ghost tp-btn" data-act="site-place" data-arg="${Math.round(x)},${Math.round(y)}" aria-haspopup="dialog">${t('placeHere')}</button>` : inside() ? insideTeleport(x, y) : `<button class="ghost tp-btn" data-act="teleport" data-arg="${Math.round(x)},${Math.round(y)}" aria-haspopup="dialog">${t('teleportHere')}</button>`}`
  f.hidden = false
  f.querySelector('.close').onclick = () => { theMap().select(null); f.hidden = true }
}
async function askTeleport(arg) {
  const [sx, sy, mode, sz] = String(arg || '').split(','), x = Number(sx), y = Number(sy), near = mode === 'near'
  // The height of the thing itself, when the save gives it: a base built on pillars is reached on its floor, not on the ground under it.
  const height = near && sz !== undefined && Number.isFinite(Number(sz)) ? { height: Number(sz) } : {}
  const floor = /^floor:(-1|0|1)$/.test(mode || '') ? Number(mode.slice(6)) : null, at = floor === null ? {} : { floor }
  if (!Number.isFinite(x) || !Number.isFinite(y)) return
  const self = !isAdmin()
  const r = await api(`/api/${self ? '' : 'admin/'}teleport?x=${Math.round(x)}&y=${Math.round(y)}${near ? '&near=1' : ''}${floor === null ? '' : '&floor=' + floor}`)
  if (!r.available) { toast(tt(r.enabled === false ? 'err_teleportDisabled' : 'err_teleportUnavailable')); return }
  if (r.zone !== 'ground') { toast(tt({ hole: 'err_teleportHole', reactor: 'err_teleportReactor', limit: 'err_teleportLimit', danger: 'err_teleportDanger', no_room: 'err_teleportNoRoom', roof: 'err_teleportRoof' }[r.zone] || 'err_teleportOutside')); return }
  const text = key => t(floor !== null ? (self ? 'teleportSelfInsideText' : 'teleportInsideText') : near ? 'teleportTextBeside' : key, tt('posXY', I18n.meters(x), I18n.meters(y)), I18n.nb(floor ?? 0))
  const note = `<p class="note">${t(floor !== null ? 'teleportInsideNote' : 'teleportNote')}</p>`
  if (self) {
    modal(tt('teleportSelfTitle'), `<p>${text('teleportSelfText')}</p>${note}`,
      [{ label: tt('cancel'), kind: 'ghost' }, { label: tt('teleportGo'), kind: 'primary', run: async () => {
        await api('/api/teleport', { method: 'POST', body: { x: Math.round(x), y: Math.round(y), near, ...at, ...height } })
        toast(tt('teleportDone'))
      } }])
    return
  }
  const players = Array.isArray(r.players) ? r.players : []
  if (!players.length) { toast(tt('enemiesNoPlayer')); return }
  const opts = players.map(p => `<option value="${p.number}">${esc(p.name || tt('playerN', p.number))}</option>`).join('')
  modal(tt('teleportTitle'), `<p>${text('teleportText')}</p>
    <div class="form-line"><label for="tp-player">${t('enemiesPlayer')}</label><select id="tp-player">${opts}</select></div>
    ${note}`, [{ label: tt('cancel'), kind: 'ghost' }, {
    label: tt('teleportGo'), kind: 'primary', run: async box => {
      await api('/api/admin/teleport', { method: 'POST', body: { player: Number(box.querySelector('#tp-player').value), x: Math.round(x), y: Math.round(y), near, ...at, ...height } })
      toast(tt('teleportDone'))
    },
  }])
}
const REACTOR_BOUNDS = [-3000, 431000, 24000, 453000]
const REACTOR_ENTRY = {x: -180893, y: -138516}
const REACTOR_FLOORS = [[-1, 5050], [0, 6250], [1, 7450]]
function reactorFloorFor(p) {
  const [left, top, right, bottom] = REACTOR_BOUNDS
  if (!p || ![p.x, p.y, p.z].every(Number.isFinite) || p.x < left || p.x > right || p.y < top || p.y > bottom || p.z < 4500 || p.z > 8500) return null
  const feet = p.z - 90
  return REACTOR_FLOORS.reduce((a, b) => Math.abs(b[1] - feet) < Math.abs(a[1] - feet) ? b : a)[0]
}
const myMapPosition = () => S.live.find(p => p.self && p.position)?.position || S.me?.position
// ---- Inside of the Forgotten Engine: a place of the map page like the island, one floor at a time, with
// the same layers, cards, search and players. The plan, the rooms, the logs and the doors come from the client; the lootable things and
// the machines from the save (their height gives the floor), once a player went in.
let mapIn = null
S.place = 'island'; S.floor = 0
const inside = () => S.place === 'reactor'
const theMap = () => (inside() && mapIn ? mapIn : GameMap)
// Not shown to a player limited to their own discoveries before they go in or the engine runs.
const canInside = () => canWhole() || reactorOn() || reactorFloorFor(myMapPosition()) !== null
const FIXED_INSIDE = {
  room: { cat: 'room', color: '#9eacb4' }, door_keycard: { cat: 'door', color: '#f4cb54', square: true }, keycard: { cat: 'door', color: '#f4cb54' },
  cyst: { cat: 'tumor', color: '#d38cff' }, datapad: { cat: 'lore', color: '#6fd3ff' }, computer: { cat: 'lore', color: '#6fd3ff' }, audiolog: { cat: 'lore', color: '#6fd3ff' },
}
const LOOT_INSIDE = ['chest', 'crate', 'body', 'rubble', 'machine', 'enemyloot', 'factory', 'building', 'lore', 'tumor']
let insidePlaces = []
function insideTitle(kind, name) {
  if (kind === 'room') return loc(name)
  if (kind === 'door_keycard') return I18n.gt('UIForgottenEngine/DoorLocked').split(/\s+(?:[-–—]|\()/)[0]
  if (kind === 'keycard') return I18n.gt('StoryItems/FE1_MainLevelAccessCard')
  return kind === 'cyst' ? layerName(LAYER.tumor) : tt('lore_' + kind)
}
// Everything inside, on the three floors: the fixed places of the level, then what the save holds.
function insidePoints() {
  const saved = canWhole() && S.map ? S.map.points.filter(p => p.floor != null) : []
  return [...insidePlaces.map(([floor, x, y, kind, name, lid]) => {
    const spec = FIXED_INSIDE[kind], title = insideTitle(kind, name)
    return { x, y, floor, ...spec, title, label: kind === 'room' ? title : '', info: kind !== 'room', raw: 'inside', ...(lid ? { lore: kind, lid } : {}) }
  }), ...saved]
}
const insideShown = p => ['room', 'door'].includes(p.cat) || S.prefs.layers[p.cat] !== false
function insidePlayers(floor) {
  if (!S.prefs.layers.players) return []
  return mapPlayers(true).filter(p => p.floor === floor)
}
async function setPlace(place, floor) {
  if (place === 'reactor' && !canInside()) place = 'island'
  if (place === 'reactor' && !mapIn) {
    mapIn = GameMap.create(REACTOR_BOUNDS)
    mapIn.init($('#map-in'), { bubble: $('#bubble'), choose: chooseAt, view: s => { if (inside()) updateScale(s) },
      pick: (m, x, y) => { $('#chooser').hidden = true; if (!m && canTeleport() && Number.isFinite(x) && Number.isFinite(y)) showSpotCard(x, y); else showCard(m) },
      move: (x, y, within) => { $('#coords').textContent = within ? tt('posXY', I18n.meters(x), I18n.meters(y)) : '' } })
    for (const ev of ['pointerdown', 'wheel']) $('#map-in').addEventListener(ev, () => { $('#chooser').hidden = true }, { passive: true })
  }
  const moved = S.place !== place
  if (place === 'reactor') S.floor = floor ?? (moved ? reactorFloorFor(myMapPosition()) ?? 0 : S.floor)
  S.place = place
  $('#map').hidden = place === 'reactor'; $('#map-in').hidden = place !== 'reactor'
  $('#chooser').hidden = true; $('#bubble').hidden = true; $('#card').hidden = true
  theMap().select(null)
  if (moved) theMap().resize()
  if (inside()) mapIn.setPlan(`/assets/reactor/floor-${S.floor}.png`)
  updateScale(theMap().scale())
  renderPanel(); updateMap()
  if (!inside() || insidePlaces.length) return
  const ref = await loadRef('reactor-interior')
  insidePlaces = ((ref && ref.pois) || []).filter(p => FIXED_INSIDE[p[3]])
  if (inside()) { renderPanel(); updateMap() }
}
function drawInside() {
  mapIn.setMode({ icons: iconsMode() })
  mapIn.setData({ points: insidePoints().filter(p => p.floor === S.floor && insideShown(p)), players: insidePlayers(S.floor) })
}
// The switch above the map: outside or inside, then the floor. A dot marks where I am.
function paintPlace() {
  const el = $('#map-place'), on = canInside(), mine = reactorFloorFor(myMapPosition())
  if (inside() && !on) { setPlace('island'); return }
  el.hidden = !on
  const seg = (arg, label, active, here) => `<button data-act="place" data-arg="${arg}" class="${active ? 'on' : ''}${here ? ' here' : ''}" aria-pressed="${active}">${esc(label)}</button>`
  const html = !on ? '' : `<div class="segments">${seg('island', tt('placeOutside'), !inside(), false)}${seg('reactor', tt('reactorInterior'), inside(), mine !== null && !inside())}</div>${inside()
    ? `<div class="segments floors" role="group" aria-label="${esc(tt('reactorFloorLabel'))}">${REACTOR_FLOORS.map(([n]) => seg('floor:' + n, tt('reactorFloor', I18n.nb(n)), S.floor === n, mine === n && S.floor !== n)).join('')}</div>` : ''}`
  if (el._html !== html) { el._html = html; setHtml(el, html) }
}
function renderInsidePanel() {
  const all = insidePoints(), here = all.filter(p => p.floor === S.floor), count = (list, id) => list.filter(p => p.cat === id).length
  const layers = LOOT_INSIDE.filter(id => LAYER[id] && count(all, id)).map(id => `<label class="layer"><input type="checkbox" data-layer="${id}" ${S.prefs.layers[id] !== false ? 'checked' : ''}>${legendMark(LAYER[id])}<span>${esc(layerName(LAYER[id]))}</span><small>${I18n.nb(count(here, id))}</small></label>`).join('')
  const players = LAYER.players ? `<label class="layer"><input type="checkbox" data-layer="players" ${S.prefs.layers.players ? 'checked' : ''}>${legendMark(LAYER.players)}<span>${esc(layerName(LAYER.players))}</span><small>${I18n.nb(insidePlayers(S.floor).length)}</small></label>` : ''
  const monsters = `<label class="layer"><input type="checkbox" data-layer="monster" ${S.prefs.layers.monster ? 'checked' : ''}>${legendMark(LAYER.monster)}<span>${esc(layerName(LAYER.monster))}</span><small data-count="monster">${layerCount('monster')}</small></label>`
  const seen = all.some(p => p.raw !== 'inside')
  setHtml($('#panel'), `<div class="map-search"><input id="search" type="search" placeholder="${esc(tt('searchPlace'))}" aria-label="${esc(tt('searchPlace'))}" value="${esc(S.prefs.search)}" autocomplete="off">
      <div id="results" aria-live="polite"></div></div>
    <div class="rows compact">${row(esc(G('Map/FECategory_name')), reactorText())}</div>
    <h3>${esc(tt('reactorFloor', I18n.nb(S.floor)))}</h3>${players}${monsters}${layers}
    ${canWhole() && !seen ? `<p class="note">${t('insideNotVisited')}</p>` : ''}`)
  renderResults()
}
function updateScale(s) {
  const target = 110 / s / 100, p = Math.pow(10, Math.floor(Math.log10(target))), n = [1, 2, 5, 10].map(k => k * p).filter(v => v <= target).pop() || p
  const el = $('#scale')
  el.innerHTML = `<i></i>${esc(I18n.distance(n))}`
  el.firstChild.style.width = Math.round(n * 100 * s) + 'px'
}
// Relief of the map: an option of this browser. Without WebGL 2 the flat map stays and the option goes back to off.
function reliefOff() { S.prefs.relief = false; I18n.store.set('sr.relief', 'off'); toast(tt('reliefFailed')); renderPanel() }
// The detail of the 3D view: light for a small computer, normal, fine.
function applyDetail() { if (typeof MapRelief !== 'undefined' && MapRelief.setDetail) { MapRelief.setDetail({ low: 0, mid: 1, high: 2 }[S.prefs.detail] ?? 1); window.dispatchEvent(new Event('resize')) } }
async function applyRelief() { applyDetail(); if (!await GameMap.setRelief(S.prefs.relief) && S.prefs.relief) reliefOff() }
function paintNorth(yaw) {
  const b = $('#north'), hide = !yaw || inside()
  if (b.hidden !== hide) b.hidden = hide
  if (!hide) b.firstElementChild.style.transform = `rotate(${-yaw}rad)`
}
function initMap() {
  if (S.mapReady) return
  S.mapReady = true
  if (matchMedia('(max-width: 760px)').matches) $('#view-map').classList.add('collapsed')
  GameMap.init($('#map'), {
    bubble: $('#bubble'), pick: (m, x, y) => { $('#chooser').hidden = true; if (!m && (canTeleport() || canPlace()) && Number.isFinite(x) && Number.isFinite(y)) showSpotCard(x, y); else showCard(m) }, choose: chooseAt, view: (s, yaw) => { if (!inside()) updateScale(s); paintNorth(yaw) }, lost: reliefOff,
    move: (x, y, inside) => { $('#coords').textContent = inside ? tt('posXY', I18n.meters(x), I18n.meters(y)) : '' },
  })
  // The list of things on top of each other closes as soon as the map moves or is clicked again.
  for (const ev of ['pointerdown', 'wheel']) $('#map').addEventListener(ev, () => { $('#chooser').hidden = true }, { passive: true })
  // Opened while I am inside the Forgotten Engine: the map opens on that place.
  if (reactorFloorFor(myMapPosition()) !== null) setPlace('reactor').catch(() => {})
  updateMap()
  if (S.prefs.relief) applyRelief()
}

// ---- Administration view -------------------------------------------------------------------------------------------------------
// The server settings form. path: key in the settings returned by
// /api/admin/settings; cast turns the select value back into its type.
const yesNoOptions = () => [['true', G('UICommon/ButtonYes')], ['false', G('UICommon/ButtonNo')]]
const SETTINGS_FORM = [
  ['grpAccess', [
    { path: 'server.joinPassword', label: 's_joinPassword', options: () => [['required', tt('v_required')], ['none', tt('v_none')]] },
    { password: 'player', label: 's_playerPassword' },
    { password: 'admin', label: 'gameAdminPassword' },
    { note: 'passwordNote' },
  ]],
  ['blockSaves', [
    { path: 'server.autosave', label: 's_autosave', options: () => [...[15, 30, 60].map(m => [String(m), I18n.unit(m, 'minute')]), ['off', tt('v_off')]] },
    { path: 'server.saveOnStop', label: 's_saveOnStop', cast: 'bool', options: yesNoOptions },
    { path: 'server.saveOnEmpty', label: 's_saveOnEmpty', cast: 'bool', options: yesNoOptions },
    { path: 'server.snapshots', label: 's_snapshots', number: [1, 50] },
    { path: 'server.dailyArchives', label: 's_dailyArchives', number: [0, 60] },
  ]],
  ['grpLog', [
    { path: 'server.gameLog', label: 's_gameLog', options: () => [['full', tt('v_full')], ['events', tt('v_events')]] },
    { path: 'server.publicAddress', label: 's_publicAddress', options: () => [['show', tt('v_show')], ['hide', tt('v_hide')]] },
    { path: 'server.logStyle', label: 's_logStyle', options: () => [['unicode', 'Unicode'], ['plain', tt('v_plain')]] },
    { path: 'server.timeZone', label: 's_timeZone', text: 'Europe/Paris' },
  ]],
  ['grpUpdates', [
    { path: 'server.steamMode', label: 's_steamMode', options: () => [['none', tt('v_noUpdate')], ['check', tt('v_checkVersion')], ['update', tt('v_updateGame')], ['validate', tt('v_verifyFiles')]] },
    { path: 'server.release', label: 's_release', text: () => tt('v_latest') },
  ]],
  ['grpWorld', [
    { path: 'server.worldMissing', label: 's_worldMissing', options: () => [['stop', tt('v_stop')], ['create', tt('v_create')]] },
    { path: 'server.saveName', label: 's_saveName', text: 'AutoSave0' },
  ]],
  ['grpWebInterface', [
    { path: 'web.wholeMapForPlayers', label: 'wholeMapForPlayers', cast: 'bool', options: yesNoOptions },
    { path: 'web.otherPlayers', label: 's_otherPlayers', options: () => [['none', tt('v_othersNone')], ['position', tt('v_othersPosition')], ['details', tt('v_othersDetails')]] },
    { note: 'otherPlayersNote' },
    { path: 'web.fogDefault', label: 's_fogDefault', options: () => [['light', tt('fogSeeThrough')], ['black', tt('fogBlack')]] },
    { path: 'web.iconsDefault', label: 's_iconsDefault', options: () => [['ui', tt('iconsUi')], ['game', tt('iconsGame')]] },
    { path: 'web.publicHosts', label: 's_publicHosts', text: 'atlas.example.com', mainOnly: true },
    { note: 'publicHostsNote' },
    { path: 'web.trustedProxies', label: 's_trustedProxies', text: '172.17.0.2', cast: 'list', mainOnly: true },
    { note: 'trustedProxiesNote' },
    { proxySeen: true },
    { path: 'web.refresh', label: 's_refresh', options: () => [['fast', tt('v_refreshFast')], ['normal', tt('v_refreshNormal')], ['light', tt('v_refreshLight')]] },
    { note: 'refreshNote' },
  ]],
  // Teleportation of a player from the map: the main administrator alone turns it on or off.
  ['grpTeleport', [
    { path: 'web.teleport', label: 's_teleport', cast: 'bool', options: yesNoOptions, mainOnly: true },
    { path: 'web.teleportOutside', label: 's_teleportOutside', cast: 'bool', options: yesNoOptions, mainOnly: true },
    { path: 'web.teleportPlayers', label: 's_teleportPlayers', options: () => [['off', tt('v_tpOff')], ['limit', tt('v_tpLimit')], ['anywhere', tt('v_tpAnywhere')]], mainOnly: true },
    { note: 'teleportSettingsNote' },
  ]],
  ['grpNetwork', [
    { path: 'server.gamePort', label: 's_gamePort', number: [1024, 65535] },
    { note: 'gamePortNote' },
    { portCheck: true },
  ]],
  ['grpAdvanced', [
    { path: 'server.eosDelay', label: 's_eosDelay', number: [0, 120], unit: () => unitLabel('second') },
    { path: 'server.ensurePercent', label: 's_ensurePercent', cast: 'number', options: () => [['0', I18n.pct(0)], ['100', I18n.pct(1)]] },
    // Test option: console commands of the engine through the control service (inside the container only).
    { path: 'server.controlConsole', label: 's_controlConsole', cast: 'bool', options: yesNoOptions },
    // The supervisor restarts the Web interface when it stops answering (the game goes on).
    { path: 'server.webWatchdog', label: 's_webWatchdog', cast: 'bool', options: yesNoOptions },
  ]],
]
const getPath = (o, p) => p.split('.').reduce((a, k) => a && a[k], o)
const setPath = (o, p, v) => { const k = p.split('.'); const last = k.pop(); k.reduce((a, x) => (a[x] = a[x] || {}), o)[last] = v }
const dirtyPaths = () => {
  const a = S.admin
  if (!a.saved) return []
  return SETTINGS_FORM.flatMap(([, items]) => items).filter(i => i.path && String(getPath(a.draft, i.path)) !== String(getPath(a.saved, i.path))).map(i => i.path)
}
function settingField(item) {
  const a = S.admin, value = getPath(a.draft, item.path), id = 'set-' + item.path.replace('.', '-')
  const label = tt(item.label)
  if (item.options) {
    const options = item.options()
    if (!options.some(([v]) => String(v) === String(value))) options.push([String(value), String(value)])
    return `<select id="${id}" data-path="${item.path}" ${item.cast ? `data-cast="${item.cast}"` : ''}>${options.map(([v, text]) => `<option value="${esc(v)}" ${String(value) === String(v) ? 'selected' : ''}>${esc(text)}</option>`).join('')}</select>`
  }
  if (item.number) return `<span class="field"><input id="${id}" type="number" inputmode="numeric" data-path="${item.path}" data-cast="number" value="${esc(value)}" min="${item.number[0]}" max="${item.number[1]}" step="1" aria-label="${esc(label)}">${item.unit ? `<small>${esc(item.unit())}</small>` : ''}</span>`
  const ph = typeof item.text === 'function' ? item.text() : item.text
  return `<input id="${id}" type="text" data-path="${item.path}" ${item.cast ? `data-cast="${item.cast}"` : ''} value="${esc(Array.isArray(value) ? value.join(', ') : value)}" placeholder="${esc(ph)}" spellcheck="false" autocomplete="off">`
}
// One field group of the form (fieldset), or the same fields alone in a card (access).
function settingItems(items, dirty) {
  const a = S.admin
  return items.map(item => {
    if (item.note) return `<p class="note">${t(item.note)}</p>`
    // This very page came through a proxy that is not declared: its address, one click to declare it.
    if (item.proxySeen) return a.proxySeen ? `<p class="notice warn"><span>${t('proxySeen', a.proxySeen)}</span><button class="ghost" data-act="proxyadd">${t('proxyAdd')}</button></p>` : ''
    if (item.portCheck) return `<div id="port-check" aria-live="polite">${portCheckHtml()}</div>`
    if (item.password) return `<div class="setting"><span>${t(item.label)}</span><span class="field">${a.passwords[item.password] ? `<span class="tag ok">${t('isSet')}</span>` : ''}<button class="ghost" data-act="password" data-arg="${item.password}">${t('change')}</button></span></div>`
    const id = 'set-' + item.path.replace('.', '-')
    // Settings of the main administrator: shown to the other administrators, but they cannot change them.
    const field = item.mainOnly && !(S.user && S.user.main) ? settingField(item).replace(/<(select|input)\b/g, '<$1 disabled title="' + esc(tt('mainAdminOnly')) + '"') : settingField(item)
    return `<div class="setting ${dirty.has(item.path) ? 'changed' : ''}"><label for="${id}">${t(item.label)}</label>${field}</div>`
  }).join('')
}
// Is the chosen game port published by Docker? The interface cannot change Docker (it has no access to it): it looks, and gives the change to make.
const portSeen = { port: null, published: null, open: [] }
function portCheckHtml() {
  const port = S.admin.draft?.server.gamePort
  if (!Number.isInteger(port) || portSeen.port !== port || portSeen.published === null) return ''
  if (portSeen.published) return `<p class="notice ok">${t('portPublished', String(port))}</p>`
  return `<div class="notice warn port-how"><p>${t('portMissing', String(port))}</p>${portSeen.open.length ? `<p>${t('portOpen')}</p><div class="buttons">${portSeen.open.map(p => `<button type="button" class="ghost" data-act="useport" data-arg="${p}">${p}</button>`).join('')}</div>` : ''}<p>${t('portAdd')}</p><p><b>Unraid</b> ${t('portUnraid', String(port))}</p><p><b>Compose</b> <code>- "${port}:${port}/udp"</code></p><p><b>CLI</b> <code>-p ${port}:${port}/udp</code></p></div>`
}
async function checkPort() {
  const port = S.admin.draft?.server.gamePort
  if (!Number.isInteger(port)) return
  let r = null
  try { r = await api('/api/admin/port-check?port=' + port) } catch { /* not a usable port, or no answer: nothing is said */ }
  if (S.admin.draft?.server.gamePort !== port) return
  Object.assign(portSeen, { port, published: r ? r.published : null, open: r && r.open || [] })
  setHtml($('#port-check'), portCheckHtml())
}
const readPasswords = a => { if (a.pwState) a.passwords = { admin: !!a.pwState.admin, player: !!a.pwState.player } }
// The access fields (passwords) have their own card in the Access section; every other group is in the server settings card.
// One save bar for both, at the bottom of the page while something is changed.
function renderSettings() {
  const a = S.admin
  if (!a.draft) {
    setHtml($('#adm-settings'), `<article class="block admin"><p class="note">${t('loading')}</p></article>`)
    setHtml($('#adm-access'), block(t('passwordsTitle'), `<p class="note">${t('loading')}</p>`, 'admin'))
    return
  }
  const dirty = new Set(dirtyPaths())
  const access = SETTINGS_FORM.find(([title]) => title === 'grpAccess')
  const ps = a.pwState, warn = []
  if (ps && !ps.admin) warn.push(`<p class="notice warn">${t('pwWarnAdmin')}</p>`)
  if (ps && ps.joinRequired && !ps.player) warn.push(`<p class="notice bad">${t('pwWarnPlayer')}</p>`)
  const mainPw = S.user && S.user.main ? `<div class="buttons"><button class="ghost" data-act="adminpw" data-arg="show">${t('adminPwShow')}</button><button class="ghost" data-act="adminpw" data-arg="new">${t('adminPwNew')}</button></div>` : ''
  setHtml($('#adm-access'), block(t('passwordsTitle'), warn.join('') + settingItems(access[1], dirty) + mainPw, 'admin'))
  const groups = SETTINGS_FORM.filter(([title]) => title !== 'grpAccess').map(([title, items]) => `<fieldset class="block admin"><legend>${t(title)}</legend>${settingItems(items, dirty)}</fieldset>`).join('')
  setHtml($('#adm-settings'), `<p class="note">${t('settingsNote')}</p><div class="set-cols">${groups}</div>`)
  paintSavebar(dirty.size)
  if (portSeen.port !== a.draft.server.gamePort) checkPort()
}
function paintSavebar(n) {
  const bar = $('#adm-savebar')
  if (!bar) return
  bar.hidden = !n
  if (!bar.firstChild) bar.innerHTML = `<span role="status"></span><button class="ghost" data-act="discard">${t('discard')}</button><button class="primary" data-act="savesettings">${t('saveSettings')}</button>`
  bar.querySelector('span').textContent = tt('unsavedChanges', n)
}
function renderRestartBanner() {
  const el = $('#adm-restart')
  if (!el) return
  const show = S.restartNeeded && gameState() !== 'stopped'
  setHtml(el, show ? `<div class="notice warn"><span>${t('restartNeededBanner')}</span><button data-act="game" data-arg="restart" ${lockedAttr()}>${t('restartGame')}</button></div>` : '')
}
// Maintenance: what the interface can do itself, on Unraid or any Docker (it has no access to Docker: the container is restarted or
// stopped from Docker itself).
function renderMaintenance() {
  const el = $('#adm-maint')
  if (!el) return
  const action = (id, title, text, cls) => `<div class="block admin mt"><b>${t(title)}</b><small>${t(text)}</small><button data-act="maint" data-arg="${id}" class="${cls}">${t(title)}</button></div>`
  setHtml(el, `<div class="mts">${action('restart-web', 'maintRestartWeb', 'maintRestartWebText', '')}${action('reset-stats', 'maintResetStats', 'maintResetStatsText', 'caution')}</div><p class="note">${t('maintDockerNote')}</p>`)
}
function askMaintenance(action) {
  const title = action === 'restart-web' ? 'maintRestartWeb' : 'maintResetStats', text = action === 'restart-web' ? 'maintRestartWebConfirm' : 'maintResetStatsConfirm'
  modal(tt(title), `<p>${t(text)}</p>`, [{ label: tt('cancel'), kind: 'ghost' }, {
    label: tt(title), kind: action === 'reset-stats' ? 'caution' : 'primary',
    run: async () => {
      const r = await api('/api/admin/maintenance', { method: 'POST', body: { action } })
      if (action === 'restart-web') { toast(tt('maintRestartWebDone')); setTimeout(() => location.reload(), 4000) }
      else { toast(r && r.backup ? tt('maintResetStatsDone', r.backup) : tt('maintResetStatsDoneNoFile')); await loadStatus(); renderAll() }
    },
  }])
}
const tag = (text, cls = '') => `<span class="tag ${cls}">${esc(text)}</span>`
// Worlds and archives: one useful button per line, the rest in the « ⋯ » menu of the line.
const actBtn = (action, label, target, cls = '', attrs = '') => `<button class="${cls}" data-act="${action}" ${target} ${attrs}>${t(label)}</button>`
const moreMenu = items => `<button type="button" class="more" data-act="rowmenu" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(tt('moreActions'))}" title="${esc(tt('moreActions'))}">⋯</button><template>${items}</template>`
function worldActions(w) {
  const target = `data-arg="${esc(w.name)}" data-save="${esc(w.saveName || '')}"`, locked = lockedAttr()
  if (w.pending) return w.active ? '' : actBtn('useworld', 'use', target, 'ghost', locked) + moreMenu(actBtn('editworlddraft', 'editWorldDraft', target, '', locked) + actBtn('discardworlddraft', 'deleteWorld', target, 'caution', locked))
  return (w.active ? '' : actBtn('useworld', 'use', target, 'ghost', locked)) + moreMenu(actBtn('savedetails', 'detailsBtn', target) + saveDownload(w.name, 'world')
    + (!w.active && w.hasSave === false ? actBtn('editworldsettings', 'prepareWorldSettings', target, '', locked) : '')
    + (w.active ? '' : actBtn('deleteworld', 'deleteWorld', target, 'caution', locked)))
}
const saveFileTag = name => name && name !== 'AutoSave0.sav' ? tag(name) : ''
// What a save says of its game: [key, icon, label, value of an overview]. The same list describes a world and compares two saves.
const BUILT_ICONS = { cores: 't_basecore', producing: 't_crafter', harvesting: 't_mechanicaldrill', energy: 't_solarpowergenerator' }
const SAVE_FACTS = [
  ['geoscanners', () => ico('antenna'), () => t('geoActivated'), o => o.geoscanners?.activated, o => o.geoscanners?.total],
  ['bases', () => ico('abandonedBase'), () => t('basesSearched'), o => o.bases?.searched, o => o.bases?.total],
  ['dataPoints', () => '<img class="wicon" src="/assets/items/t_sr_datapointsicon_128x128-64.png" width="20" height="20" alt="">', () => t('dataPoints'), o => o.dataPoints],
  ...[['cores', 'builtCores', o => o.cores?.count || 0], ['producing', 'builtProducing', o => o.built?.producing], ['harvesting', 'builtHarvesting', o => o.built?.harvesting], ['energy', 'builtEnergy', o => o.built?.energy]]
    .map(([k, label, value]) => [k, () => `<img class="wicon" src="/assets/items/${BUILT_ICONS[k]}_icon-64.png" width="20" height="20" alt="">`, () => t(label), value]),
]
// Where the game was, at a glance: the time played and the engine first, then what was found and built, then the corporations.
function gameStateHtml(w) {
  const o = w.overview
  if (!o) return `<p class="note">${t('unavailable')}</p>`
  const big = (label, value, cls = '', more = '') => `<div class="gs-big ${cls}"><small>${label}</small><b>${value}</b>${more}</div>`
  // Somebody this interface never saw online has no name here: they are only counted.
  const unnamed = (o.players || 0) - (o.people || []).length
  const people = o.people && o.people.length ? esc(o.people.join(', ')) + (unnamed > 0 ? ` +${I18n.nb(unnamed)}` : '') : ''
  // The two that have an end are shown with the big ones, with their bar.
  const ended = SAVE_FACTS.filter(f => f[4] && f[4](o)).map(([, , label, value, total]) => big(label(), ofTotal(value(o), total(o)), '', bar(value(o), total(o)))).join('')
  const facts = SAVE_FACTS.filter(f => !f[4] && f[3](o) != null).map(([k, icon, label, value]) => `<div class="gs-f">${icon()}<span>${label()}${k === 'cores' && o.cores ? ` <small>${t('sdMaxLevel', gameLevel(o.cores.level))}</small>` : ''}</span><b>${I18n.nb(value(o))}</b></div>`).join('')
  const corps = (o.corporations || []).map(c => { const d = corpData?.corporations?.find(x => x.id === c.name); return `<span class="gs-c">${d && d.logo ? `<img src="${esc(d.logo)}" width="26" height="26" alt="">` : ''}<span>${corporationName(c.name)}</span><b>${t('levelN', c.level)}</b></span>` }).join('')
  return `<div class="gs-top">${o.playtime != null ? big(t('sdPlaytime'), esc(I18n.duration(o.playtime))) : ''}${o.reactor != null ? big(esc(G('Map/FECategory_name')), t(o.reactor ? 'reactorActive' : 'reactorInactive'), o.reactor ? 'ok' : '') : ''}${big(t('sheetPlayers'), `${I18n.nb(o.players || 0)}${people ? ` <small>${people}</small>` : ''}`)}${ended}</div>
    <div class="gs-facts">${facts}</div>${corps ? `<div class="gs-corps">${corps}</div>` : ''}`
}
// What changed from one save to a later one, in small labels. from, to: overviews. Empty when nothing did.
function saveChanges(from, to, labelled = true) {
  if (!from || !to) return []
  const out = [], signed = n => (n > 0 ? '+' : '−') + I18n.nb(Math.abs(n)), chip = (icon, label, value) => out.push(`<span class="chg">${icon}${label ? `<span>${label}</span>` : ''}<b>${value}</b></span>`)
  // Beside the time played of the save itself, the difference needs no name.
  const time = (to.playtime ?? 0) - (from.playtime ?? 0)
  if (Math.abs(time) >= 60) chip('', labelled ? t('sdPlaytime') : '', esc((time > 0 ? '+' : '−') + I18n.duration(Math.abs(time))))
  if (from.reactor != null && to.reactor != null && from.reactor !== to.reactor) chip(ico('forgottenEngine'), esc(G('Map/FECategory_name')), t(to.reactor ? 'reactorActive' : 'reactorInactive'))
  for (const [, icon, label, value] of SAVE_FACTS) { const d = (value(to) ?? 0) - (value(from) ?? 0); if (d && value(to) != null && value(from) != null) chip(icon(), label(), signed(d)) }
  for (const c of to.corporations || []) { const b = (from.corporations || []).find(x => x.name === c.name); if (b && b.level !== c.level) chip('', corporationName(c.name), `${I18n.nb(b.level)} → ${I18n.nb(c.level)}`) }
  if ((to.players || 0) !== (from.players || 0)) chip('', t('sheetPlayers'), signed(to.players - from.players))
  return out
}
function renderWorlds() {
  const a = S.admin, at = w => (w.lastSave ? new Date(w.lastSave).getTime() : 0)
  const worlds = a.worlds.slice().sort((x, y) => Number(y.active) - Number(x.active) || at(y) - at(x) || x.name.localeCompare(y.name, I18n.lang))
  const tags = w => `${w.active ? tag(tt('active'), 'ok') : ''}${w.pending ? tag(tt('worldPending')) : w.restored ? tag(tt('restoredTag')) : ''}${w.pendingEdit ? tag(tt('worldSettingsPrepared')) : ''}${saveFileTag(w.saveName)}`
  const line = w => [w.overview?.playtime != null ? esc(I18n.duration(w.overview.playtime)) : '', w.lastSave ? `<span class="ago" data-at="${esc(w.lastSave)}">${esc(agoText(w.lastSave))}</span>` : ''].filter(Boolean).join(' · ') || '—'
  const s = a.saved?.server
  const rules = !s ? '' : `<details class="rules" ${matchMedia('(max-width: 1000px)').matches ? '' : 'open'}><summary>${t('howTitle')}</summary><ul><li>${s.autosave === 'off' ? t('howAutoOff') : t('howAuto', I18n.unit(Number(s.autosave), 'minute'))}</li><li>${t('howKeep', s.snapshots, s.dailyArchives)}</li><li>${t('howPin')}</li><li>${t('howRestore')}</li></ul></details>`
  setHtml($('#adm-worlds'), block(t('blockWorlds'), `<ul class="wls">${worlds.map(w => w.pending
    ? `<li class="wl-row"><div class="wl-b"><b>${esc(w.name)}</b>${tags(w)}</div><div class="save-acts">${worldActions(w)}</div></li>`
    : `<li class="wl-row${w.name === a.archiveWorld ? ' picked' : ''}"><button type="button" class="wl-b" data-act="pickworld" data-arg="${esc(w.name)}" aria-pressed="${w.name === a.archiveWorld}"><b>${esc(w.name)}</b>${tags(w)}<small>${line(w)}</small></button></li>`).join('')}</ul>
    <div class="buttons"><button data-act="newworld" ${lockedAttr()}>${t('newWorld')}</button>${S.demo ? '' : `<button class="ghost" data-act="importworld" ${lockedAttr()}>${t('importSave')}</button>`}</div>${rules}`, 'admin'))
  renderWorld()
}
// The world picked in the list: where its game is, and what can be done with it.
function renderWorld() {
  const a = S.admin, w = a.worlds.find(x => x.name === a.archiveWorld && !x.pending)
  setHtml($('#adm-world'), w ? `<article class="block admin wd"><header class="wd-h"><div><h2>${esc(w.name)}${w.active ? tag(tt('active'), 'ok') : ''}${w.restored ? tag(tt('restoredTag')) : ''}</h2><small>${w.lastSave ? t('lastSave') + ' · ' + I18n.dateTime(w.lastSave) : '—'}${w.sizeBytes != null ? ' · ' + I18n.size(w.sizeBytes) : ''}</small></div><div class="save-acts">${worldActions(w)}</div></header>${gameStateHtml(w)}</article>` : '')
  dyn($('#adm-world'))
}
const PIN = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"><path d="M5.5 1.8h5l-.8 4.4 2.3 2.6H4l2.3-2.6zM8 8.8v5.4"/></svg>'
// The archives as a story, day by day: for each one, what the game gained since the one before it.
const dayTitle = iso => { const d = new Date(iso), n = new Date(), day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(), diff = Math.round((day(n) - day(d)) / 86400000); return diff < 2 ? new Intl.RelativeTimeFormat(I18n.lang, { numeric: 'auto' }).format(-Math.max(0, diff), 'day') : new Intl.DateTimeFormat(I18n.lang, { weekday: 'long', day: 'numeric', month: 'long' }).format(d) }
function archiveRow(x, before) {
  const target = `data-arg="${esc(x.name)}" data-save="${esc(x.saveName || 'AutoSave0.sav')}"`, pin = esc(tt(x.kept ? 'keptTag' : 'keepArchiveBtn')), changes = saveChanges(before?.overview, x.overview, false)
  const text = !x.overview ? t('unavailable') : !before ? t('arcFirst') : changes.length ? '' : t('arcSame')
  return `<li class="arc${before && x.overview && !changes.length ? ' same' : ''}"><time datetime="${esc(x.time)}">${I18n.time(x.time)}</time><div class="arc-b"><div class="arc-t">${x.overview?.playtime != null ? `<b>${esc(I18n.duration(x.overview.playtime))}</b>` : ''}${x.daily ? tag(tt('dailyTag')) : ''}${saveFileTag(x.saveName)}${x.verified ? '' : tag(tt('archiveNoChecksum'))}${text ? `<small>${text}</small>` : ''}</div>${changes.length ? `<div class="chgs">${changes.join('')}</div>` : ''}</div>
    <div class="save-acts"><button type="button" class="pin${x.kept ? ' on' : ''}" data-act="keeparchive" ${target} aria-pressed="${!!x.kept}" aria-label="${pin}" title="${esc(tt('keepArchiveHint'))}" ${lockedAttr()}>${PIN}</button>${actBtn('restore', 'restore', target, 'ghost', lockedAttr())}${moreMenu(actBtn('archivedetails', 'detailsBtn', target) + saveDownload(S.admin.archiveWorld, 'archive', x.saveName, x.name) + actBtn('deletearchive', 'deleteArchive', target, 'caution', lockedAttr()))}</div></li>`
}
// Rows of a day. Two archives or more in a row with nothing new take a single line, which opens.
function dayRows(rows) {
  let html = ''
  for (let i = 0; i < rows.length;) {
    let n = i
    while (n < rows.length && rows[n].same) n++
    if (n - i < 2) { html += archiveRow(rows[i].x, rows[i].before); i++; continue }
    const run = rows.slice(i, n), key = run[n - i - 1].x.name, open = S.arcOpen.has(key)
    html += `<li class="arc same fold"><time datetime="${esc(run[0].x.time)}">${I18n.time(run[0].x.time)}</time><button type="button" class="linkbtn" data-act="arcfold" data-arg="${esc(key)}" aria-expanded="${open}">${t('arcSameRun', n - i)}</button></li>`
    if (open) html += run.map(r => archiveRow(r.x, r.before)).join('')
    i = n
  }
  return html
}
function renderArchives() {
  const a = S.admin, list = a.archives.slice().sort((x, y) => new Date(y.time) - new Date(x.time)), days = []
  const earlier = (x, i) => list.slice(i + 1).find(y => (y.saveName || '') === (x.saveName || ''))
  list.forEach((x, i) => {
    const d = dayTitle(x.time), before = earlier(x, i)
    if (!days.length || days[days.length - 1][0] !== d) days.push([d, []])
    // The latest archive always has its own row; behind it, those with nothing new are folded together.
    days[days.length - 1][1].push({ x, before, same: i > 0 && !!before && !!x.overview && !saveChanges(before.overview, x.overview, false).length })
  })
  setHtml($('#adm-archives'), block(a.archiveWorld ? t('archivesOf', a.archiveWorld) : t('archives'), a.archivesLoading ? `<p class="note">${t('loading')}</p>` : list.length ? `<div class="arcs">${days.map(([d, rows]) => `<h3>${esc(d)}</h3><ul>${dayRows(rows)}</ul>`).join('')}</div>` : `<p class="empty">${t('noArchives')}</p>`, 'admin'))
}
// ---- Menu of a line: one floating list for the page. It is in the top layer, so no scrolling list cuts it.
let menuOpener = null, menuClosedAt = 0
function rowMenu() {
  let m = $('#rowmenu')
  if (m) return m
  m = document.createElement('div')
  m.id = 'rowmenu'; m.popover = 'auto'; m.setAttribute('role', 'menu')
  document.body.append(m)
  m.addEventListener('toggle', e => {
    if (e.newState === 'open') return
    menuClosedAt = performance.now()
    if (menuOpener) menuOpener.setAttribute('aria-expanded', 'false')
  })
  // The choice goes on to the common click handler; the focus goes back to the line first, for the window that may open.
  m.addEventListener('click', e => { if (e.target.closest('button:not(:disabled), a')) { closeRowMenu(); if (menuOpener && menuOpener.isConnected) menuOpener.focus({ preventScroll: true }) } })
  m.addEventListener('keydown', e => {
    const items = [...m.querySelectorAll('button:not(:disabled), a')], i = items.indexOf(document.activeElement)
    const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: -1 }[e.key]
    if (to == null || !items.length) return
    e.preventDefault(); items[(to + items.length) % items.length].focus()
  })
  addEventListener('scroll', closeRowMenu, true); addEventListener('resize', closeRowMenu)
  return m
}
function closeRowMenu() { const m = $('#rowmenu'); if (m && m.matches(':popover-open')) m.hidePopover() }
function openRowMenu(button) {
  const m = rowMenu()
  // The press on the button has just closed its own menu: this click must not open it again.
  if (menuOpener === button && performance.now() - menuClosedAt < 250) return
  menuOpener = button
  m.innerHTML = button.nextElementSibling.innerHTML
  for (const x of m.children) x.setAttribute('role', 'menuitem')
  m.showPopover()
  button.setAttribute('aria-expanded', 'true')
  const z = uiZoom(), r = button.getBoundingClientRect(), b = { right: r.right / z, top: r.top / z, bottom: r.bottom / z }, w = m.offsetWidth, h = m.offsetHeight
  m.style.left = Math.max(8, Math.min(innerWidth / z - w - 8, b.right - w)) + 'px'
  m.style.top = (b.bottom + 4 + h > innerHeight / z - 8 ? Math.max(8, b.top - h - 4) : b.bottom + 4) + 'px'
  m.querySelector('button:not(:disabled), a')?.focus({ preventScroll: true })
}
function renderAdmins() {
  setHtml($('#adm-admins'), block(t('administrators'), `<div class="rows">${S.admin.admins.map(x => `<div class="person"><span class="avatar">${esc([...(x.name || '?')][0] || '?')}</span><div><b>${esc(x.name || x.steamId)}</b><small>${[x.main ? t('mainAdmin') : '', x.name ? esc(x.steamId) : ''].filter(Boolean).join(' · ')}</small></div>${x.main ? '' : `<button class="ghost" data-act="removeadmin" data-arg="${esc(x.steamId)}">${t('remove')}</button>`}</div>`).join('')}</div>
    <div class="buttons"><button data-act="addadmin">${t('addAdmin')}</button></div><p class="note">${t('adminsNote')}</p>`, 'admin'))
}
// The page in three parts, one at a time: everything on one long page was hard to find one's way in.
const ADMIN_TABS = [['worlds', 'secWorldsSaves'], ['settings', 'blockServerSettings'], ['ingame', 'admInGame'], ['access', 'secAccessMaint']]
// opts.settings === false: the server settings form is left alone (status updates must never redraw what is being typed).
function renderAdmin(opts = {}) {
  if (!isAdmin()) return
  if (!$('#adm-worlds')) {
    const pane = (id, body) => `<section class="adm-p" id="adm-p-${id}" role="tabpanel" aria-labelledby="adm-t-${id}">${body}</section>`
    $('#view-admin').innerHTML = `<div id="adm-restart"></div><header class="cx-head"><div class="cx-h"><h1></h1></div><div class="segments adm-tabs" role="tablist">${ADMIN_TABS.map(([id]) => `<button type="button" role="tab" id="adm-t-${id}" aria-controls="adm-p-${id}" data-act="admintab" data-arg="${id}"></button>`).join('')}</div></header>
      ${pane('worlds', '<div class="wg"><div id="adm-worlds"></div><div class="wg-r"><div id="adm-world"></div><div id="adm-archives"></div></div></div>')}${pane('settings', '<div id="adm-settings"></div>')}${pane('ingame', '<div id="adm-ingame"></div>')}${pane('access', '<div class="grid duo"><div id="adm-admins"></div><div id="adm-access"></div></div><h2 class="sect-t" id="adm-maint-t"></h2><div id="adm-maint"></div>')}<div class="savebar page-savebar" id="adm-savebar" hidden></div>`
  }
  const text = (el, v) => { if (el.textContent !== v) el.textContent = v }
  text($('#view-admin h1'), tt('tabAdmin')); text($('#adm-maint-t'), tt('secMaintenance'))
  for (const [id, key] of ADMIN_TABS) { const b = $('#adm-t-' + id), on = S.adminTab === id; text(b, tt(key)); b.classList.toggle('on', on); b.setAttribute('aria-selected', on); $('#adm-p-' + id).hidden = !on }
  const bar = $('#adm-savebar')
  if (bar.dataset.lang !== I18n.lang) { bar.innerHTML = ''; bar.dataset.lang = I18n.lang; paintSavebar(dirtyPaths().length) }
  renderRestartBanner(); renderWorlds(); renderArchives(); renderAdmins(); renderMaintenance()
  if (opts.settings !== false || !$('#adm-settings').firstChild) renderSettings()
  if (opts.settings !== false) InGame.render()
}

// ---- Administration: loading and actions -----------------------------------------------------------------------------------------------
let loadingAdmin
function loadAdmin() {
  if (!loadingAdmin) loadingAdmin = readAdmin().finally(() => { loadingAdmin = null })
  return loadingAdmin
}
async function readAdmin() {
  const a = S.admin
  const [settings, worlds, admins, log, pw] = await Promise.allSettled([api('/api/admin/settings'), api('/api/admin/worlds?overview=1'), api('/api/admin/admins'), api('/api/admin/log'), api('/api/admin/passwords')])
  if (a !== S.admin || !isAdmin()) return
  if (pw.status === 'fulfilled') a.pwState = pw.value
  if (settings.status === 'fulfilled') {
    const v = settings.value
    a.saved = { server: v.server, web: v.web }; a.draft = clone(a.saved)
    a.proxySeen = v.proxySeen || null
    if (v.restartNeeded) S.restartNeeded = true
  }
  if (worlds.status === 'fulfilled') {
    setAdminWorlds(a, worlds.value.worlds)
  }
  if (admins.status === 'fulfilled') a.admins = admins.value.admins || []
  if (log.status === 'fulfilled') { a.log = log.value.lines || []; a.levels = log.value.levels || []; a.logAt = Date.now() }
  readPasswords(a)
  a.loaded = true
  // The logos of the corporations, for the state of each world.
  await Promise.all([loadArchives(), loadCorpData().catch(() => {})])
}
async function loadArchives() {
  const a = S.admin
  const world = a.archiveWorld
  let archives = []
  try { if (world) archives = (await api('/api/admin/archives?overview=1&world=' + encodeURIComponent(world))).archives || [] } catch {}
  if (a === S.admin && a.archiveWorld === world) a.archives = archives
}
function setAdminWorlds(admin, worlds) {
  admin.worlds = worlds || []
  const saved = admin.worlds.filter(w => !w.pending)
  if (!saved.some(w => w.name === admin.archiveWorld)) admin.archiveWorld = (saved.find(w => w.active) || saved[0])?.name || ''
}
async function pickWorld(name) {
  if (S.admin.archiveWorld === name) return
  const a = S.admin
  a.archiveWorld = name; a.archives = []; a.archivesLoading = true
  renderWorlds(); renderArchives()
  // On a phone the world is under the list.
  if (matchMedia('(max-width: 1000px)').matches) $('#adm-world').scrollIntoView({ block: 'start', behavior: calm() ? 'auto' : 'smooth' })
  await loadArchives(); if (a.archiveWorld !== name) return
  a.archivesLoading = false; renderArchives()
}
async function reloadWorlds() {
  const a = S.admin
  setAdminWorlds(a, (await api('/api/admin/worlds?overview=1')).worlds)
  await loadArchives()
  renderWorlds(); renderArchives()
}
async function refreshLog() {
  try { const r = await api('/api/admin/log'); S.admin.log = r.lines || []; S.admin.levels = r.levels || []; S.admin.logAt = Date.now() } catch { return }
  paintLog()
}
const GAME_ACTIONS = { save: ['saveNow', 'saveText'], start: ['startGame', 'startDesc'], restart: ['restartGame', 'restartText'], stop: ['stopGame', 'stopText'] }
function askGame(action) {
  if (lockedGuard()) return
  const [title, text] = GAME_ACTIONS[action], n = playerCount()
  const warn = n && (action === 'stop' || action === 'restart') ? `<p class="notice warn">${t('playersWarned', n)}</p>` : ''
  const run = force => async box => {
    if (!force && action === 'restart' && await Restarts.planned(box)) return
    await api('/api/admin/game', { method: 'POST', body: force ? { action, force: true } : { action } })
    if (action === 'restart' || action === 'start') S.restartNeeded = false
    toast(tt('toastDone'))
    await loadStatus(); renderAll(); if (action === 'save') await refreshLog()
  }
  // Stop and restart can also be forced: the game is closed at once, without a save, for a game that no longer answers.
  const forcible = action === 'stop' || action === 'restart'
  modal(tt(title), `<p>${t(text)}</p>${action === 'restart' ? Restarts.delayField() : ''}${warn}${forcible ? `<p class="note">${t('forceStopNote')}</p>` : ''}`, [{ label: tt('cancel'), kind: 'ghost' },
    ...(forcible ? [{ label: tt(action === 'stop' ? 'forceStop' : 'forceRestart'), kind: 'ghost caution', run: run(true) }] : []), {
    // The button says what it does (« Arrêter proprement », « Redémarrer le jeu »…), not just « Confirmer ».
    label: tt(title), kind: forcible ? 'caution' : 'primary', run: run(false),
  }])
}
function askPassword(kind) {
  const label = tt(kind === 'player' ? 's_playerPassword' : 'gameAdminPassword')
  modal(tt('passwordTitle') + ' · ' + label, `<p>${t('passwordText')}</p>
    <div class="form-line"><label for="pw1">${t('newPassword')}</label><input id="pw1" type="password" autocomplete="new-password" spellcheck="false"></div>
    <div class="form-line"><label for="pw2">${t('repeatPassword')}</label><input id="pw2" type="password" autocomplete="new-password" spellcheck="false"></div>`, [{ label: tt('cancel'), kind: 'ghost' }, {
    label: tt('confirm'), kind: 'primary',
    run: async box => {
      const a = box.querySelector('#pw1'), b = box.querySelector('#pw2')
      if (!a.value) throw new UserError(tt('err_passwordInvalid'))
      if (a.value !== b.value) throw new UserError(tt('passwordMismatch'))
      const value = a.value
      a.value = b.value = ''
      const r = await api('/api/admin/password', { method: 'POST', body: { kind, value } })
      S.admin.passwords[kind] = true
      if (!r || r.restartNeeded !== false) S.restartNeeded = true
      toast(tt('toastDone')); renderSettings(); renderRestartBanner()
    },
  }])
}
async function askNewWorld() {
  if (lockedGuard()) return
  const user = S.user
  let defaults
  try { defaults = await api('/api/admin/world-defaults') } catch (e) { toast(errorText(e)); return }
  if (S.user !== user || !isAdmin() || S.view !== 'admin') return
  const form = new GameSettingsForm(defaults.settings, defaults.schema, 'new-world')
  let shownPlayers = 0
  modal(tt('newWorld'), `<p>${t('newWorldText')}</p><div class="form-line"><label for="world-name">${t('worldName')}</label><input id="world-name" type="text" maxlength="64" autocomplete="off" spellcheck="false"></div><p class="note">${t('worldNameHint')}</p>
    ${form.html()}
    <label class="choice"><input id="world-load-now" type="checkbox"> ${t('worldLoadNow')}</label>
    <p class="note" role="status" id="world-game-mode"></p>
    <p class="notice warn" id="world-custom-note" hidden>${t('cfgWarn')}</p>
    <p class="notice warn" id="world-player-warning" role="status" hidden></p>`, [{ label: tt('cancel'), kind: 'ghost' }, {
    label: tt('confirm'), kind: 'primary',
    run: async box => {
      const name = box.querySelector('#world-name').value.trim()
      if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(name)) throw new UserError(tt('worldNameHint'))
      if (form.hasErrors) throw new UserError(tt('err_invalid'))
      const loadNow = box.querySelector('#world-load-now').checked
      const body = { action: 'new', name, loadNow, settings: form.editableValues(), allowDisconnect: loadNow && shownPlayers > 0 }
      let result
      try { result = await api('/api/admin/worlds', { method: 'POST', body }) }
      catch (e) {
        if (e instanceof ApiError && e.code === 'world_players_changed') { await loadStatus(); update() }
        throw e
      }
      toast(tt('toastDone'))
      if (!result.pending) { S.restartNeeded = false; await loadStatus() }
      await reloadWorlds(); renderAll()
    },
  }], { wide: true })
  const box = $('#modal .box'), loadNow = box.querySelector('#world-load-now')
  function update() {
    const customized = form.differences().length > 0
    box.querySelector('#world-game-mode').textContent = tt(customized ? 'worldModeCustom' : 'worldModeStandard')
    box.querySelector('#world-custom-note').hidden = !customized
    shownPlayers = loadNow.checked ? playerCount() : 0
    const warning = box.querySelector('#world-player-warning')
    warning.hidden = !shownPlayers
    warning.textContent = shownPlayers ? tt('settingsModePlayers', shownPlayers) : ''
    box.querySelector('.actions button:last-child').disabled = form.hasErrors
  }
  form.bind(box.querySelector('.cfg-form'), update)
  loadNow.addEventListener('change', update)
  update()
}
async function askWorld(name, imported = false) {
  if (lockedGuard()) return
  const world = S.admin.worlds.find(w => w.name === name)
  const draft = world?.pending
  let edit = null, changes = ''
  if (world?.pendingEdit) {
    try { edit = await savedWorldSettings(name) } catch (e) { toast(errorText(e)); return }
    if (edit.stale || !edit.pendingSettings) { toast(tt('err_worldSaveChanged')); return }
    const form = savedWorldForm(edit)
    changes = gameSettingChangesHtml(form) + `<p class="notice warn">${t(edit.customGame ? 'cfgWarnAlready' : 'cfgWarn')}</p>`
  }
  const players = draft || edit ? playerCount() : 0
  const mode = draft ? `<p class="note">${t(world.customGame ? 'worldModeCustom' : 'worldModeStandard')}</p>${world.customGame ? `<p class="notice warn">${t('cfgWarn')}</p>` : ''}` : ''
  const warning = players ? `<p class="notice warn">${t('settingsModePlayers', players)}</p>` : ''
  const title = imported ? tt('toastImported', name) : tt('useWorldTitle')
  const target = imported ? '' : `<p><b>${esc(name)}</b></p>`
  modal(title, `<p>${t('useWorldText')}</p>${target}${mode}${changes}${warning}`, [{ label: tt(imported ? 'close' : 'cancel'), kind: 'ghost' }, {
    label: tt('useWorldTitle'), kind: 'primary',
    run: async () => {
      try { await api('/api/admin/worlds', { method: 'POST', body: { action: 'use', name, allowDisconnect: players > 0, editToken: edit?.editToken } }) }
      catch (e) {
        if (e instanceof ApiError && e.code === 'world_players_changed') {
          await loadStatus()
          setTimeout(() => askWorld(name, imported), 0)
        }
        throw e
      }
      toast(tt('toastDone')); await reloadWorlds(); await loadStatus(); renderAll()
    },
  }])
}
const savedWorldSettings = name => api(`/api/admin/world-settings?world=${encodeURIComponent(name)}`)
function savedWorldForm(edit) {
  const form = new GameSettingsForm(edit.settings, edit.schema, 'saved-world')
  Object.assign(form.draft, edit.pendingSettings)
  return form
}
async function askEditSavedWorld(name) {
  if (lockedGuard()) return
  const user = S.user
  let edit
  try { edit = await savedWorldSettings(name) } catch (e) { toast(errorText(e)); return }
  if (S.user !== user || !isAdmin() || S.view !== 'admin') return
  const form = savedWorldForm(edit)
  const submit = async settings => {
    await api('/api/admin/worlds', {method:'POST', body:{action:'edit-world-settings', name, settings, revision:edit.revision, editToken:edit.editToken}})
    await reloadWorlds()
    toast(tt('toastDone')); renderAll()
  }
  const actions = [{ label: tt('cancel'), kind: 'ghost' }]
  if (edit.pendingSettings) actions.push({ label: tt('discard'), kind: 'ghost', run: () => submit({}) })
  actions.push({ label: tt('saveSettings'), kind: 'primary', run: async () => {
    if (form.hasErrors) throw new UserError(tt('err_invalid'))
    await submit(Object.fromEntries(form.differences().map(({field, after}) => [field.key, after])))
  } })
  modal(`${tt('prepareWorldSettings')} · ${name}`, `<p>${t('prepareWorldSettingsText')}</p>
    ${edit.stale ? `<p class="notice warn">${t('err_worldSaveChanged')}</p>` : ''}
    ${form.html()}<div id="saved-world-changes"></div>`, actions, {wide:true})
  const box = $('#modal .box')
  const refresh = () => {
    box.querySelector('#saved-world-changes').innerHTML = gameSettingChangesHtml(form)
    box.querySelector('.actions button:last-child').disabled = form.hasErrors || !form.differences().length
  }
  const root = box.querySelector('.cfg-form')
  form.bind(root, refresh); form.refresh(root); refresh()
}
async function askEditWorldDraft(name) {
  if (lockedGuard()) return
  const user = S.user, draft = S.admin.worlds.find(w => w.name === name && w.pending)
  if (!draft) return
  let defaults
  try { defaults = await api('/api/admin/world-defaults') } catch (e) { toast(errorText(e)); return }
  if (S.user !== user || !isAdmin() || S.view !== 'admin') return
  const form = new GameSettingsForm(draft.settings, defaults.schema, 'draft-world')
  modal(`${tt('editWorldDraft')} · ${name}`, `${form.html()}<p class="note" role="status" id="draft-game-mode"></p>`, [{ label: tt('cancel'), kind: 'ghost' }, {
    label: tt('confirm'), kind: 'primary',
    run: async () => {
      if (form.hasErrors) throw new UserError(tt('err_invalid'))
      await api('/api/admin/worlds', { method: 'POST', body: { action: 'edit-draft', name, settings: form.editableValues() } })
      toast(tt('toastDone')); await reloadWorlds()
    },
  }], { wide: true })
  const box = $('#modal .box')
  const update = () => {
    const customized = Object.keys(defaults.settings).some(k => form.draft[k] !== defaults.settings[k])
    box.querySelector('#draft-game-mode').textContent = tt(customized ? 'worldModeCustom' : 'worldModeStandard')
    box.querySelector('.actions button:last-child').disabled = form.hasErrors || !form.differences().length
  }
  form.bind(box.querySelector('.cfg-form'), update)
  update()
}
function askDiscardWorldDraft(name) {
  if (lockedGuard()) return
  modal(tt('deleteWorld'), `<p>${t('discardWorldDraft', name)}</p>`, [{ label: tt('cancel'), kind: 'ghost' }, {
    label: tt('deleteWorld'), kind: 'caution',
    run: async () => {
      await api('/api/admin/worlds', { method: 'POST', body: { action: 'discard-draft', name } })
      toast(tt('toastDone')); await reloadWorlds()
    },
  }])
}
function askDeleteWorld(name) {
  if (lockedGuard()) return
  modal(tt('deleteWorld'), `<p>${t('deleteWorldText',name)}</p><p class="note">${t('removedSavesNote')}</p>`, [{ label:tt('cancel'), kind:'ghost' }, {
    label:tt('deleteWorld'), kind:'caution',
    run:async () => {
      await api('/api/admin/worlds',{method:'POST',body:{action:'delete',name,confirm:name}})
      await reloadWorlds(); toast(tt('toastDone'))
    },
  }])
}
// Kept out of the rotation, or back into it, in one click: the rotation never removes a kept archive.
async function toggleKeepArchive(name, saveName, button) {
  if (lockedGuard()) return
  const world = S.admin.archiveWorld
  const archive = S.admin.archives.find(x => x.name === name && (x.saveName || 'AutoSave0.sav') === saveName)
  if (!archive) return toast(tt('err_archiveChanged'))
  if (button) button.disabled = true
  try {
    await api('/api/admin/archives/keep', { method: 'POST', body: { world, archive: name, saveName, keep: !archive.kept } })
    await loadArchives(); renderArchives()
    toast(tt(archive.kept ? 'keepArchiveOff' : 'keepArchiveOn'))
  } catch (e) { toast(errorText(e)); if (button) button.disabled = false }
}
function askDeleteArchive(name, saveName) {
  if (lockedGuard()) return
  const world = S.admin.archiveWorld
  const archive = S.admin.archives.find(x => x.name === name && (x.saveName || 'AutoSave0.sav') === saveName)
  if (!archive?.revision) return toast(tt('err_archiveChanged'))
  modal(tt('deleteArchive'), `<p>${t('deleteArchiveText',world,I18n.dateTime(archive.time),saveName)}</p><p class="note">${t('removedSavesNote')}</p>`, [{ label:tt('cancel'), kind:'ghost' }, {
    label:tt('deleteArchive'), kind:'caution',
    run:async () => {
      await api('/api/admin/archives',{method:'DELETE',body:{world,archive:name,saveName,revision:archive.revision}})
      await loadArchives(); renderArchives(); toast(tt('toastDone'))
    },
  }])
}
function askRestore(name, saveName) {
  if (lockedGuard()) return
  const world = S.admin.archiveWorld, archive = S.admin.archives.find(x => x.name === name && (x.saveName || 'AutoSave0.sav') === saveName)
  // What the players find again, and what they lose: from the save of today to the archive.
  const back = archive ? saveChanges(S.admin.worlds.find(w => w.name === world && !w.pending)?.overview, archive.overview) : []
  const when = archive ? `<div class="rs-to"><b>${esc(world)} · ${I18n.dateTime(archive.time)}</b>${back.length ? `<small>${t('restoreDiff')}</small><div class="chgs">${back.join('')}</div>` : archive.overview ? `<small>${t('restoreSame')}</small>` : ''}</div>` : ''
  modal(tt('restoreTitle'), `${when}<p>${t('restoreText')}</p><p class="note">${t('restoreKeepNote')}</p>`, [{ label: tt('cancel'), kind: 'ghost' }, {
    // The button says what it does, as for the other confirmations.
    label: tt('restore'), kind: 'primary',
    // The answer comes once the archive is copied and checked (about twenty seconds): say what happens meanwhile.
    run: async box => {
      if (!box.querySelector('.restore-wait')) box.insertAdjacentHTML('beforeend', `<p class="note restore-wait" role="status">${t('restoreWorking')}</p>`)
      const r = await api('/api/admin/restore', { method: 'POST', body: { archive: name, world, saveName } }); toast(tt('toastRestored', r && r.world ? r.world : '')); await reloadWorlds() },
  }], { note: footWarn('restoreSettingsNote') })
}
// Map discovery of the players: reveal it all, or share between several players. The save is changed game stopped.
function askDiscovery() {
  if (lockedGuard()) return
  const list = S.map ? S.map.others : []
  modal(tt('discoveryEdit').replace('…', ''), `<fieldset class="discovery"><legend>${t('discoveryWhat')}</legend>
      <label class="pick"><input type="radio" name="disc-mode" value="reveal" checked><span><b>${t('discoveryReveal')}</b><small>${t('discoveryRevealNote')}</small></span></label>
      <label class="pick"><input type="radio" name="disc-mode" value="share" ${list.length < 2 ? 'disabled' : ''}><span><b>${t('discoveryShare')}</b><small>${t('discoveryShareNote')}</small></span></label>
      ${SITE ? `<label class="pick"><input type="radio" name="disc-mode" value="hide"><span><b>${t('discoveryHide')}</b><small>${t('discoveryHideNote')}</small></span></label>
      <label class="pick"><input type="radio" name="disc-mode" value="paint"><span><b>${t('discoveryPaint')}</b><small>${t('discoveryPaintNote')}</small></span></label>` : ''}</fieldset>
    <fieldset class="discovery"><legend>${t('discoveryWho')}</legend>${list.map(o => `<label class="pick"><input type="checkbox" name="disc-player" value="${o.n}" ${o.self ? 'checked' : ''}><span>${esc(o.name)}</span></label>`).join('')}</fieldset>
    <p class="note">${t(edited('discoveryKeepNote', 'siteEditNote'))}</p>`, [{ label: tt('cancel'), kind: 'ghost' }, {
    label: tt('discoveryApply'), kind: 'primary',
    run: async box => {
      const mode = box.querySelector('[name=disc-mode]:checked').value, players = [...box.querySelectorAll('[name=disc-player]:checked')].map(e => Number(e.value))
      if (players.length < (mode === 'share' ? 2 : 1)) throw new UserError(tt(mode === 'share' ? 'discoveryPickTwo' : 'discoveryPickOne'))
      // Drawn by hand (public site): one player, on the map itself; nothing changes before the brush is applied there.
      if (mode === 'paint') { if (players.length !== 1) throw new UserError(tt('discoveryPickSingle')); setTimeout(() => SiteEdit.brush('site-brush-start', { dataset: { arg: String(players[0]) } }), 0); return }
      if (!box.querySelector('.restore-wait')) box.insertAdjacentHTML('beforeend', `<p class="note restore-wait" role="status">${t(edited('discoveryWorking', 'siteEditWorking'))}</p>`)
      await api('/api/admin/discovery', { method: 'POST', body: { mode, players } })
      S.others = {}; S.lastMapLoad = 0
      toast(tt(edited('discoveryDone', 'siteEditDone'))); refreshMapData()
    },
  }], { note: editFoot() })
}
// Data points and corporation levels: only what was changed is sent. The data points alone are changed in the running
// game (points-live.cjs); with a level, or the game offline, the save is changed with the game stopped.
async function askProgress() {
  if (lockedGuard()) return
  const world = S.status?.game?.world || '', data = await loadCorpData()
  if ((S.status?.game?.world || '') !== world || !isAdmin()) return
  const p = worldProgress(S.status || {}), MAX = 999999999
  const start = p.corporations.find(c => c.name === 'StartingCorporation'), opened = p.startingCorporationMaxedOut === true || !!start && hiddenCorporation(start, p)
  const list = p.corporations.map(c => ({ ...c, top: Math.max(0, ...(data?.corporations?.find(d => d.id === c.name)?.levels || []).map(l => l.level)) }))
    .filter(c => c.name !== 'StartingCorporation' && c.level >= 1 && c.top)
  const pointsNow = () => Boolean(!SITE && S.status?.pointsLive && gameOnline())
  const choices = c => Array.from({ length: Math.max(0, c.top - c.level) + 1 }, (_, i) => c.level + i)
    .map(n => `<option value="${n}">${n === c.level ? t('progressCurrent', n) : I18n.nb(n)}</option>`).join('')
  const corps = !opened ? `<p class="note">${t('progressNotOpen')}</p>` : `<fieldset class="progress-levels"><legend>${t('progressLevels')}</legend>${list.map(c =>
    `<label><span>${corporationName(c.name)}</span><select name="corp-level" data-corp="${esc(c.name)}" data-now="${c.level}" ${c.level >= c.top ? 'disabled' : ''}>${choices(c)}</select></label>`).join('')}</fieldset>
    <p class="note">${t('progressClaimNote')}</p>`
  modal(tt('progressEdit').replace('…', ''), `<div class="form-line"><label for="progress-points">${t('dataPoints')}</label><input id="progress-points" type="number" min="0" max="${MAX}" step="1" inputmode="numeric" value="${p.dataPoints ?? ''}"></div>
    ${SITE ? '' : `<p class="note">${t(pointsNow() ? 'progressPointsLive' : 'progressByRestart')}</p>`}
    ${corps}<p class="note">${t(edited('progressKeepNote', 'siteEditNote'))}</p>`, [{ label: tt('cancel'), kind: 'ghost' }, {
    label: tt('discoveryApply'), kind: 'primary',
    run: async box => {
      const typed = box.querySelector('#progress-points').value.trim(), points = Number(typed), body = {}
      if (typed !== String(p.dataPoints ?? '')) {
        if (!typed || !Number.isInteger(points) || points < 0 || points > MAX) throw new UserError(tt('progressBadPoints', I18n.nb(MAX)))
        body.dataPoints = points
      }
      const raised = [...box.querySelectorAll('[name=corp-level]')].filter(e => e.value !== e.dataset.now).map(e => ({ name: e.dataset.corp, level: Number(e.value) }))
      if (raised.length) body.corporations = raised
      if (!Object.keys(body).length) throw new UserError(tt('progressNothing'))
      // live: the server never restarts the game for what was announced without a restart.
      if (!raised.length && pointsNow()) {
        const d = await api('/api/admin/progress', { method: 'POST', body: { ...body, live: true } }), n = v => I18n.nb(v)
        if (d.after !== null && d.after === d.before) throw new UserError(tt('progressPointsSame'))
        toast(d.before === null || d.after === null ? tt('progressPointsUnread') : tt('progressPointsDone', n(d.before), n(d.after)))
        refreshFullStatus(true)
        return
      }
      if (!box.querySelector('.restore-wait')) box.insertAdjacentHTML('beforeend', `<p class="note restore-wait" role="status">${t(edited('progressWorking', 'siteEditWorking'))}</p>`)
      await api('/api/admin/progress', { method: 'POST', body })
      toast(tt(edited('progressDone', 'siteEditDone')))
    },
  }], { note: editFoot() })
}
// ---- Items of a connected player, in the running game (inventory-live.cjs). Administrators only, checked by the
// server too: a right click on a cell of the inventory, a tap or Enter, opens the menu. The game places the items itself, so an amount
// belongs to an item, not to a cell. Weapons, their mods and the L.E.M. modules are not changed live: they go through the save.
const LIVE_FOLDER = /^(?:Items|Weapons\/AmmoTypes)\/$/, LIVE_MOST = 10000
// The inventory on screen that the menu acts on: {number, inv, ref, refresh}.
let invLive = null
const ownInventoryLive = () => Boolean(isAdmin() && !SITE && S.status?.inventoryLive && gameOnline() && S.characterLive && S.me?.number)
const itemName = id => loc(itemIndex?.get(id)?.name) || id
function inventoryGrid(inv, menu) {
  const cols = inv.columns || 8, at = new Map((inv.items || []).map(i => [i.r * cols + i.c, i]))
  return `<div class="inv-grid ${menu ? 'can' : ''}" style="grid-template-columns:repeat(${cols},minmax(0,1fr))">${Array.from({ length: cols * (inv.rows || 4) }, (_, k) => {
    const i = at.get(k), it = i && (itemIndex.get(i.id) || itemIndex.get(String(i.id).replace(/^GE_/, 'I_'))), name = i ? loc(it && it.name) || i.id : tt('inventoryEmpty')
    const act = menu ? `role="button" tabindex="0" aria-haspopup="menu" aria-label="${esc(i ? `${name} × ${I18n.nb(i.n)}` : name)}" data-act="invmenu" data-arg="${k}"` : ''
    if (!i) return `<span class="inv-cell empty" ${act}></span>`
    return `<span class="inv-cell" ${act} ${tipAttrs(name, itemWhat(it), tt('tipAmount', I18n.nb(i.n)), it && it.icon)}>${it && it.icon ? `<img src="${esc(it.icon)}" width="36" height="36" alt="">` : `<i>${esc(name.slice(0, 2))}</i>`}<b>${I18n.nb(i.n)}</b></span>`
  }).join('')}</div>`
}
async function refreshOwnInventory() {
  const d = await api('/api/admin/inventory?player=' + S.me.number)
  if (d.live && S.characterLive) S.characterLive = { ...S.characterLive, inventory: d.inventory }
  await refreshMeWindow()
}
// ---- Menu of what is changed in the running game (a cell of the inventory, a gauge): one at a time, then a small form in its place.
const menuSelector = el => `[data-act="${CSS.escape(el.dataset.act)}"][data-arg="${CSS.escape(el.dataset.arg)}"]`
const invMenuOpen = () => Boolean($('#inv-menu'))
function closeInvMenu(focus = true) {
  const m = $('#inv-menu')
  if (!m) return
  m.remove()
  // What changed under the open menu is drawn now.
  refreshMeWindow().catch(() => {})
  if (focus) $(m._back)?.focus({ preventScroll: true })
}
function liveMenu(opener, e) {
  const m = document.createElement('div'), box = opener.closest('[id]')
  m.id = 'inv-menu'; m.className = 'fl-menu inv-menu'; m._back = (box ? `#${CSS.escape(box.id)} ` : '') + menuSelector(opener)
  document.body.append(m)
  // A key or a tap without a place: the middle of what was chosen.
  const r = opener.getBoundingClientRect(), z = uiZoom()
  const x = (e.clientX || r.left + r.width / 2) / z, y = (e.clientY || r.top + r.height / 2) / z
  const paint = (html, role) => {
    m.setAttribute('role', role); m.innerHTML = html
    if (role === 'dialog') m.setAttribute('aria-label', m.querySelector('b')?.textContent || ''); else m.removeAttribute('aria-label')
    m.style.left = Math.max(8, Math.min(x, innerWidth / z - m.offsetWidth - 8)) + 'px'
    m.style.top = Math.max(8, Math.min(y, innerHeight / z - m.offsetHeight - 8)) + 'px'
    m.querySelector('select, input, button')?.focus({ preventScroll: true })
  }
  const say = text => { if (m.isConnected) paint(`<b>${esc(text)}</b><div class="inv-acts"><button type="button" data-do="close">${t('close')}</button></div>`, 'dialog'); else toast(text) }
  // One change asked to the game: the form stays while it works. Gives the answer, or null once the error is told.
  async function send(path, body) {
    const form = m.querySelector('form'), err = m.querySelector('.inv-err')
    form.querySelectorAll('button, input, select').forEach(b => { b.disabled = true })
    err.className = 'inv-err note'; err.textContent = tt('inventoryLiveWorking')
    try { return await api(path, { method: 'POST', body }) } catch (e2) {
      if (!m.isConnected) { toast(errorText(e2)); return null }
      form.querySelectorAll('button, input, select').forEach(b => { b.disabled = false })
      err.className = 'inv-err'; err.textContent = errorText(e2)
      return null
    }
  }
  return { m, paint, say, send }
}
const menuItem = (what, label) => `<button type="button" role="menuitem" data-do="${what}">${label}</button>`
function openInvMenu(k, e) {
  closeInvMenu(false); tipHide()
  const ctx = invLive
  if (!ctx || !isAdmin()) return
  const { inv, ref } = ctx, cols = inv.columns || 8, stacks = ref?.stacks || {}, offered = ref?.offered || {}
  const cell = (inv.items || []).find(i => i.r * cols + i.c === k), id = cell?.id
  const total = cell ? inv.items.reduce((n, i) => n + (i.id === id ? i.n : 0), 0) : 0
  const plain = x => Boolean(stacks[x] && LIVE_FOLDER.test(itemIndex.get(x)?.folder || ''))
  const { m, paint, say, send } = liveMenu(e.target.closest('[data-act="invmenu"]'), e)
  // What the game really did is told.
  async function change(body) {
    const d = await send('/api/admin/inventory/live', { player: ctx.number, ...body })
    if (!d) return
    if (inventoryLiveWhole(d)) { closeInvMenu(); toast(inventoryLiveLines(d)[0]) }
    else say(inventoryLiveLines(d).join(' '))
    ctx.refresh().catch(() => {})
  }
  const ask = kind => {
    const list = kind === 'new' ? Object.keys(offered).filter(plain).map(x2 => [x2, itemName(x2)]).sort((a, b) => a[1].localeCompare(b[1], I18n.lang)) : null
    const first = list ? list[0]?.[0] : id, most = kind === 'remove' ? Math.min(total, LIVE_MOST) : LIVE_MOST
    paint(`<form novalidate><b>${t({ new: 'inventoryAddItem', add: 'inventoryAdd', remove: 'inventoryRemove', all: 'inventoryRemoveAll' }[kind], I18n.nb(total))}</b>
      ${list ? `<label>${t('inventoryItem')}<select name="pick">${list.map(([x2, n]) => `<option value="${esc(x2)}">${esc(n)}</option>`).join('')}</select></label>` : `<span class="note">${esc(itemName(id))} × ${I18n.nb(total)}</span>`}
      ${kind === 'all' ? '' : `<label>${t('inventoryAmount', I18n.nb(most))}<input name="n" type="number" inputmode="numeric" min="1" max="${most}" step="1" value="${kind === 'remove' ? Math.min(cell.n, most) : stacks[first] || 1}"></label>`}
      <p class="inv-err" role="status"></p><div class="inv-acts"><button type="button" class="ghost" data-do="close">${t('cancel')}</button><button class="primary">${t(kind === 'remove' || kind === 'all' ? 'inventoryRemoveDo' : 'inventoryAddDo')}</button></div></form>`, 'dialog')
    const form = m.querySelector('form')
    form.pick?.addEventListener('change', () => { form.n.value = stacks[form.pick.value] || 1 })
    form.addEventListener('submit', ev => {
      ev.preventDefault()
      const item = list ? form.pick.value : id
      if (kind === 'all') { change({ item, action: 'remove-all' }); return }
      const n = Number(form.n.value)
      if (!Number.isInteger(n) || n < 1 || n > most) { m.querySelector('.inv-err').textContent = tt('inventoryBadAmount', itemName(item), I18n.nb(most)); return }
      change({ item, action: kind === 'remove' ? 'remove' : 'add', amount: n })
    })
  }
  m.addEventListener('click', ev => {
    const b = ev.target.closest('[data-do]')
    if (!b) return
    const what = b.dataset.do
    if (what === 'close') closeInvMenu()
    else if (what === 'restart') { closeInvMenu(false); askInventory(ctx.number, true).catch(e2 => toast(errorText(e2))) }
    else ask(what)
  })
  const item = menuItem
  if (!cell) paint(item('new', t('inventoryAddItem')), 'menu')
  else if (plain(id)) paint(`<b role="presentation">${esc(itemName(id))}</b>${item('add', t('inventoryAdd'))}${item('remove', t('inventoryRemove'))}${item('all', t('inventoryRemoveAll', I18n.nb(total)))}`, 'menu')
  else paint(`<b role="presentation">${esc(itemName(id))}</b><span class="note" role="presentation">${t('inventoryRestartOnly')}</span>${item('restart', t('inventoryRestart'))}`, 'menu')
}
// What the game really did, one sentence per item. d: the answer of the server, {items: [{item, action, asked, got}], interrupted}.
const inventoryLiveWhole = d => !d.interrupted && d.items.every(i => i.got >= i.asked)
function inventoryLiveLines(d) {
  const line = i => { const add = i.action === 'add', n = I18n.nb(i.got); return i.got >= i.asked ? tt(add ? 'inventoryLiveAdded' : 'inventoryLiveRemoved', itemName(i.item), n) : tt(d.interrupted ? 'inventoryLiveOnly' : add ? 'inventoryLivePart' : 'inventoryLiveGone', itemName(i.item), n, I18n.nb(i.asked)) }
  return [...d.items.map(line), ...(d.interrupted ? [tt('inventoryLiveUnsure')] : [])]
}
// ---- Gauges of a connected player, in the running game (vitals-live.cjs). Administrators only, checked by the server
// too: a right click on a gauge, a tap or Enter, opens the menu, wherever the gauge is shown. Each gauge has only what the game can do.
const GAUGE_ACTS = { health: ['heal', 'remove'], shield: ['add', 'remove'], calories: ['add', 'remove'], hydration: ['add'], toxicity: ['add', 'remove'] }
const GAUGE_STEP = 10, GAUGE_MOST = 200
// Points the administrator may add to the maximum of a gauge, below 0 to lower it (effects-live.cjs).
const MAX_ACTS = ['health', 'shield'], MAX_FROM = -100, MAX_TO = 500
const effectsOn = () => Boolean(isAdmin() && !SITE && S.status?.effectsLive && gameOnline())
const ownEffects = () => (effectsOn() && S.characterLive?.vitals && S.me?.number) || 0
const otherEffects = p => (effectsOn() && p.live && p.number) || 0
// Settings of a maximum in place on a player: {health | shield: points}.
const maxSetOf = number => (number && number === ownEffects() ? S.characterLive.maxSet : [...(S.people || []), S.followed].find(p => p?.number === number)?.maxSet) || {}
const signed = n => (n < 0 ? '−' : '+') + I18n.nb(Math.abs(n))
const maxNotes = number => Object.entries(maxSetOf(number)).map(([k, n]) => `<p class="note">${t('vitalsMaxShown', vitalName(k), signed(n))}</p>`).join('')
const gaugesLive = () => Boolean(isAdmin() && !SITE && S.status?.vitalsLive && gameOnline())
// Number in the save of the player whose gauges can be changed, 0 when they cannot: oneself, or somebody else as the server gives them.
const ownGauges = () => (gaugesLive() && S.characterLive?.vitals && S.me?.number) || 0
const otherGauges = p => (gaugesLive() && p.live && p.number) || 0
const gaugeAct = (number, k, now) => (number && GAUGE_ACTS[k] ? `role="button" tabindex="0" aria-haspopup="menu" data-act="vitmenu" data-arg="${number}:${k}" data-now="${now ?? ''}"` : '')
// Toxicity at rest has no gauge: a discreet entry to change it all the same.
const toxicityEntry = (v, number) => (number && !(v?.toxicity?.[0] > 0) ? `<span class="vit-more" ${gaugeAct(number, 'toxicity', v?.toxicity?.[0])}>${vitalName('toxicity')}…</span>` : '')
function openGaugeMenu(opener, e) {
  closeInvMenu(false); tipHide()
  if (!gaugesLive()) return
  const [number, k] = opener.dataset.arg.split(':'), now = opener.dataset.now === '' ? null : Number(opener.dataset.now), name = vitalName(k)
  // Health stops above 0, the others at 0.
  const least = now === null ? GAUGE_MOST : Math.max(0, Math.ceil(now / GAUGE_STEP) - (k === 'health' ? 1 : 0)) * GAUGE_STEP
  const set = MAX_ACTS.includes(k) && effectsOn() ? maxSetOf(Number(number))[k] || 0 : 0
  const { m, paint, say, send } = liveMenu(opener, e)
  async function change(body) {
    const d = await send('/api/admin/vitals/live', { player: Number(number), gauge: k, ...body })
    if (!d) return
    const n = v => I18n.nb(Math.round(v)), read = d.before !== null && d.after !== null
    const line = d.interrupted ? tt('vitalsLiveUnsure') : !d.applied || (read && n(d.before) === n(d.after)) ? tt('vitalsLiveSame', name) : read ? tt('vitalsLiveDone', name, n(d.before), n(d.after)) : tt('vitalsLiveUnread', name)
    if (!d.interrupted && d.applied && read && n(d.before) !== n(d.after)) { closeInvMenu(); toast(line) } else say(line)
    // Shown at once; the next reading follows.
    if (d.after !== null && Number(number) === ownGauges()) setCharacterLive({ ...S.characterLive, vitals: { ...S.characterLive.vitals, [k]: [d.after, ...(S.characterLive.vitals[k] || []).slice(1).map(max => (max === null ? null : Math.max(max, d.after)))] } })
    readPeople().catch(() => {})
    if (S.cardItem) followPlayer(S.cardItem).catch(() => {})
  }
  // The maximum: what is added to it, 0 to come back.
  async function changeMax(amount) {
    const d = await send('/api/admin/vitals/max', { player: Number(number), gauge: k, amount })
    if (!d) return
    const n = v => I18n.nb(Math.round(v)), read = d.before !== null && d.after !== null && n(d.before) !== n(d.after)
    const line = d.interrupted ? tt('vitalsLiveUnsure') : read ? tt('vitalsMaxDone', name, n(d.before), n(d.after)) : amount ? tt('vitalsMaxDoneBy', name, signed(amount)) : tt('vitalsMaxOffDone', name)
    if (d.interrupted) say(line); else { closeInvMenu(); toast(line) }
    if (Number(number) === ownEffects() && !d.interrupted) { const { [k]: _, ...rest } = maxSetOf(Number(number)); setCharacterLive({ ...S.characterLive, maxSet: amount ? { ...rest, [k]: amount } : rest }) }
    readPeople().catch(() => {})
    if (S.cardItem) followPlayer(S.cardItem).catch(() => {})
  }
  const askMax = () => {
    paint(`<form novalidate><b>${esc(name)} · ${t('vitalsMax')}</b>
      <label>${t('vitalsMaxAmount', signed(MAX_FROM), signed(MAX_TO))}<input name="n" type="number" min="${MAX_FROM}" max="${MAX_TO}" step="1" value="${set || 10}"></label>
      <span class="note">${t('vitalsMaxNote')}</span>
      <p class="inv-err" role="status"></p><div class="inv-acts"><button type="button" class="ghost" data-do="close">${t('cancel')}</button><button class="primary">${t('vitalsMaxDo')}</button></div></form>`, 'dialog')
    const form = m.querySelector('form')
    form.addEventListener('submit', ev => {
      ev.preventDefault()
      const amount = form.n.value.trim() === '' ? NaN : Number(form.n.value)
      if (!Number.isInteger(amount) || !amount || amount < MAX_FROM || amount > MAX_TO) { const err = m.querySelector('.inv-err'); err.className = 'inv-err'; err.textContent = tt('vitalsMaxBad', signed(MAX_FROM), signed(MAX_TO)); return }
      changeMax(amount)
    })
  }
  const working = title => paint(`<form novalidate><b>${esc(title)}</b><p class="inv-err" role="status"></p><div class="inv-acts"><button type="button" class="ghost" data-do="close">${t('cancel')}</button></div></form>`, 'dialog')
  const ask = kind => {
    if (kind === 'max') { askMax(); return }
    if (kind === 'maxoff') { working(name); changeMax(0); return }
    const remove = kind === 'remove', most = remove ? Math.min(GAUGE_MOST, least) : GAUGE_MOST
    paint(`<form novalidate><b>${esc(name)} · ${t({ heal: 'vitalsHeal', add: 'inventoryAdd', remove: 'inventoryRemove' }[kind])}</b>
      ${kind === 'heal' ? '' : `<label>${t('vitalsAmount', I18n.nb(most))}<input name="n" type="number" inputmode="numeric" min="${GAUGE_STEP}" max="${most}" step="${GAUGE_STEP}" value="${Math.min(50, most)}"></label>`}
      ${remove && k === 'health' ? `<span class="note">${t('vitalsKeepsAlive')}</span>` : ''}
      <p class="inv-err" role="status"></p><div class="inv-acts"><button type="button" class="ghost" data-do="close">${t('cancel')}</button>${kind === 'heal' ? '' : `<button class="primary">${t(remove ? 'inventoryRemoveDo' : 'inventoryAddDo')}</button>`}</div></form>`, 'dialog')
    if (kind === 'heal') { change({ action: 'heal' }); return }
    const form = m.querySelector('form')
    form.addEventListener('submit', ev => {
      ev.preventDefault()
      const amount = Number(form.n.value)
      if (!Number.isInteger(amount) || amount < GAUGE_STEP || amount > most || amount % GAUGE_STEP) { const err = m.querySelector('.inv-err'); err.className = 'inv-err'; err.textContent = tt('vitalsBadAmount', I18n.nb(most)); return }
      change({ action: kind, amount })
    })
  }
  m.addEventListener('click', ev => {
    const what = ev.target.closest('[data-do]')?.dataset.do
    if (what === 'close') closeInvMenu(); else if (what) ask(what)
  })
  const labels = { heal: 'vitalsHeal', add: 'inventoryAdd', remove: 'inventoryRemove' }
  paint(`<b role="presentation">${esc(name)}</b>${GAUGE_ACTS[k].filter(a => a !== 'remove' || least > 0).map(a => menuItem(a, t(labels[a]))).join('')}${MAX_ACTS.includes(k) && effectsOn() ? menuItem('max', t('vitalsMax')) + (set ? menuItem('maxoff', t('vitalsMaxOff', signed(set))) : '') : ''}${k === 'hydration' ? `<span class="note" role="presentation">${t('vitalsOnlyUp')}</span>` : ''}`, 'menu')
}
// ---- Effects of a connected player, in the running game (effects-live.cjs). Administrators only, checked by the server
// too: a right click on an effect, a tap or Enter, removes it; the entry after them adds one.
async function changeEffect({ m, say, send }, number, effect, action) {
  const d = await send('/api/admin/effects/live', { player: number, effect, action })
  if (!d) return
  const name = fxOf(effect).name
  if (d.interrupted) say(tt('fxUnsure')); else { closeInvMenu(); toast(tt(action === 'add' ? 'fxAdded' : d.done ? 'fxRemoved' : 'fxGone', name)) }
  // Shown at once; the next reading follows.
  if (!d.interrupted && number === ownEffects()) {
    const rest = (S.characterLive.effects || []).filter(e => e.id !== effect)
    setCharacterLive({ ...S.characterLive, effects: action === 'add' ? [...rest, { id: effect, left: fxIndex.get(effect).seconds }] : rest })
  }
  readPeople().catch(() => {})
  if (S.cardItem) followPlayer(S.cardItem).catch(() => {})
}
function openFxMenu(opener, e) {
  closeInvMenu(false); tipHide()
  if (!effectsOn()) return
  const at = opener.dataset.arg.indexOf(':'), number = Number(opener.dataset.arg.slice(0, at)), id = opener.dataset.arg.slice(at + 1), fx = fxOf(id)
  const menu = liveMenu(opener, e), { m, paint } = menu
  m.addEventListener('click', ev => {
    const what = ev.target.closest('[data-do]')?.dataset.do
    if (what === 'close') closeInvMenu()
    else if (what) { paint(`<form novalidate><b>${esc(fx.name)}</b><p class="inv-err" role="status"></p><div class="inv-acts"><button type="button" class="ghost" data-do="close">${t('close')}</button></div></form>`, 'dialog'); changeEffect(menu, number, id, 'remove') }
  })
  paint(`<b role="presentation">${esc(fx.name)}</b>${fx.text ? `<span class="note" role="presentation">${esc(fx.text)}</span>` : ''}${menuItem('remove', t('inventoryRemoveDo'))}`, 'menu')
}
const FX_GROUPS = ['needs', 'body', 'resist', 'protect']
async function openFxAdd(opener, e) {
  closeInvMenu(false); tipHide()
  const number = Number(opener.dataset.arg), at = { clientX: e.clientX, clientY: e.clientY }
  await ensureEffects()
  if (!effectsOn() || !fxIndex.size) { toast(tt('err_unknown')); return }
  // The page may have been drawn again meanwhile.
  opener = opener.isConnected ? opener : $(menuSelector(opener))
  if (!opener) return
  const menu = liveMenu(opener, at), { m, paint } = menu
  const list = [...fxIndex.values()].map(x => ({ ...x, label: fxOf(x.id).name })).sort((a, b) => a.label.localeCompare(b.label, I18n.lang))
  paint(`<form novalidate><b>${t('fxAdd').replace('…', '')}</b>
    <label>${t('fxPick')}<select name="pick">${FX_GROUPS.map(g => `<optgroup label="${esc(tt('fxGroup_' + g))}">${list.filter(x => x.group === g).map(x => `<option value="${esc(x.id)}">${esc(x.label)}</option>`).join('')}</optgroup>`).join('')}</select></label>
    <div class="fx-what"></div>
    <p class="inv-err" role="status"></p><div class="inv-acts"><button type="button" class="ghost" data-do="close">${t('cancel')}</button><button class="primary">${t('inventoryAddDo')}</button></div></form>`, 'dialog')
  const form = m.querySelector('form')
  const what = () => { const x = fxIndex.get(form.pick.value), fx = fxOf(x.id); m.querySelector('.fx-what').innerHTML = `${fxIcon(fx, 32)}<span class="note">${fx.text ? esc(fx.text) + '<br>' : ''}${x.seconds === null ? t('fxEndless') : t('fxLasts', I18n.duration(x.seconds))}</span>` }
  what()
  form.pick.addEventListener('change', what)
  form.addEventListener('submit', ev => { ev.preventDefault(); changeEffect(menu, number, form.pick.value, 'add') })
  m.addEventListener('click', ev => { if (ev.target.closest('[data-do="close"]')) closeInvMenu() })
}
document.addEventListener('contextmenu', e => {
  const c = e.target.closest && e.target.closest('[data-act="invmenu"], [data-act="vitmenu"], [data-act="fxmenu"]')
  if (!c) return
  e.preventDefault()
  if (c.dataset.act === 'vitmenu') openGaugeMenu(c, e); else if (c.dataset.act === 'fxmenu') openFxMenu(c, e); else openInvMenu(Number(c.dataset.arg), e)
})
// Elsewhere, Escape and Tab: the menu answers before the window it stands on, which stays open.
document.addEventListener('click', e => { if (invMenuOpen() && !$('#inv-menu').contains(e.target)) { e.preventDefault(); e.stopPropagation(); closeInvMenu() } }, true)
document.addEventListener('keydown', e => {
  const m = $('#inv-menu')
  if (!m) return
  if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeInvMenu(); return }
  const list = [...m.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled)')], at = list.indexOf(document.activeElement)
  const step = e.key === 'Tab' ? (e.shiftKey ? -1 : 1) : m.getAttribute('role') === 'menu' ? { ArrowDown: 1, ArrowUp: -1 }[e.key] : 0
  if (!step) return
  e.preventDefault(); e.stopImmediatePropagation()
  if (list.length) list[at < 0 ? 0 : (at + step + list.length) % list.length].focus()
}, true)
addEventListener('resize', () => { if ($('#inv-menu')?.getAttribute('role') === 'menu') closeInvMenu() })
// Window of the inventory of any connected player, read again every 3 s while it is open.
function liveInventoryWindow(d, who, ref) {
  invLive = null
  modal(tt('inventoryTitle'), `<div class="inv-live">${who}<div class="inv-box"></div><p class="note">${t('inventoryLiveHint')}</p><button type="button" class="ghost inv-edit" data-act="inventory-restart" data-arg="${d.player}">${t('inventoryRestart')}</button></div>`, [{ label: tt('close'), kind: 'ghost' }], { wide: true })
  const root = $('#modal .inv-live'), user = S.user
  let shown = ''
  const draw = inv => {
    const key = JSON.stringify(inv)
    invLive = { number: d.player, inv, ref, refresh }
    if (key === shown) return
    shown = key
    const k = document.activeElement?.closest?.('.inv-live [data-act="invmenu"]')?.dataset.arg
    root.querySelector('.inv-box').innerHTML = inventoryGrid(inv, true)
    if (k) root.querySelector(`[data-act="invmenu"][data-arg="${k}"]`)?.focus({ preventScroll: true })
  }
  async function refresh() {
    const next = await api('/api/admin/inventory?player=' + d.player)
    if (!root.isConnected || $('#modal').hidden || S.user !== user || invMenuOpen()) return
    // The player has left: the editor of the save takes its place.
    if (next.live) draw(next.inventory); else await askInventory(d.player)
  }
  draw(d.inventory)
  const timer = setInterval(() => { if (!document.hidden && !invMenuOpen()) refresh().catch(() => {}) }, 3000)
  modalCleanup = () => { clearInterval(timer); closeInvMenu(false) }
  return root
}
// Inventory of a player: connected, in the running game (above); otherwise, or when more than amounts must change
// (editor), in the save. The changes are kept in the window until they are sent together; the game then stops, the
// save is changed and the game starts again. Each changed cell says what was seen there: the server refuses if it holds something else.
async function askInventory(number, editor = false) {
  if (lockedGuard()) return
  const user = S.user
  const [d, , ref] = await Promise.all([api('/api/admin/inventory' + (number ? `?player=${number}${editor ? '&saved=1' : ''}` : '')), ensureItems(), loadRef('item-stacks')])
  if (S.user !== user || !isAdmin()) return
  const who = d.players.length > 1 ? `<div class="form-line"><label for="inv-player">${t('inventoryPlayer')}</label><select id="inv-player">${d.players.map(p => `<option value="${p.number}" ${p.number === d.player ? 'selected' : ''}>${esc(playerLabel(p.name, p.number))}</option>`).join('')}</select></div>` : ''
  if (d.live && !editor) {
    liveInventoryWindow(d, who, ref).addEventListener('change', e => { if (e.target.id === 'inv-player') askInventory(Number(e.target.value)).catch(err => toast(errorText(err))) })
    return
  }
  const root = cellEditor({ title: tt('inventoryEdit').replace('…', ''), who, inv: d.inventory, ref, texts: ['inventoryNote', 'inventoryWorking', 'inventoryDone'], send: cells => api('/api/admin/inventory', { method: 'POST', body: { player: d.player, cells } }) })
  root.addEventListener('change', e => { if (e.target.id === 'inv-player') askInventory(Number(e.target.value)) })
}
// Content of a personal storage: same window, opened from its card on the map.
async function askStorage(id, title) {
  if (lockedGuard()) return
  const user = S.user
  const [d, , ref] = await Promise.all([api('/api/admin/storage/' + encodeURIComponent(id)), ensureItems(), loadRef('item-stacks')])
  if (S.user !== user || !isAdmin()) return
  cellEditor({ title, inv: d.inventory, ref, texts: ['storageNote', 'storageWorking', 'storageDone'], send: async cells => { await api('/api/admin/storage', { method: 'POST', body: { storage: d.storage, cells } }); $('#card').hidden = true; S.lastMapLoad = 0 } })
}
// Window of the cells of an inventory. inv: {columns, rows, items}; texts: note, working and done; send(cells): the request.
function cellEditor({ title, who = '', inv, ref, texts, send }) {
  const stacks = ref?.stacks || {}, cols = inv?.columns || 8, rows = inv?.rows || 0
  const seen = new Map((inv?.items || []).map(i => [i.r * cols + i.c, i])), wanted = new Map()
  const nameOf = id => loc(itemIndex.get(id)?.name) || id, now = k => wanted.has(k) ? wanted.get(k) : seen.get(k) || null
  const offered = Object.keys(ref?.offered || {}).map(id => [id, nameOf(id)]).sort((a, b) => a[1].localeCompare(b[1], I18n.lang))
  const grid = on => Array.from({ length: cols * rows }, (_, k) => {
    const i = now(k), it = i && itemIndex.get(i.id), name = i ? nameOf(i.id) : tt('inventoryEmpty')
    return `<button type="button" class="inv-cell ${i ? '' : 'empty'} ${wanted.has(k) ? 'changed' : ''}" data-k="${k}" aria-pressed="${k === on}" aria-label="${esc(i ? `${name} × ${I18n.nb(i.n)}` : name)}">${!i ? '' : `${it?.icon ? `<img src="${esc(it.icon)}" width="36" height="36" alt="">` : `<i>${esc(name.slice(0, 2))}</i>`}<b>${I18n.nb(i.n)}</b>`}</button>`
  }).join('')
  const choice = (id, i) => `<option value="${esc(id)}" ${i?.id === id ? 'selected' : ''}>${esc(nameOf(id))}</option>`
  const cellForm = k => {
    if (k == null) return `<p class="note">${t('inventoryPick')}</p>`
    const i = now(k), first = seen.get(k)
    const kept = first && !ref?.offered?.[first.id] ? choice(first.id, i) : ''
    return `<label>${t('inventoryItem')}<select name="inv-item"><option value="">${t('inventoryEmpty')}</option>${kept}${offered.map(([id]) => choice(id, i)).join('')}</select></label>
      ${i ? `<label>${stacks[i.id] ? t('inventoryAmount', I18n.nb(stacks[i.id])) : t('inventoryKept')}<input name="inv-amount" type="number" inputmode="numeric" min="1" max="${stacks[i.id] || i.n}" step="1" value="${i.n}" ${stacks[i.id] > 1 ? '' : 'disabled'}></label>` : ''}`
  }
  const body = inv && ref ? `<div class="inv-grid" style="grid-template-columns:repeat(${cols},minmax(0,1fr))">${grid()}</div><div class="inv-form">${cellForm(null)}</div><p class="note">${t(edited(texts[0], 'siteEditNote'))}</p>` : `<p class="note">${t('unavailable')}</p>`
  modal(title, `<div class="inv-editor">${who}${body}</div>`, [{ label: tt('cancel'), kind: 'ghost' }, ...(inv && ref ? [{
    label: tt('discoveryApply'), kind: 'primary',
    run: async box => {
      const cells = [...wanted].map(([k, i]) => ({ c: k % cols, r: Math.floor(k / cols), from: seen.get(k)?.id || null, had: seen.get(k)?.n ?? null, item: i?.id || null, ...(i ? { amount: i.n } : {}) }))
      if (!cells.length) throw new UserError(tt('progressNothing'))
      const bad = cells.find(x => x.item && !(Number.isInteger(x.amount) && x.amount >= 1 && x.amount <= stacks[x.item]))
      if (bad) throw new UserError(tt('inventoryBadAmount', nameOf(bad.item), I18n.nb(stacks[bad.item] || 1)))
      if (!box.querySelector('.restore-wait')) box.insertAdjacentHTML('beforeend', `<p class="note restore-wait" role="status">${t(edited(texts[1], 'siteEditWorking'))}</p>`)
      const d = await send(cells)
      // The player is connected: amounts alone were changed in the running game, the rest went through the save.
      if (d?.live) {
        if (inventoryLiveWhole(d)) toast(tt('inventoryLiveDone'))
        else setTimeout(() => modal(title, inventoryLiveLines(d).map(x => `<p>${esc(x)}</p>`).join(''), [{ label: tt('close'), kind: 'ghost' }]))
      } else toast(tt(d?.live === false ? 'inventorySaveDone' : edited(texts[2], 'siteEditDone')))
    },
  }] : [])], { wide: true, note: editFoot() })
  const root = $('#modal .inv-editor'), form = root.querySelector('.inv-form')
  let on = null
  // Back to what the save holds, the cell is no longer a change.
  const put = i => {
    const first = seen.get(on) || null
    if (first?.id === i?.id && first?.n === i?.n) wanted.delete(on); else wanted.set(on, i)
    root.querySelector('.inv-grid').innerHTML = grid(on)
  }
  root.addEventListener('click', e => {
    const cell = e.target.closest('[data-k]')
    if (!cell) return
    on = Number(cell.dataset.k)
    root.querySelector('.inv-grid').innerHTML = grid(on); form.innerHTML = cellForm(on)
    root.querySelector(`[data-k="${on}"]`).focus({ preventScroll: true })
  })
  root.addEventListener('change', e => {
    if (e.target.name !== 'inv-item') return
    const id = e.target.value, first = seen.get(on)
    put(!id ? null : id === first?.id ? { ...first } : { id, n: stacks[id] || 1 })
    form.innerHTML = cellForm(on); form.querySelector('select').focus()
  })
  root.addEventListener('input', e => { if (e.target.name === 'inv-amount') put({ id: now(on).id, n: Number(e.target.value) }) })
  return root
}
async function askAddAdmin() {
  const user = S.user
  const result = await api('/api/admin/admin-candidates').catch(() => null)
  if (S.user !== user || !isAdmin() || S.view !== 'admin') return
  const players = result?.players || []
  const choices = players.length ? `<h4>${t('tileKnownPlayers')}</h4><div class="rows">${players.map(p => {
    const name = p.name || playerLabel(null, p.number)
    return `<div class="person"><b>${esc(name)}</b><button type="button" class="ghost" data-act="addsavedadmin" data-arg="${esc(p.steamId)}" aria-label="${esc(tt('addAdmin') + ' · ' + name)}">${t('addAdmin')}</button></div>`
  }).join('')}</div>` : ''
  modal(tt('addAdmin'), `<p>${t('addAdminText')}</p>${choices}<div class="form-line"><label for="admin-id">${t('addAdminLabel')}</label><input id="admin-id" type="text" autocomplete="off" spellcheck="false" placeholder="${esc(tt('addAdminPlaceholder'))}"></div>`, [{ label: tt('cancel'), kind: 'ghost' }, {
    label: tt('confirm'), kind: 'primary',
    run: async box => {
      const id = box.querySelector('#admin-id').value.trim()
      if (!id) throw new ApiError('invalid_profile', 400)
      const state = S.admin
      const { admins } = await api('/api/admin/admins', { method: 'POST', body: { input: id } })
      if (state !== S.admin) return
      state.admins = admins || []
      toast(tt('toastDone')); renderAdmins()
    },
  }])
}
function askRemoveAdmin(steamId) {
  const who = S.admin.admins.find(x => x.steamId === steamId)
  modal(tt('remove'), `<p>${t('removeAdminText', who ? who.name || who.steamId : steamId)}</p>`, [{ label: tt('cancel'), kind: 'ghost' }, {
    label: tt('confirm'), kind: 'caution',
    run: async () => {
      await api('/api/admin/admins', { method: 'DELETE', body: { steamId } })
      S.admin.admins = (await api('/api/admin/admins')).admins || []
      toast(tt('toastDone')); renderAdmins()
    },
  }])
}
function askSaveSettings() {
  const paths = dirtyPaths()
  if (!paths.length) return
  const bad = [...$('#adm-settings').querySelectorAll('input[type=number]')].find(i => !i.checkValidity())
  if (bad) { goto('admin', 'settings'); bad.reportValidity(); return }
  // Settings of the interface only (and its watch) apply at once: no word of a game restart for them.
  const interfaceOnly = paths.every(p => p.startsWith('web.') || p === 'server.webWatchdog')
  modal(tt('saveSettingsTitle'), `<p>${t(interfaceOnly ? 'saveSettingsWebText' : 'saveSettingsText')}</p>`, [{ label: tt('cancel'), kind: 'ghost' }, {
    label: tt('confirm'), kind: 'primary',
    run: async () => {
      const patch = {}
      for (const p of paths) setPath(patch, p, getPath(S.admin.draft, p))
      const r = await api('/api/admin/settings', { method: 'PUT', body: patch })
      S.admin.saved = clone(S.admin.draft)
      if (!r || r.restartNeeded !== false) S.restartNeeded = true
      toast(tt('toastDone'))
      // Whether a join password is required may have changed: the warning beside the passwords follows at once.
      const pw = await api('/api/admin/passwords').catch(() => null)
      if (pw) { S.admin.pwState = pw; readPasswords(S.admin) }
      await loadStatus(); renderAll(); renderSettings()
    },
  }])
}
function askSignOut() {
  modal(tt('signOut'), `<p>${t('signOutText')}</p>`, [{ label: tt('cancel'), kind: 'ghost' }, {
    label: tt('signOut'), kind: 'primary',
    run: async () => { try { await api('/auth/logout', { method: 'POST' }) } finally { S.user = null; showLogin() } },
  }])
}

// ---- Navigation and rendering ------------------------------------------------------------------------------------------------------------------
function renderAll() {
  for (const fn of [renderHeader, renderServer, renderAdminIfVisible, renderPanel, updateMap, renderRestartBanner]) guarded(fn)
}
function renderAdminIfVisible() { if (S.view === 'admin') renderAdmin({ settings: false }); else if ($('#adm-worlds')) renderRestartBanner() }
const VIEWS = ['server', 'map', 'codex', 'planner', 'admin', ...(SITE ? ['passwords'] : [])]
// Address of a page: #codex/BD_Smelter, #planner/I_Rotor:20… {view, sub} or null.
const HOME = SITE ? 'home' : 'server'
const route = () => { let [v, ...rest] = location.hash.slice(1).split('/'); if (v === HOME) v = 'server'; let sub = rest.join('/'); try { sub = decodeURIComponent(sub) } catch { sub = '' } return VIEWS.includes(v) ? { view: v, sub } : null }
const scrolls = {}
// how: 'push' (a step of the browser history, so its back button goes to the page before) or 'replace' (first page, history itself).
function goto(view, sub = '', how = 'push') {
  if (view === 'admin' && (!isAdmin() || SITE)) view = 'server'
  if (view === 'admin') { if (ADMIN_TABS.some(([id]) => id === sub)) S.adminTab = sub; else sub = S.adminTab }
  const from = S.view, moved = from !== view
  if (moved) scrolls[from] = scrollY
  if (view !== 'server' && S.ui.pw) hideJoinPassword()
  S.view = view
  document.body.classList.toggle('on-map', view === 'map')
  if (SITE) document.title = pageTitle()
  document.body.classList.toggle('cx-open', false)
  document.querySelectorAll('.tabs button').forEach(b => { b.classList.toggle('on', b.dataset.view === view); b.setAttribute('aria-current', b.dataset.view === view ? 'page' : 'false') })
  document.querySelectorAll('.view').forEach(s => s.classList.toggle('active', s.id === 'view-' + view))
  if (view === 'map') {
    initMap()
    theMap().resize()
    if (Date.now() - S.lastMapLoad > 30000) refreshMapData()
  } else if (view === 'admin') {
    renderAdmin()
    if (!S.admin.loaded) loadAdmin().then(renderAdmin)
  } else if (view === 'codex') {
    if (sub) Codex.open = sub
    Codex.render().catch(console.error)
  } else if (view === 'planner') {
    if (sub) Planner.wanted = sub
    Planner.render().catch(console.error)
  } else if (view === 'passwords') SitePasswords.render()
  if (view === 'server') readPeople().catch(() => {})
  if (view === 'server' && S.status) renderServer() // the block may have changed while another tab was shown
  if (view === 'codex' && !sub && Codex.open) sub = Codex.open
  history[moved && how === 'push' ? 'pushState' : 'replaceState'](null, '', '#' + (view === 'server' ? HOME : view) + (sub ? '/' + sub : ''))
  // Each page is found again where it was left.
  if (moved) scrollTo({ top: scrolls[view] || 0, behavior: 'instant' })
}
async function refreshMapData() {
  const results = await Promise.allSettled([loadMap(), loadMe()])
  for (const r of results) if (r.status === 'rejected') console.error(r.reason)
  pointCache = null
  for (const fn of [renderPanel, updateMap, renderServer]) guarded(fn)
}
async function changeLanguage(l) {
  await I18n.set(l)
  if (S.user) { localizeMap(); applyStatic(); paintCfg(); renderAll(); if (SITE) SitePasswords.render(); if (S.view === 'admin') renderAdmin(); if (S.view === 'codex') Codex.render(true); if (S.view === 'planner') Planner.render(true); $('#card').hidden = true } else showLogin(S.loginKind)
}

// ---- Live updates (SSE) ------------------------------------------------------------------------------------------------------------------------------------
let statusKey = '', tick = 0, connTimer = 0, logTimer = 0, clockTimer = 0
// /events sends the light status (game, players, wave, paused): it completes the full status of
// /api/status, which is read again when the game state or the number of players changes.
function applyStatus(st) { live(() => applyStatusNow(st)) }
// A new version of the page files on the server (update of the image): this page reloads itself, no Ctrl+R needed.
// Sound of a base attack that starts, whatever page is open (it was played only on the server page).
function attackAlert() {
  const on = !!attackInfo()
  if (on && S.lastAttack === false) Alerts.alert('baseAttack')
  S.lastAttack = on
}
// Sounds of the Forgotten Engine (its sequence starts, an alien attack stops it) and of a Geo Scanner whose charge starts. What was
// already going on when the page opened makes no sound.
function liveAlerts() {
  const step = reactorLive()?.sequence || null, charging = (S.mapLive?.scanners || []).filter(g => g.state === 'Charging').map(g => g.x + ',' + g.y)
  const before = S.liveSteps
  S.liveSteps = { step, charging }
  if (!before) return
  if (step !== before.step && (step === 'AlienFormDetected' || (step === 'Starting' && before.step === 'ReadyToStart'))) Alerts.alert('reactor')
  if (charging.some(k => !before.charging.includes(k))) Alerts.alert('geoscanner')
}
function newerPage(build) { return Boolean(S.pageBuild && build && build !== S.pageBuild) }
function reloadPage(build) {
  if (S.reloading) return
  S.reloading = true
  if (!newerPage(build)) { location.reload(); return }
  const url = new URL(location.href)
  url.searchParams.set('_ra', build)
  if (url.href === location.href) location.reload()
  else location.replace(url.href)
}
function applyStatusNow(st) {
  if (newerPage(st?.pageBuild)) { reloadPage(st.pageBuild); return }
  const key = JSON.stringify(st)
  if (key === statusKey) return
  const was = gameState(), count = playerCount(), wasPause = pauseKind(), previous = S.status?.game
  const mapChange = JSON.stringify([S.status?.attackLive, S.status?.coresLive]) !== JSON.stringify([st.attackLive, st.coresLive])
  const calming = S.status?.waveCalming
  statusKey = key; S.status = { ...S.status, ...st }
  guarded(() => calmEnded(calming, st.waveCalming))
  guarded(refreshCorporationWindow)
  guarded(attackAlert)
  // A new game save: reread the saved data, including the fallback for world progress.
  if (st && st.saveStamp && st.saveStamp !== S.saveStamp) {
    S.saveStamp = st.saveStamp
    refreshFullStatus(true)
    if (S.mapReady) refreshMapData().catch(() => {})
  } else if (st && 'foundStamp' in st && st.foundStamp !== S.foundStamp) {
    // An abandoned base searched or a cave visited since the save, read in the running game: the counts and the markers of the map.
    refreshFullStatus(true)
    if (S.mapReady) refreshMapData().catch(() => {})
  }
  if (st && 'foundStamp' in st) S.foundStamp = st.foundStamp
  const worldChanged = previous?.world !== st.game?.world || previous?.since !== st.game?.since
  if (worldChanged || !gameOnline() || st.game?.mode) applyLiveMap(null)
  if (worldChanged || !gameOnline() || playerCount() === 0 || st.game?.mode) {
    S.live = []
    S.monsters = []
    if (setCharacterLive(null) && S.mapReady) { renderPanel(); updateMap() }
    if (inside()) updateMap()
  }
  renderHeader()
  if (S.view === 'server') renderServer()
  renderAdminIfVisible()
  if (was !== gameState() || count !== playerCount()) { readPeople().catch(() => {}); renderPanel(); updateMap() }
  else if (wasPause !== pauseKind() || mapChange) updateMap()
  else updateBanner()
  if (worldChanged || was !== gameState() || count !== playerCount() || previous?.mode !== st.game?.mode) refreshFullStatus()
  if ((worldChanged || was !== gameState()) && S.mapReady) refreshMapData()
}
function setCharacterLive(data) {
  data = withEnds('me', data)
  if (JSON.stringify(data) === JSON.stringify(S.characterLive)) return false
  const oldDeath = JSON.stringify(deathMarkers())
  S.characterLive = data
  if (S.view === 'server') renderServer()
  refreshMeWindow().catch(() => {})
  refreshMapPlayerHazards()
  return oldDeath !== JSON.stringify(deathMarkers())
}
function refreshMapPlayerHazards() {
  const card = $('#card')
  if (!card.hidden) setHtml(card.querySelector('.player-hazards'), dangerRows())
}
function applyLiveMap(data) {
  if (JSON.stringify(data) === JSON.stringify(S.mapLive)) return
  const reactorBefore = JSON.stringify(reactorLive())
  S.mapLive = data
  liveAlerts()
  if (S.view === 'server' && S.status) paintGeoscan()
  // The Forgotten Engine changed (progress, then activation): the server page and the banner follow at once; the time of the read
  // lets the band move the ring between two reads.
  if (JSON.stringify(reactorLive()) !== reactorBefore) { S.reactorRecvAt = Date.now(); if (S.view === 'server') renderServer(); if (S.mapReady && S.map) updateBanner() }
  addLiveMarkers()
  localizeMap()
  if (S.mapReady) { renderPanel(); updateMap() }
}
let fullBusy = false, fullAgain = false
async function refreshFullStatus(afterSave = false) {
  if (!S.user) return
  if (fullBusy) { if (afterSave) fullAgain = true; return }
  fullBusy = true
  try {
    const keep = statusKey; await loadStatus(); statusKey = keep; if (isAdmin() && S.admin.loaded) reloadWorlds().catch(() => {})
    if (meRevision() && meRevision() !== S.meSaveAt) {
      await loadMe().catch(() => {})
      refreshMeWindow().catch(() => {})
      refreshMapPlayerHazards()
      if (inside()) updateMap()
    }
    live(() => { renderHeader(); if (S.view === 'server') renderServer(); refreshCorporationWindow(); renderAdminIfVisible(); updateBanner() })
  } catch { /* shown by the connection banner */ } finally {
    fullBusy = false
    if (fullAgain) { fullAgain = false; refreshFullStatus() }
  }
}
// The places are read in the background by the server: the page shows the rest at once and
// completes here. A full event (list just became available) reloads the map, a change updates the markers.
function applyPois(ev) { live(() => applyPoisNow(ev)) }
function applyPoisNow(ev) {
  if (ev.full || !S.map || !S.map.poisAvailable) {
    Promise.resolve(loadingMap).catch(() => {}).then(() => refreshMapData())
    refreshFullStatus()
    return
  }
  let rings = false
  for (const c of ev.changes || []) {
    const m = S.map.markers.find(k => k.x === c.x && k.y === c.y)
    if (m) { m.state = c.state; if (m.cat === 'geoscanner') rings = true }
    else if (c.type) { S.map.markers.push(makeMarker(c)); if (c.type === 'Antena') rings = true }
  }
  if (rings) { refreshMapData(); refreshFullStatus(); return }
  localizeMap(); pointCache = null
  for (const fn of [renderPanel, updateMap]) guarded(fn)
  refreshFullStatus()
}
function clearAdminView() {
  const m = $('#modal')
  if (!m.hidden) closeModal()
  m.querySelector('.body').replaceChildren()
  m.querySelector('.actions').replaceChildren()
  $('#view-admin').replaceChildren()
  S.admin = emptyAdmin()
  S.restartNeeded = false
  resetCfg()
}
function applyLiveSession(user) {
  if (!S.user || S.reloading) return
  if (!user) { sessionLost(); return }
  if (user.role === S.user.role && user.main === S.user.main && user.inSave === S.user.inSave) return
  const wasAdmin = isAdmin()
  S.user = user
  if (wasAdmin && !isAdmin()) {
    clearAdminView()
    if (S.view === 'admin') goto('server')
  }
  S.live = []
  S.monsters = []
  S.characterLive = null
  S.mapLive = null
  S.others = {}
  S.map = null
  S.prefs.fog = 'me'
  pointCache = null
  $('#card').hidden = true
  if (S.mapReady) { GameMap.setFog(EMPTY_GRID); GameMap.setData({}) }
  renderAll()
  Promise.resolve(loadingMap).catch(() => {}).then(() => {
    if (S.user === user) return refreshMapData()
  }).catch(() => {})
  if (isAdmin() && !wasAdmin) {
    Promise.resolve(loadingAdmin).catch(() => {}).then(() => {
      if (S.user === user) return loadAdmin().then(renderAll)
    }).catch(() => {})
  }
}
async function refreshSession() {
  const user = S.user
  const s = await api('/api/session')
  if (newerPage(s.pageBuild)) reloadPage(s.pageBuild)
  else if (S.user === user) applyLiveSession(s.user)
}
function startLive() {
  stopLive()
  if (SITE) return
  S.es = new EventSource('/events')
  S.es.addEventListener('session', e => { try { applyLiveSession(JSON.parse(e.data).user) } catch { /* ignore a broken message */ } })
  S.es.addEventListener('status', e => { try { applyStatus(JSON.parse(e.data)) } catch { /* ignore a broken message */ } })
  S.es.addEventListener('pois', e => { try { applyPois(JSON.parse(e.data)) } catch { /* ignore a broken message */ } })
  const inWorld = data => gameOnline() && data.world === S.status?.game?.world && data.since === S.status?.game?.since
  S.es.addEventListener('players', e => {
    try {
      const event = JSON.parse(e.data)
      if (!inWorld(event)) return
      live(() => {
        S.live = event.players || []
        S.monsters = event.monsters || []
        const death = setCharacterLive(event.character || null)
        if (inside()) updateMap()
        if (S.mapReady && S.map) {
          if (death) { renderPanel(); updateMap() } else { if (inside()) mapIn.setPlayers(insidePlayers(S.floor)); else GameMap.setPlayers(mapPlayers()); updateBanner(); paintMonsters() }
        }
      })
    } catch { /* ignore a broken message */ }
  })
  S.es.addEventListener('map-live', e => {
    try { const event = JSON.parse(e.data); if (inWorld(event)) { if (typeof event.at === 'number') S.clockGap = Date.now() - event.at; live(() => applyLiveMap(event.data)) } } catch { /* ignore a broken message */ }
  })
  // After a lost connection: a new run of the server (restart, new image) reloads the whole page; the same run reads everything again
  // and paints it again (a field being typed in keeps its value: setHtml waits until it is left).
  S.es.addEventListener('hello', e => {
    let boot = null, build = null; try { ({ boot, build } = JSON.parse(e.data)) } catch { /* ignore */ }
    if (newerPage(build) || (S.boot && boot && boot !== S.boot)) { reloadPage(build); return }
    S.boot = boot || S.boot
    if (S.connLost) { S.connLost = false; statusKey = ''; refreshFullStatus().then(() => { renderAll(); if (S.view === 'map' || S.mapReady) refreshMapData() }).catch(() => {}) }
  })
  S.es.onopen = () => { clearTimeout(connTimer); $('#conn').hidden = true }
  S.es.onerror = () => {
    S.connLost = true
    S.live = []
    S.monsters = []
    setCharacterLive(null)
    if (inside()) updateMap()
    applyLiveMap(null)
    updateMap()
    $('#conn').hidden = false
    clearTimeout(connTimer)
    connTimer = setTimeout(async () => {
      try { await refreshSession() } catch { /* still offline, the browser retries */ }
    }, 1500)
  }
  tick = setInterval(() => {
    if (!S.user) return
    if (S.view === 'server') refreshFullStatus()
    if (Date.now() - S.lastMapLoad > 90000 && (S.view === 'map' || S.mapReady)) refreshMapData()
  }, 30000)
  // The container log refreshes every 5 s while its block is on screen.
  logTimer = setInterval(() => { if (S.user && isAdmin() && logOpen() && !document.hidden) refreshLog() }, 5000)
  clockTimer = setInterval(tickCountdowns, 1000)
  if (!S.waveFrames) { S.waveFrames = true; waveFrames() }
}
function stopLive() {
  if (S.es) { S.es.close(); S.es = null }
  clearInterval(tick); clearInterval(logTimer); clearInterval(clockTimer); clearTimeout(connTimer)
  delete document.body.dataset.event; S.eventHtml = ''; S.eventTitle = null; S.liveSteps = null
  $('#conn').hidden = true
  S.characterLive = null
  S.mapLive = null
}
function sessionLost() {
  if (!S.user) return
  clearAdminView()
  S.user = null; S.loginKind = 'expired'
  showLogin('expired')
}

// ---- Events ----------------------------------------------------------------------------------------------------------------------------------------------------------
document.addEventListener('click', e => {
  const b = e.target.closest('button, [data-act]')
  if (!b || b.disabled) return
  const d = b.dataset
  if (d.view) goto(d.view)
  else if (d.act && d.act.startsWith('codex')) { $('#modal').hidden || closeModal(); Codex.act(d.act, d.arg) }
  else if (d.act && d.act.startsWith('planner-')) Planner.act(d.act, d.arg).catch(e => { console.error(e); toast(errorText(e)) })
  else if (Planner.segment(d)) { /* its own choices */ }
  else if (d.act) {
    const a = d.act, arg = d.arg
    if (a === 'person') askPerson(arg)
    else if (a === 'arcfold') { if (!S.arcOpen.delete(arg)) S.arcOpen.add(arg); renderArchives(); $(`[data-act=arcfold][data-arg="${CSS.escape(arg)}"]`)?.focus({ preventScroll: true }) }
    else if (a === 'admintab') { goto('admin', arg); scrollTo({ top: 0, behavior: 'instant' }) }
    else if (a === 'goto') goto(arg)
    else if (a === 'signout') askSignOut()
    else if (a === 'game') askGame(arg)
    else if (a === 'password') askPassword(arg)
    else if (a === 'newworld') askNewWorld()
    else if (a === 'importworld') askImport()
    else if (a === 'adminpw') askAdminPassword(arg === 'new')
    else if (a === 'rowmenu') openRowMenu(b)
    else if (a === 'pickworld') pickWorld(arg)
    else if (a === 'useworld') askWorld(arg)
    else if (a === 'editworldsettings') askEditSavedWorld(arg)
    else if (a === 'editworlddraft') askEditWorldDraft(arg)
    else if (a === 'discardworlddraft') askDiscardWorldDraft(arg)
    else if (a === 'deleteworld') askDeleteWorld(arg)
    else if (a === 'discovery') askDiscovery()
    else if (a === 'goto-xy') { const [x, y] = String(arg).split(',').map(Number); const map = theMap(); map.select(null); map.center(x, y, map.scale() < .012 ? .018 : 0); if (canTeleport() || canPlace()) showSpotCard(x, y) }
    else if (a === 'build-remove') BuildEdit.remove({ entities: [Number(arg)] }).catch(e => toast(errorText(e)))
    else if (a === 'build-rename') BuildEdit.rename(Number(arg))
    else if (a === 'machine') { for (const b of document.querySelectorAll('#card .card-power button')) b.disabled = true; if (S.cardItem) followMachine(S.cardItem, arg === 'on') }
    else if (a === 'build-repair') { if (!SITE || Site.needSave()) BuildEdit.repair().catch(e => toast(errorText(e))) }
    else if (a.startsWith('build-eraser')) BuildEdit.eraser(a)
    else if (a === 'progress') askProgress()
    else if (a === 'inventory') askInventory()
    else if (a === 'inventory-restart') askInventory(Number(arg), true).catch(err => toast(errorText(err)))
    else if (a === 'invmenu') openInvMenu(Number(arg), e)
    else if (a === 'vitmenu') openGaugeMenu(b, e)
    else if (a === 'fxmenu') openFxMenu(b, e)
    else if (a === 'fxadd') openFxAdd(b, e).catch(err => toast(errorText(err)))
    else if (a === 'storage') askStorage(Number(arg), S.cardItem?.title || tt('layer_storages'))
    else if (a === 'restore') askRestore(arg, b.dataset.save)
    else if (a === 'addadmin') askAddAdmin()
    else if (a === 'addsavedadmin') {
      const input = $('#admin-id'), confirm = $('#modal .actions button:last-child')
      if (input && confirm && !confirm.disabled) { input.value = arg; confirm.click() }
    }
    else if (a === 'removeadmin') askRemoveAdmin(arg)
    else if (a === 'savesettings') askSaveSettings()
    else if (a === 'discard') { S.admin.draft = clone(S.admin.saved); renderSettings() }
    else if (a === 'refreshlog') refreshLog()
    else if (a === 'copyid') copyOwnId(b)
    else if (a === 'copy') copyAddress(b)
    else if (a === 'showpw') showJoinPassword().catch(err => toast(errorText(err)))
    else if (a === 'hidepw') hideJoinPassword()
    else if (a === 'sounds') { S.ui.soundsOpen = !S.ui.soundsOpen; renderServer() }
    else if (a === 'soundtest') { Alerts.unlock(); Alerts.sound(arg).then(paintSoundLock) }
    else if (a === 'corp') askCorp(arg)
    else if (a === 'settingsmode') askSettingsMode()
    else if (a === 'cfgapply') askCfgApply()
    else if (a === 'cfgcancel') askCfgCancel()
    else if (a === 'cfgretry') { S.cfg.error = null; paintCfg(); loadCfg() }
    else if (a === 'loghide') { logFilter.hideGame = !logFilter.hideGame; b.setAttribute('aria-pressed', String(logFilter.hideGame)); b.textContent = tt(logFilter.hideGame ? 'logShowGame' : 'logHideGame'); paintLog() }
    else if (a === 'openlog') askLog()
    else if (a === 'restarts') Restarts.open().catch(err => toast(errorText(err)))
    else if (a === 'restart-skip') { b.disabled = true; Restarts.skip().catch(err => { toast(errorText(err)); b.disabled = false }) }
    else if (a === 'enemies') askEnemies(arg)
    else if (a === 'wave') askWave(b)
    else if (a === 'teleport') askTeleport(arg).catch(err => toast(errorText(err)))
    else if (a === 'gamesettings') askGameSettings()
    else if (a === 'medetails') askMe().catch(err => toast(errorText(err)))
    else if (a === 'attackpos') showAttackOnMap().catch(err => toast(errorText(err)))
    else if (a === 'useport') { S.admin.draft.server.gamePort = Number(arg); renderSettings() }
    else if (a === 'portsettings') { goto('admin', 'settings'); setTimeout(() => $('#set-server-gamePort')?.scrollIntoView({ block: 'center' }), 200) }
    else if (a === 'proxyadd') { const d = S.admin.draft.web; d.trustedProxies = [...new Set([...(d.trustedProxies || []), S.admin.proxySeen])]; S.admin.proxySeen = null; renderSettings() }
    else if (a === 'geopos') { const [x, y] = arg.split(',').map(Number); showScannerOnMap(x, y).catch(err => toast(errorText(err))) }
    else if (a === 'reactorpos') showReactorOnMap().catch(err => toast(errorText(err)))
    else if (a === 'corepos') { const [x, y] = String(arg || '').split(',').map(Number); if (Number.isFinite(x) && Number.isFinite(y)) showPlaceOnMap(x, y).catch(err => toast(errorText(err))) }
    else if (a === 'savedetails') askSaveDetails(arg, null, b.dataset.save).catch(err => toast(errorText(err)))
    else if (a === 'maint') askMaintenance(arg)
    else if (a === 'archivedetails') askSaveDetails(S.admin.archiveWorld, arg, b.dataset.save).catch(err => toast(errorText(err)))
    else if (a === 'deletearchive') askDeleteArchive(arg, b.dataset.save)
    else if (a === 'keeparchive') toggleKeepArchive(arg, b.dataset.save, b)
    else if (a === 'place') { const [place, n] = arg.split(':'); setPlace(place === 'floor' ? 'reactor' : place, n == null ? undefined : Number(n)).catch(err => toast(errorText(err))) }
    else if (a === 'sdtab') { const box = b.closest('.sd'); box.querySelectorAll('.me-tab').forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-selected', String(on)) }); box.querySelectorAll('.me-panel').forEach(x => { x.hidden = x.dataset.panel !== arg }) }
    else if (a === 'metab') { const box = b.closest('.me-main'); box.querySelectorAll('.me-tab').forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-selected', String(on)) }); box.querySelectorAll('.me-panel').forEach(x => { x.hidden = x.dataset.panel !== arg }) }
    else if (a === 'fog-whole') { if (canWhole()) { S.prefs.fog = 'whole'; pointCache = null; renderPanel(); updateMap() } }
    else if (a === 'layers-all' || a === 'layers-none') { LAYERS.forEach(l => { S.prefs.layers[l.id] = a === 'layers-all' }); renderPanel(); updateMap() }
    else if (a === 'grp') { const set = closedGroups(); set.has(arg) ? set.delete(arg) : set.add(arg); I18n.store.set('sr.groupsClosed', [...set].join(',')); renderPanel() }
    else if (a === 'choose') { const c = $('#chooser'), m = c._list && c._list[Number(arg)]; c.hidden = true; if (m) { theMap().select(m); showCard(m) } }
    else if (a === 'result') { const m = $('#results')._list[Number(arg)]; if (m) goToResult(m, () => showCard(m)) }
  }
  else if (d.bg) { S.prefs.bg = d.bg; renderPanel(); updateMap() }
  else if (d.aspect) { S.prefs.aspect = d.aspect; I18n.store.set('sr.fog', d.aspect); renderPanel(); updateMap() }
  else if (d.relief) { S.prefs.relief = d.relief === 'on'; I18n.store.set('sr.relief', d.relief); renderPanel(); applyRelief() }
  else if (d.detail) { S.prefs.detail = d.detail; I18n.store.set('sr.detail', d.detail); applyDetail(); renderPanel() }
  else if (d.icons) { S.prefs.icons = d.icons; I18n.store.set('sr.icons', d.icons); renderPanel(); updateMap() }
  else if (d.zoom) d.zoom === 'fit' ? theMap().fit() : theMap().zoom(Number(d.zoom))
  else if (b.id === 'collapse') $('#view-map').classList.toggle('collapsed')
})
document.addEventListener('toggle', e => {
  if (e.target.id === 'map-appearance' && e.target.isConnected) I18n.store.set('sr.mapAppearance',e.target.open ? 'open' : 'closed')
},true)
document.addEventListener('change', async e => {
  const c = e.target
  if (c.dataset.snd) soundSet(c)
  else if (c.id === 'lang') changeLanguage(c.value)
  else if (c.id === 'purity-icons') {
    S.prefs.purityIcons = c.checked
    I18n.store.set('sr.purityIcons',c.checked ? 'on' : 'off')
    updateMap()
  }
  else if (c.id === 'fog-source') {
    const v = c.value
    if (v.startsWith('p:')) {
      try { await loadOther(v.slice(2)) } catch (err) { toast(errorText(err)); renderPanel(); return }
    }
    S.prefs.fog = v; pointCache = null; renderPanel(); updateMap()
  }
  else if (c.dataset.layer) { S.prefs.layers[c.dataset.layer] = c.checked; paintGroups(); updateMap() }
  else if (c.dataset.group) {
    for (const l of groupLayers(c.dataset.group)) { S.prefs.layers[l.id] = c.checked; $(`#panel [data-layer="${l.id}"]`).checked = c.checked }
    paintGroups(); updateMap()
  }
  else if (c.id === 'log-stage') { logFilter.stage = c.value; paintLog() }
  else if (c.id === 'log-level') { logFilter.problems = c.value === 'problems'; paintLog() }
  else if (c.dataset.path) {
    let v = c.value
    if (c.dataset.cast === 'bool') v = v === 'true'
    else if (c.dataset.cast === 'number') v = Number(v)
    else if (c.dataset.cast === 'list') v = v.split(/[\s,;]+/).filter(Boolean)
    setPath(S.admin.draft, c.dataset.path, v)
    if (c.dataset.path === 'server.gamePort') checkPort()
    const dirty = dirtyPaths()
    c.closest('.setting').classList.toggle('changed', dirty.includes(c.dataset.path))
    paintSavebar(dirty.length)
  }
})
document.addEventListener('input', e => {
  if (e.target.dataset.snd && e.target.type === 'range') soundSet(e.target)
  else if (e.target.id === 'en-radius') $('#en-radius-out').textContent = I18n.nb(Number(e.target.value)) + ' m'
  else if (e.target.id === 'log-search') { logFilter.q = e.target.value; paintLog() }
  else if (e.target.id === 'search') { S.prefs.search = e.target.value; renderResults() }
  else if (e.target.dataset.path && e.target.type !== 'number') e.target.dispatchEvent(new Event('change', { bubbles: true }))
})
document.addEventListener('visibilitychange', () => {
  // Back to the tab after a while: the server may run a newer version of the page.
  if (!document.hidden && S.pageBuild) refreshSession().catch(() => {})
  if (!document.hidden && S.user) { refreshFullStatus(); renderHeader(); if (S.view === 'server' && S.status) renderServer() } })
addEventListener('hashchange', () => {
  const r = route()
  if (!S.user || !r) return
  if (r.view === 'codex' && S.view === 'codex') Codex.show(r.sub, false).catch(console.error)
  else if (r.view !== S.view || r.view === 'planner' || r.view === 'admin') goto(r.view, r.sub, 'replace')
})

// ---- First setup (wizard) and save upload ---------------------------------------------------------------------------------------------------------
// Shown instead of the application to the main administrator while the server has no administrator password for the game.
// Four steps: welcome (new world or existing save), world, join password, summary. The game downloads meanwhile.
const W = { step: 1, mode: null, upload: null, form: null, world: '', join: 'required', pw: '', pw2: '', info: null, busy: false, error: null, timer: null }
const sizeOk = f => f && f.size > 0 && f.size <= 64 * 1024 * 1024
const newImportId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'[b % 57]).join('') + 'x0'
// Upload of the two files of a save, then the check of the pair by the server. -> { id, sheet } or an error with its text.
async function uploadPair(sav, met) {
  if (!sav || !met) throw new UserError(tt('err_filesMissing'))
  if (!/\.sav$/i.test(sav.name) || !/\.met$/i.test(met.name)) throw new UserError(tt('err_fileKinds'))
  if (!sizeOk(sav) || !sizeOk(met)) throw new UserError(tt('err_savTooLarge'))
  const id = newImportId()
  for (const [kind, file] of [['sav', sav], ['met', met]]) {
    let res
    try { res = await fetch(`/api/import/${id}/${kind}`, { method: 'PUT', credentials: 'same-origin', headers: { 'X-Requested-With': 'sr-web', 'Content-Type': 'application/octet-stream' }, body: file }) }
    catch { throw new ApiError('network', 0) }
    if (!res.ok) { let d = null; try { d = await res.json() } catch { /* none */ } throw new ApiError((d && d.error) || 'unknown', res.status, d) }
  }
  const r = await api(`/api/import/${id}/check`, { method: 'POST', body: {} })
  return { id, sheet: r.summary }
}
function pairErrorText(e) {
  if (e instanceof ApiError && e.code === 'pair-mismatch' && e.data && e.data.metSavedAt && e.data.savSavedAt) return tt('err_pairMismatchDates', I18n.dateTime(e.data.metSavedAt), I18n.dateTime(e.data.savSavedAt))
  return errorText(e)
}
function sheetHtml(s) {
  const row = (k, v) => `<div class="sheet-row"><span>${t(k)}</span><b>${esc(v)}</b></div>`
  return `<div class="sheet"><h3>${t('setupSheetTitle')}</h3>${row('sheetSavedAt', s.savedAt ? I18n.dateTime(s.savedAt) : '—')}${row('sheetVersion', s.gameVersion || '—')}
    ${row('sheetPlaytime', s.playtimeSeconds ? I18n.duration(s.playtimeSeconds) : '—')}${row('sheetPlayers', I18n.nb(s.players || 0))}${row('sheetDataPoints', I18n.nb(s.dataPoints || 0))}</div>`
}
function filesHtml(prefix) {
  return `<div class="file-pair">
    <label class="file-pick"><span>${t('setupFileSav')}</span><input type="file" id="${prefix}-sav" accept=".sav"></label>
    <label class="file-pick"><span>${t('setupFileMet')}</span><input type="file" id="${prefix}-met" accept=".met"></label></div><p class="note">${t('setupFilesHint')}</p>`
}
function setupProgressHtml() {
  const i = W.info || {}, p = i.progress
  if (i.game === 'setup') return `<p class="notice ok">${t('setupReady')}</p>`
  if (i.problem) return `<p class="notice bad">${t(problemKey(i.problem))}</p>`
  if (p && p.percent != null) return `<div class="setup-progress"><span>${t('setupDownloading', p.percent, p.done, p.total)}</span><div class="bar"><i style="width:${Number(p.percent)}%"></i></div></div>`
  return `<p class="note">${t('setupPreparing')}</p>`
}
function setupStepHtml() {
  const back = `<button type="button" class="ghost" data-sa="back">${t('setupBack')}</button>`
  const next = (ok = true) => `<button type="button" class="primary" data-sa="next" ${ok ? '' : 'disabled'}>${t('setupNext')}</button>`
  if (W.step === 1) return `<p class="setup-lead">${t('setupWelcome')}</p><div class="setup-choices">
      <button type="button" class="setup-choice" data-sa="mode" data-arg="new"><b>${t('setupNew')}</b><small>${t('setupNewDesc')}</small></button>
      ${S.demo ? '' : `<button type="button" class="setup-choice" data-sa="mode" data-arg="import"><b>${t('setupImport')}</b><small>${t('setupImportDesc')}</small></button>`}</div>`
  if (W.step === 2) {
    const name = `<div class="form-line"><label for="setup-world">${t('worldName')}</label><input id="setup-world" type="text" maxlength="64" autocomplete="off" spellcheck="false" value="${esc(W.world)}"></div><p class="note">${t('worldNameHint')}</p>`
    if (W.mode === 'new') return `<h2>${t('setupWorldTitle')}</h2>${name}
      ${W.form ? W.form.html() : `<p class="note" role="status">${t('setupPreparing')}</p>`}
      <div class="setup-nav">${back}${next(Boolean(W.form && !W.form.hasErrors))}</div>`
    const up = W.upload
    return `<h2>${t('setupImportTitle')}</h2>${up && up.sheet ? sheetHtml(up.sheet) + `<button type="button" class="ghost" data-sa="reupload">${t('setupOtherFiles')}</button>` : filesHtml('setup')}
      ${W.busy ? `<p class="note" role="status">${t('setupChecking')}</p>` : ''}${up && up.sheet ? name : ''}<div class="setup-nav">${back}${next(Boolean(up && up.sheet))}</div>`
  }
  if (W.step === 3) return `<h2>${t('setupPasswordTitle')}</h2>
      <label class="radio"><input type="radio" name="setup-join" value="required" ${W.join === 'required' ? 'checked' : ''}> ${t('setupJoinRequired')}</label>
      <label class="radio"><input type="radio" name="setup-join" value="none" ${W.join === 'none' ? 'checked' : ''}> ${t('setupJoinOpen')}</label>
      ${W.join === 'required' ? `<div class="form-line"><label for="setup-pw">${t('newPassword')}</label><input id="setup-pw" type="password" autocomplete="new-password" spellcheck="false" value="${esc(W.pw)}"></div>
      <div class="form-line"><label for="setup-pw2">${t('repeatPassword')}</label><input id="setup-pw2" type="password" autocomplete="new-password" spellcheck="false" value="${esc(W.pw2)}"></div>` : ''}
      <p class="note">${t('setupPasswordNote')}</p><div class="setup-nav">${back}${next()}</div>`
  if (W.step === 4) {
    const ready = W.info && W.info.game === 'setup'
    return `<h2>${t('setupSummaryTitle')}</h2><div class="sheet">
        <div class="sheet-row"><span>${t('world')}</span><b>${esc(W.world)}</b></div>
        <div class="sheet-row"><span>${t('setupSummaryOrigin')}</span><b>${t(W.mode === 'import' ? 'setupImport' : 'setupNew')}</b></div>
        <div class="sheet-row"><span>${t('s_joinPassword')}</span><b>${t(W.join === 'required' ? 'v_required' : 'v_none')}</b></div></div>
      ${W.mode === 'new' ? `<p class="note">${t(W.form.differences().length ? 'worldModeCustom' : 'worldModeStandard')}</p>
        ${W.form.differences().length ? `<p class="notice warn">${t('cfgWarn')}</p>` : ''}` : ''}
      <p class="note">${t('setupAdminPwNote')}</p><div id="setup-progress">${setupProgressHtml()}</div>
      <div class="setup-nav">${back}<button type="button" class="primary" data-sa="finish" ${ready && !W.busy ? '' : 'disabled'}>${t('setupInstall')}</button></div>`
  }
  return `<h2>${t('setupStartingTitle')}</h2><p class="note" role="status">${t('setupStarting')}</p><div id="setup-progress"></div>`
}
function renderSetup() {
  const root = $('#login')
  root.innerHTML = `<main id="login-main" class="login-main" tabindex="-1"><div class="login-card setup-card">
      <img class="login-logo" src="/assets/icons/round-96.png" width="64" height="64" alt="">
      <h1>Rupture Atlas</h1><p class="login-for">${t('setupTitle')}${W.step <= 4 ? ' · ' + t('setupStep', W.step, 4) : ''}</p>
      ${setupStepHtml()}${W.error ? `<p class="notice bad" role="alert">${esc(W.error)}</p>` : ''}
      ${W.step < 4 ? `<div id="setup-progress" class="setup-foot">${setupProgressHtml()}</div>` : ''}</div></main>`
  const form = root.querySelector('.cfg-form')
  if (form && W.form) {
    W.form.bind(form, () => { root.querySelector('[data-sa="next"]').disabled = W.form.hasErrors })
    W.form.refresh(form)
  }
  document.body.classList.remove('loading')
  renderFooter()
}
async function pollSetup() {
  try {
    W.info = await api('/api/setup')
    if (W.info.needed && W.info.creating && !W.busy && W.step === 1) { W.step = 5; renderSetup() }
    if (!W.info.needed && W.step === 5 && !W.busy) { location.reload(); return }
    if (W.info.needed && W.step === 5 && !W.info.creating && !W.busy) {
      W.step = W.form ? 4 : 1
      renderSetup()
    }
    const box = $('#setup-progress')
    if (box && W.step < 5) setHtml(box, setupProgressHtml())
    const fin = document.querySelector('[data-sa="finish"]')
    if (fin) fin.disabled = !(W.info.game === 'setup') || W.busy
  } catch { /* the next poll tries again */ }
  W.timer = setTimeout(pollSetup, W.step === 5 ? 2000 : 3000)
}
function showSetup() {
  stopLive()
  $('#app').hidden = true
  $('#login').hidden = false
  document.title = 'Rupture Atlas · ' + tt('setupTitle')
  renderSetup()
  clearTimeout(W.timer); pollSetup()
}
async function setupNext() {
  W.error = null
  if (W.step === 2) {
    const name = ($('#setup-world') ? $('#setup-world').value : W.world).trim()
    if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(name)) { W.error = tt('worldNameHint'); return renderSetup() }
    if (W.mode === 'new' && (!W.form || W.form.hasErrors)) return
    W.world = name
  }
  if (W.step === 3 && W.join === 'required') {
    W.pw = $('#setup-pw').value; W.pw2 = $('#setup-pw2').value
    if (!W.pw || W.pw.length > 64 || /[^\x20-\x7e]/.test(W.pw)) { W.error = tt('err_passwordInvalid'); return renderSetup() }
    if (W.pw !== W.pw2) { W.error = tt('passwordMismatch'); return renderSetup() }
  }
  W.step += 1
  renderSetup()
}
async function setupFiles() {
  const sav = $('#setup-sav').files[0], met = $('#setup-met').files[0]
  if (!sav || !met) return
  W.busy = true; W.error = null; renderSetup()
  try { W.upload = await uploadPair(sav, met) } catch (e) { W.upload = null; W.error = pairErrorText(e) }
  W.busy = false; renderSetup()
}
async function setupFinish() {
  W.busy = true; W.error = null; W.step = 5; renderSetup()
  try {
    await api('/api/setup/finish', { method: 'POST', body: { world: W.world, mode: W.mode, importId: W.upload ? W.upload.id : undefined,
      settings: W.mode === 'new' ? W.form.editableValues() : undefined,
      join: W.join === 'required' ? { required: true, password: W.pw } : { required: false } } })
    W.pw = W.pw2 = ''
  } catch (e) { W.error = errorText(e); W.step = 4 }
  W.busy = false; renderSetup()
}
async function setupChoose(mode) {
  W.mode = mode; W.step = 2; W.error = null
  if (mode === 'new' && !W.world) W.world = 'MyWorld'
  renderSetup()
  if (mode !== 'new' || W.form) return
  try {
    const { settings, schema } = await api('/api/setup/world-defaults')
    W.form ||= new GameSettingsForm(settings, schema, 'setup-game')
  } catch (e) {
    if (W.mode === mode && W.step === 2) { W.step = 1; W.error = errorText(e) }
  }
  if (W.mode === mode && W.step <= 2) renderSetup()
}
$('#login').addEventListener('click', e => {
  const b = e.target.closest('[data-sa]')
  if (!b || b.disabled) return
  const a = b.dataset.sa
  if (a === 'mode') setupChoose(b.dataset.arg)
  else if (a === 'back') { W.error = null; W.step = Math.max(1, W.step - 1); renderSetup() }
  else if (a === 'next') setupNext()
  else if (a === 'reupload') { W.upload = null; renderSetup() }
  else if (a === 'finish') setupFinish()
})
$('#login').addEventListener('change', e => {
  if (e.target.id === 'setup-sav' || e.target.id === 'setup-met') setupFiles()
  else if (e.target.name === 'setup-join') { W.join = e.target.value; renderSetup() }
})
$('#login').addEventListener('input', e => { if (e.target.id === 'setup-world') W.world = e.target.value })
const problemKey = code => 'problem_' + String(code).replace(/-(\w)/g, (m, c) => c.toUpperCase())

// Administration: a save sent from the computer becomes a new world.
function askImport() {
  if (lockedGuard()) return
  let up = null
  modal(tt('importSave'), `<p>${t('importSaveText')}</p>${filesHtml('imp')}<div id="imp-sheet"></div>
    <div class="form-line"><label for="imp-world">${t('worldName')}</label><input id="imp-world" type="text" maxlength="64" autocomplete="off" spellcheck="false"></div><p class="note">${t('worldNameHint')}</p>`,
  [{ label: tt('cancel'), kind: 'ghost' }, {
    label: tt('importSave'), kind: 'primary',
    run: async box => {
      if (!up) up = await uploadPair(box.querySelector('#imp-sav').files[0], box.querySelector('#imp-met').files[0]).catch(e => { throw new UserError(pairErrorText(e)) })
      box.querySelector('#imp-sheet').innerHTML = sheetHtml(up.sheet)
      const name = box.querySelector('#imp-world').value.trim()
      if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(name)) throw new UserError(tt('worldNameHint'))
      const reply = await api('/api/admin/import', { method: 'POST', body: { world: name, importId: up.id } })
      await Promise.allSettled([reloadWorlds(), loadStatus()])
      renderAll()
      setTimeout(() => askWorld(reply.world, true), 0)
    },
  }], { wide: true })
}
// The administrator password of the game: shown to the main administrator only, when this interface set it.
async function askAdminPassword(generate) {
  if (generate) {
    return modal(tt('adminPwNew'), `<p>${t('adminPwNewText')}</p>`, [{ label: tt('cancel'), kind: 'ghost' }, {
      label: tt('adminPwNew'), kind: 'primary',
      run: async () => { const r = await api('/api/admin/admin-password', { method: 'POST', body: {} }); S.restartNeeded = true; S.admin.pwState.adminViewable = true; renderRestartBanner(); renderSettings(); showAdminPassword(r.value) },
    }])
  }
  try {
    const r = await api('/api/admin/admin-password')
    if (!r.available) return modal(tt('gameAdminPassword'), `<p>${t('adminPwNone')}</p>`, [{ label: tt('close') }], { backdrop: true })
    showAdminPassword(r.value)
  } catch (e) { toast(errorText(e)) }
}
function showAdminPassword(value) {
  setTimeout(() => modal(tt('gameAdminPassword'), `<p>${t('adminPwText')}</p><p><code class="selectable pw-show">${esc(value)}</code></p>`, [{ label: tt('close') }], { backdrop: true }), 0)
}

// ---- Start ----------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Texts of the game (labels of the game settings…), needed by the application and by the first setup alike.
// Asked again at each opening (304 when unchanged): a copy kept by the browser before an update would show new texts as keys.
async function loadGameTexts() {
  const texts = await fetch('/assets/game-texts.json', { credentials: 'same-origin', cache: 'no-cache' })
  if (texts.status === 401) return false
  if (!texts.ok) throw new Error('game texts')
  I18n.setGame((await texts.json()).textes)
  return true
}
async function enterApp(session) {
  S.user = session.user
  if (!await loadGameTexts()) return sessionLost()
  // Each data source on its own: one that fails (or cannot be decoded) leaves its part of the page
  // "unavailable" and the rest works. Only a lost network or a lost session stops the page.
  const settle = async fn => { try { await fn() } catch (e) { if (e instanceof ApiError && (e.code === 'network' || e.code === 'unauthorized')) throw e; console.error(e) } }
  // Before the first readings: they may already draw the map.
  S.prefs.layers = { ...defaultLayers(), ...(S.prefs.layers || {}) }
  await Promise.all([settle(loadStatus), settle(loadMe)])
  S.saveStamp = S.status?.saveStamp
  S.foundStamp = S.status?.foundStamp ?? null
  S.prefs.aspect = ['light', 'black'].includes(I18n.store.get('sr.fog')) ? I18n.store.get('sr.fog') : null
  // Without a personal fog (administrator who is not in the save) the whole map is the useful view.
  if (!S.me && canWhole()) S.prefs.fog = 'whole'
  $('#login').hidden = true; $('#login').innerHTML = ''
  $('#app').hidden = false
  guarded(applyStatic)
  renderAll()
  startLive()
  if (SITE) Site.start()
  document.body.classList.remove('loading')
  const r = route(), v = r ? r.view : 'server'
  goto(v, r ? r.sub : '', 'replace')
  if (isAdmin() && v !== 'admin') settle(loadAdmin).then(() => { if (S.view === 'server') guarded(renderServer) }).catch(() => {})
  if (v !== 'map') settle(loadMap).then(() => { guarded(renderPanel); guarded(updateMap) }).catch(() => {})
}
async function boot() {
  S.pageBuild = $('meta[name="atlas-page-build"]')?.content || null
  try { await I18n.set(I18n.detect()) } catch { document.body.classList.remove('loading'); return }
  applyStatic()
  let session
  try { session = await api('/api/session') } catch { S.loginKind = 'offline'; showLogin('offline'); return }
  S.donationUrl = session.donationUrl || null
  S.demo = session.demo === true
  S.siteUrl = session.siteUrl || null
  if (newerPage(session.pageBuild)) { reloadPage(session.pageBuild); return }
  S.pageBuild ||= session.pageBuild || null
  S.ownSteamId = session.ownSteamId || null; S.noAdmin = !!session.noAdmin
  S.setupLocked = !!session.setup
  if (!session.user) { S.loginKind = session.refused ? 'refused' : session.error || null; showLogin(S.loginKind); return }
  // A new server: its main administrator goes through the first setup instead of the application.
  if (session.setup && session.user.main) {
    S.user = session.user
    // The world step shows the game settings with the labels of the game.
    try { await loadGameTexts() } catch (e) { console.error(e) }
    showSetup(); return
  }
  try { await enterApp(session) } catch (e) {
    console.error(e)
    // Only a network failure is a lost connection; any other error leaves the page as far as it got.
    if (S.user && e instanceof ApiError && e.code === 'network') { S.loginKind = 'offline'; S.user = null; showLogin('offline') }
    else if (S.user) document.body.classList.remove('loading')
  }
}

document.addEventListener('click', e => {
  if (!e.target.closest('.skip-link')) return
  e.preventDefault()
  ;($('#app').hidden ? $('#login-main') : $('#main')).focus()
})
boot()
