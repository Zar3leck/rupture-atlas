'use strict'

// Unreal's getall text omits fields left at their defaults, including zero reputation and false bHidden.
// Only inspect the top-level fields of each corporation. Reward and upgrade records can contain nested lists.
function corporations(value) {
  const marker = 'CorporationsData=('
  const offset = String(value ?? '').indexOf(marker)
  if (offset < 0) return null
  const list = value.slice(offset + marker.length)
  const rows = new Map()
  let depth = 1, start = 0, end = 0
  for (const token of list.matchAll(/"(?:\\.|[^"\\])*"|[()]/g)) {
    const position = token.index
    if (token[0] === '(') {
      if (depth === 1) {
        if (list.slice(end, position).trim() !== (rows.size ? ',' : '')) return null
        start = position + 1
      }
      depth++
    } else if (token[0] === ')') {
      depth--
      if (depth === 0) return rows.size && !list.slice(end, position).trim() ? [...rows.values()] : null
      if (depth !== 1) continue
      const fields = list.slice(start, position).split('(')[0]
      const name = /(?:^|,)\s*Name="?([A-Za-z][A-Za-z0-9_]{0,80})"?(?=,|$)/.exec(fields)?.[1]
      const level = /(?:^|,)\s*Level=(\d+)(?=,|$)/.exec(fields)?.[1]
      const reputation = /(?:^|,)\s*Reputation=(\d+)(?=,|$)/.exec(fields)?.[1]
      const hidden = /(?:^|,)\s*bHidden=True(?=,|$)/.test(fields)
      if (!name || rows.has(name) || level === undefined ||
          !Number.isSafeInteger(Number(level)) || !Number.isSafeInteger(Number(reputation ?? 0))) return null
      rows.set(name, {name, level: Number(level), reputation: Number(reputation ?? 0), hidden})
      end = position + 1
    }
  }
  return null
}

function parseProgress(balance, container) {
  if (!/^\d+$/.test(balance ?? '') || !Number.isSafeInteger(Number(balance))) return null
  const list = corporations(container)
  return list && {dataPoints: Number(balance), corporations: list}
}

module.exports = {parseProgress}
