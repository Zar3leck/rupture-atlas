'use strict'
// Checks the 12 language files: same keys, same placeholders ({0} {1}) in each text and each plural form, and every
// literal text key used by the page exists. Run: node tests/run.cjs i18n
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path')
const dir = path.join(__dirname, '..', '..', 'web', 'public', 'i18n')
const langs = fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).sort()
assert.equal(langs.length, 12, 'the 12 languages of the game')
const data = Object.fromEntries(langs.map(l => [l, JSON.parse(fs.readFileSync(path.join(dir, l + '.json'), 'utf8'))]))
const marks = v => (typeof v === 'string' ? [...v.matchAll(/\{\d\}/g)].map(m => m[0]).sort().join('') : null)
const forms = v => (typeof v === 'string' ? [marks(v)] : Object.values(v).map(marks))
const en = data.en, keys = Object.keys(en).sort()
for (const l of langs) {
  assert.deepEqual(Object.keys(data[l]).sort(), keys, `${l}: same keys as en`)
  for (const k of keys) {
    const v = data[l][k]
    assert.ok(typeof v === 'string' ? v.trim() : v && typeof v === 'object', `${l}.${k}: empty`)
    const want = new Set(forms(en[k])), got = forms(v)
    // Plural forms may differ in count between languages, but each form carries the placeholders of the English text.
    for (const g of got) assert.ok(want.has(g), `${l}.${k}: placeholders ${JSON.stringify(g)} differ from en ${JSON.stringify([...want])}`)
  }
}
// No text left in English by mistake: a value identical to English only for the words that are the same in that
// language (or kept as the game keeps them). A new key copied from English fails here until it is translated.
const SAME = {
  fr: 'cxMachines cxFam_extraction cxFam_production cxFam_habitat cxFam_structure lore_datapad tabAdmin sections archives groupDangers groupZones layer_rails perMinute purityNormal layer_radiation layer_corrosion layer_infection position colArchive iconsUi gameBuild wave_explosion cfgGroup_progression cfgGroup_options buildN corpPoints soundsVolume corpMaxShort vit_calories vit_infection vit_radiation corpPointsOf toolMining attackPosition secMaintenance',
  de: 'layer_teleporters lore_datapad lore_computer tabServer roleAdmin state_online live purityNormal position playerLive gameBuild wave_explosion rankOnline attackPosition detailsBtn attackLive',
  es: 'waveExperimental perMinute purityNormal depositRate lore_datapad', pl: 'roleAdmin state_online perMinute rankOnline lore_datapad',
  'pt-BR': 'waveExperimental layer_skylisk lore_datapad state_online perMinute purityNormal grpLog iconsUi gameBuild buildN rankOnline soundsVolume actLog inventoryItem',
}
const json = v => JSON.stringify(v)
for (const l of langs.filter(x => x !== 'en')) {
  const ok = new Set(((SAME[l] || '') + ' addAdminPlaceholder imC_orange imC_cyan imC_violet imMax').split(' '))
  const left = keys.filter(k => !ok.has(k) && json(data[l][k]) === json(en[k]) && /[A-Za-z]{3}/.test(json(en[k])))
  assert.deepEqual(left, [], `${l}: texts still in English`)
}
// Literal keys used by the page
const src = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'public', 'js', 'app.js'), 'utf8') + ['codex', 'planner', 'build-edit', 'ingame'].map(f => fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'public', 'js', f + '.js'), 'utf8')).join('') + fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'public', 'index.html'), 'utf8')
const used = new Set([...src.matchAll(/\b(?:t|tt|tRaw)\('([A-Za-z0-9_]+)'(?=[,)])/g)].map(m => m[1]).concat([...src.matchAll(/data-t(?:-aria|-title)?="([A-Za-z0-9_]+)"/g)].map(m => m[1])))
// Labels given to the helpers that build a button.
for (const m of src.matchAll(/\b(?:actBtn|seg)\('[a-z-]+', '([A-Za-z0-9_]+)'/g)) used.add(m[1])
for (const k of used) assert.ok(k in en, `text key used by the page but missing: ${k}`)
console.log(`i18n.test.cjs: ${langs.length} languages x ${keys.length} keys, ${used.size} used keys checked, all tests passed`)
