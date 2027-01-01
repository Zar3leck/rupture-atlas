'use strict'
// Language selection, text lookup and number/date formatting. No dependencies.
// Interface texts come from /i18n/<code>.json (public, needed by the sign-in
// page). Official game texts come from /assets/game-texts.json, which is only
// served to signed-in users and is loaded after the session check.
const I18n = (() => {
  // The 12 languages of the game, no more. Endonyms are proper names that do
  // not change with the interface language.
  const LANGS = ['en', 'fr', 'de', 'es', 'pl', 'pt-BR', 'ru', 'ja', 'ko', 'th', 'zh-Hans', 'zh-Hant']
  const NAMES = {
    en: 'English', fr: 'Français', de: 'Deutsch', es: 'Español', pl: 'Polski', 'pt-BR': 'Português (Brasil)',
    ru: 'Русский', ja: '日本語', ko: '한국어', th: 'ไทย', 'zh-Hans': '简体中文', 'zh-Hant': '繁體中文',
  }
  const dict = {}
  let lang = 'en', game = {}
  // Public site (no server behind the page): a text that speaks of a server has a second form, under the same key ending in _site.
  const site = typeof document !== 'undefined' && document.querySelector('meta[name="atlas-edition"]')?.content === 'site'

  const store = {
    get(k) { try { return localStorage.getItem(k) } catch { return null } },
    set(k, v) { try { localStorage.setItem(k, v) } catch { /* private mode: nothing is remembered */ } },
  }
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

  // Stored choice first, then the browser language, then English.
  function detect() {
    const stored = store.get('sr.lang')
    if (LANGS.includes(stored)) return stored
    for (const raw of navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'en']) {
      const l = raw.toLowerCase()
      if (l.startsWith('zh')) return /hant|-tw|-hk|-mo/.test(l) ? 'zh-Hant' : 'zh-Hans'
      if (l.startsWith('pt')) return 'pt-BR'
      const found = LANGS.find(x => x.toLowerCase() === l.split('-')[0])
      if (found) return found
    }
    return 'en'
  }
  async function load(l) {
    if (dict[l]) return
    const build = document.querySelector('meta[name="atlas-page-build"]')?.content
    const r = await fetch(`i18n/${l}.json${build ? '?v=' + encodeURIComponent(build) : ''}`)
    if (!r.ok) throw new Error('language ' + l)
    dict[l] = await r.json()
  }
  async function set(l) {
    if (!LANGS.includes(l)) l = 'en'
    await Promise.all([load('en'), load(l)])
    lang = l
    store.set('sr.lang', l)
    document.documentElement.lang = l
  }

  // French typography: no-break spaces before : ; ! ? » and after «.
  const typoFr = s => s.replace(/ ([;!?])/g, ' $1').replace(/ ([:»])/g, ' $1').replace(/« /g, '« ')

  // ---- Numbers, distances, durations and dates in the chosen language --------
  const nb = n => new Intl.NumberFormat(lang).format(n)
  const pct = v => new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 1 }).format(v)
  const unit = (v, u, o = {}) => new Intl.NumberFormat(lang, { style: 'unit', unit: u, unitDisplay: 'short', ...o }).format(v)
  const meters = cm => unit(Math.round(cm / 100), 'meter')
  const distance = m => m >= 1000 ? unit(m / 1000, 'kilometer', { maximumFractionDigits: 1 }) : unit(Math.round(m), 'meter')
  function duration(seconds) {
    const s = Math.max(0, Math.round(seconds))
    const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60)
    if (d) return `${unit(d, 'day')} ${unit(h, 'hour')}`
    if (h) return `${unit(h, 'hour')} ${unit(m, 'minute')}`
    if (m) return unit(m, 'minute')
    return unit(s, 'second')
  }
  const toDate = d => d instanceof Date ? d : new Date(d)
  const dateTime = d => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(toDate(d))
  const time = d => new Intl.DateTimeFormat(lang, { timeStyle: 'short' }).format(toDate(d))
  function size(bytes) {
    if (bytes >= 1 << 30) return unit(bytes / (1 << 30), 'gigabyte', { maximumFractionDigits: 1 })
    if (bytes >= 1 << 20) return unit(bytes / (1 << 20), 'megabyte', { maximumFractionDigits: 1 })
    return unit(Math.max(1, Math.round(bytes / 1024)), 'kilobyte')
  }

  // ---- Interface texts -----------------------------------------------------------
  // Placeholders {0} {1}. A text can be a plural object ({one, few, many, other}),
  // the first argument then selects the form.
  function lookup(key, args, safe) {
    let v = (site ? dict[lang]?.[key + '_site'] ?? dict.en?.[key + '_site'] : undefined) ?? dict[lang]?.[key] ?? dict.en?.[key]
    if (v == null) { console.warn('Missing text:', key); return safe ? esc(key) : key }
    if (typeof v === 'object') v = v[new Intl.PluralRules(lang).select(args[0])] ?? v.other
    v = v.replace(/\{(\d)\}/g, (_, i) => {
      const x = args[i]
      return typeof x === 'number' ? nb(x) : safe ? esc(x ?? '') : (x ?? '')
    })
    return lang === 'fr' ? typoFr(v) : v
  }
  // t: safe to insert as HTML (string arguments are escaped).
  // tt: plain text, for textContent, attributes set from code and document.title.
  // tRaw: arguments are inserted as given (they must already be safe HTML).
  const t = (key, ...args) => lookup(key, args, true)
  const tt = (key, ...args) => lookup(key, args, false)
  const tRaw = (key, ...args) => lookup(key, args, false)

  // ---- Official game texts ---------------------------------------------------------
  const setGame = texts => { game = texts || {} }
  const hasGame = key => !!game[key]
  const gt = (key, ...args) => (game[key]?.[lang] || game[key]?.en || key).replace(/\{(\d)\}/g, (_, i) => typeof args[i] === 'number' ? nb(args[i]) : (args[i] ?? ''))
  const G = (key, ...args) => esc(gt(key, ...args))
  const gameTextKeys = () => Object.keys(game)
  const gameEnglish = key => game[key]?.en

  return {
    LANGS, NAMES, store, esc, detect, load, set, t, tt, tRaw, setGame, hasGame, gt, G, gameTextKeys, gameEnglish,
    get lang() { return lang },
    has: key => dict.en?.[key] != null,
    nb, pct, unit, meters, distance, duration, dateTime, time, size,
  }
})()
