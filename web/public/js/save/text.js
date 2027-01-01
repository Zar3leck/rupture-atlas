'use strict'
// Text of a save (the JSON the game wrote, as bytes) and the changes made to it. The same code runs in the container (supervisor, web
// server) and in a browser (public site): nothing here reads a file, a network or a clock.
//
// A change touches the chosen values and nothing else: every other byte stays as the game wrote it (writing the whole JSON again would
// round its large numbers). The result is then read again and compared with the save before, changed the same way in memory: a change
// that does anything else than what was asked is refused.
const SaveText = (() => {
  const decoder = new TextDecoder(), encoder = new TextEncoder()
  const QUOTE = 34, BACKSLASH = 92, COMMA = 44, COLON = 58, OPEN = new Set([123, 91]), CLOSE = new Set([125, 93])
  const bad = () => { throw Error('The save has an unexpected structure') }
  const text = (bytes, from = 0, to = bytes.length) => decoder.decode(bytes.subarray(from, to))
  /** The save as an object. Large whole numbers are rounded by the language: never write this object back as it is. */
  function parse(bytes) {
    let json
    try { json = JSON.parse(text(bytes)) } catch { throw Error('The save is damaged (its content cannot be read)') }
    if (!json || typeof json !== 'object') bad()
    return json
  }

  // Place of a value, by its path (names, and numbers for the lists): {from, to} around the value, start at the beginning of its entry
  // (its name in an object), open at the bracket of what holds it. The structure of JSON is plain ASCII: bytes are enough.
  // at: where the reading starts, the beginning of a value already found (the path is then counted from that value).
  function locate(b, keys, at = 0) {
    let i = at, start = at, open = -1
    const space = () => { while (b[i] <= 32) i++ }
    const string = () => {
      if (b[i] !== QUOTE) bad()
      const from = i++
      while (b[i] !== QUOTE) { if (i >= b.length) bad(); i += b[i] === BACKSLASH ? 2 : 1 }
      return text(b, from, ++i)
    }
    const skip = () => {
      if (b[i] === QUOTE) { string(); return }
      if (!OPEN.has(b[i])) { while (i < b.length && b[i] !== COMMA && !CLOSE.has(b[i])) i++; return }
      let depth = 0
      do {
        const c = b[i]
        if (c === QUOTE) { string(); continue }
        if (OPEN.has(c)) depth++
        else if (CLOSE.has(c)) depth--
        else if (c === undefined) bad()
        i++
      } while (depth)
    }
    for (const key of keys) {
      space()
      open = i
      if (Number.isInteger(key)) {
        if (b[i] !== 91) bad()
        i++
        for (let n = 0; ; n++) {
          space(); if (b[i] === 93) bad()
          if (n === key) break
          skip(); space()
          if (b[i] !== COMMA) bad()
          i++
        }
        start = i
        continue
      }
      if (b[i] !== 123) bad()
      i++
      for (;;) {
        space(); start = i
        if (b[i] === 125) bad()
        const name = JSON.parse(string())
        space(); if (b[i] !== COLON) bad()
        i++; space()
        if (name === key) break
        skip(); space()
        if (b[i] !== COMMA) bad()
        i++
      }
    }
    space()
    const from = i; skip()
    // A plain value ends at the next comma or bracket: the spaces before it are not part of it.
    let to = i
    while (to > from && b[to - 1] <= 32) to--
    return { from, to, start: keys.length ? start : from, open }
  }
  // Entries of the list or the object that starts at `at`, in order: [{key, start, to}]. key: its name, or its number in a list.
  function entries(b, at) {
    let i = at
    const space = () => { while (b[i] <= 32) i++ }
    const string = () => {
      if (b[i] !== QUOTE) bad()
      const from = i++
      while (b[i] !== QUOTE) { if (i >= b.length) bad(); i += b[i] === BACKSLASH ? 2 : 1 }
      return text(b, from, ++i)
    }
    const skip = () => {
      if (b[i] === QUOTE) { string(); return }
      if (!OPEN.has(b[i])) { while (i < b.length && b[i] !== COMMA && !CLOSE.has(b[i])) i++; return }
      let depth = 0
      do {
        const c = b[i]
        if (c === QUOTE) { string(); continue }
        if (OPEN.has(c)) depth++
        else if (CLOSE.has(c)) depth--
        else if (c === undefined) bad()
        i++
      } while (depth)
    }
    const list = [], named = b[i] === 123
    if (!named && b[i] !== 91) bad()
    i++; space()
    if (CLOSE.has(b[i])) return list
    for (let n = 0; ; n++) {
      space()
      const start = i
      let key = n
      if (named) { key = JSON.parse(string()); space(); if (b[i] !== COLON) bad(); i++; space() }
      skip()
      let to = i
      while (b[to - 1] <= 32) to--
      list.push({ key, start, to })
      space()
      if (b[i] === COMMA) { i++; continue }
      if (CLOSE.has(b[i])) return list
      bad()
    }
  }
  /** A value exactly as the game wrote it (a number too large for the language keeps all its digits). */
  const raw = (bytes, path) => { const { from, to } = locate(bytes, path); return text(bytes, from, to) }

  // Whole numbers too large to be read without loss, outside the strings of a piece of the text.
  function largeNumbers(b, from, to) {
    for (let i = from; i < to; i++) {
      if (b[i] === QUOTE) { for (i++; i < to && b[i] !== QUOTE; i++) if (b[i] === BACKSLASH) i++; continue }
      if (b[i] !== 45 && !(b[i] >= 48 && b[i] <= 57)) continue
      let k = i + 1
      while (k < to && ((b[k] >= 48 && b[k] <= 57) || b[k] === 46 || b[k] === 101 || b[k] === 69 || b[k] === 43 || b[k] === 45)) k++
      const token = text(b, i, k)
      if (/^-?\d{16,}$/.test(token) && !Number.isSafeInteger(Number(token))) return true
      i = k - 1
    }
    return false
  }
  const splice = (b, cuts) => {
    const list = [...cuts].sort((x, y) => x.from - y.from || x.to - y.to)
    let size = b.length, last = 0
    for (const c of list) { if (c.from < last) throw Error('Two changes of the save overlap'); last = c.to; size += c.bytes.length - (c.to - c.from) }
    const out = new Uint8Array(size)
    let at = 0, read = 0
    for (const c of list) { out.set(b.subarray(read, c.from), at); at += c.from - read; out.set(c.bytes, at); at += c.bytes.length; read = c.to }
    out.set(b.subarray(read), at)
    return out
  }
  const scalar = v => v === null || ['number', 'string', 'boolean'].includes(typeof v)
  // A plain value written by hand, as JSON writes it (12, 0.5, true, "text"): what it means, or an error.
  function plain(written) {
    let v
    try { v = typeof written === 'string' && !/^\s|\s$/.test(written) ? JSON.parse(written) : undefined } catch { v = undefined }
    if (v === undefined || !scalar(v)) throw Error('This value is not written as the save writes it')
    return v
  }
  // The same change made to the object read from the save: what the new text must give when it is read again.
  function follow(json, { path, value, raw: written, remove, append, key, drop }) {
    // An entry of a list is named by its number, an entry of an object by its name: anything else is not in the save.
    const has = (holder, k) => (Array.isArray(holder) ? Number.isInteger(k) && k >= 0 && k < holder.length : holder !== null && typeof holder === 'object' && typeof k === 'string' && Object.hasOwn(holder, k))
    let holder = json
    for (const k of path.slice(0, -1)) { if (!has(holder, k)) bad(); holder = holder[k] }
    const last = path[path.length - 1]
    if (path.length && !has(holder, last)) bad()
    if (drop !== undefined) {
      const into = path.length ? holder[last] : json, gone = new Set(drop)
      if (!Array.isArray(drop) || gone.size !== drop.length || into === null || typeof into !== 'object') bad()
      if (Array.isArray(into)) {
        if (!path.length || drop.some(k => !Number.isInteger(k) || k < 0 || k >= into.length)) bad()
        holder[last] = into.filter((_, k) => !gone.has(k))
      } else for (const k of drop) { if (typeof k !== 'string' || !Object.hasOwn(into, k)) bad(); delete into[k] }
    } else if (append !== undefined) {
      const into = path.length ? holder[last] : json
      if (Array.isArray(into)) into.push(append)
      else if (into && typeof into === 'object' && typeof key === 'string' && !Object.hasOwn(into, key)) into[key] = append
      else bad()
    } else if (!path.length) bad()
    else if (remove) {
      if (Array.isArray(holder)) holder.splice(last, 1); else delete holder[last]
    } else holder[last] = written !== undefined ? plain(written) : value
  }
  function cut(b, change, base = 0) {
    const { path, value, raw: written, remove, append, key } = change
    const at = locate(b, path, base)
    if (append !== undefined) {
      if (!OPEN.has(b[at.from])) bad()
      let k = at.to - 2
      while (b[k] <= 32) k--
      const entry = (b[at.from] === 123 ? JSON.stringify(key) + ':' : '') + JSON.stringify(append)
      return { from: at.to - 1, to: at.to - 1, bytes: encoder.encode((k === at.from ? '' : ',') + entry) }
    }
    if (remove) {
      if (!path.length) bad()
      let next = at.to, before = at.start - 1
      while (b[next] <= 32) next++
      if (b[next] === COMMA) return { from: at.start, to: next + 1, bytes: new Uint8Array(0) }
      while (b[before] <= 32) before--
      return { from: b[before] === COMMA ? before : at.start, to: at.to, bytes: new Uint8Array(0) }
    }
    if (written !== undefined) { plain(written); return { ...at, bytes: encoder.encode(written) } }
    // A list or an object written again loses the digits of a number too large for the language: refused rather than damaged.
    if (!scalar(value) && largeNumbers(b, at.from, at.to)) throw Error('This part of the save holds a number too large to be written again')
    return { ...at, bytes: encoder.encode(JSON.stringify(value)) }
  }

  // Several entries of one list or of one object removed in one pass: each run of removed entries goes with the comma that follows it,
  // or with the one before when the run ends the list.
  function drops(b, { path, drop }) {
    const list = entries(b, locate(b, path).from), gone = new Set(drop), n = list.length, none = new Uint8Array(0), out = []
    if (list.filter(e => gone.has(e.key)).length !== gone.size) bad()
    for (let i = 0; i < n; i++) {
      if (!gone.has(list[i].key)) continue
      let j = i
      while (j + 1 < n && gone.has(list[j + 1].key)) j++
      out.push(j < n - 1 ? { from: list[i].start, to: list[j + 1].start, bytes: none } : { from: i ? list[i - 1].to : list[0].start, to: list[j].to, bytes: none })
      i = j
    }
    return out
  }

  /**
   * changes, applied in order: {path, value} (another value), {path, raw} (another plain value, written as given), {path, remove: true}
   * (an entry of an object or of a list), {path, append, key} (one more entry at the end of a list, or of an object under `key`),
   * {path, drop: [names or numbers]} (several entries of one object or of one list).
   * Returns the new text, read again and compared with the save changed the same way in memory.
   */
  function rewrite(bytes, changes) {
    const expected = parse(bytes)
    let out = bytes, run = []
    // The values replaced in one pass often sit under the same entry (one player, one building): that entry is looked for once.
    const flush = () => {
      if (!run.length) return
      const first = run[0].path
      let shared = Math.min(...run.map(c => c.path.length)) - 1
      for (const c of run) for (let k = 0; k < shared; k++) if (c.path[k] !== first[k]) { shared = k; break }
      const base = shared > 0 ? locate(out, first.slice(0, shared)).from : 0
      out = splice(out, run.map(c => cut(out, { ...c, path: c.path.slice(shared) }, base)))
      run = []
    }
    for (const change of changes) {
      if (!Array.isArray(change.path)) bad()
      // Replacing values moves nothing else: all of them in one pass. Adding or removing an entry is done alone.
      if (change.drop !== undefined) { flush(); out = splice(out, drops(out, change)) }
      else if (change.remove || change.append !== undefined) { flush(); out = splice(out, [cut(out, change)]) } else run.push(change)
      follow(expected, change)
    }
    flush()
    if (JSON.stringify(parse(out)) !== JSON.stringify(expected)) throw Error('The changed save did not pass its check')
    return out
  }

  return { parse, locate, raw, rewrite, text }
})()
if (typeof module !== 'undefined' && module.exports) module.exports = SaveText
