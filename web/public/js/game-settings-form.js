'use strict'

// Game settings: official labels and values (UICustomGame).
const GAME_SETTINGS = [
  ['survivalStatsDepletionRate', 'Option_SurvivalStatsDepletionRate_Name', 'x'], ['enemiesHpModifier', 'Option_EnemiesDifficultyHPMultiplier_Name', 'x'],
  ['enemiesDamageDoneModifier', 'Option_EnemiesDifficultyDamageDroneMultiplier_Name', 'x'], ['pointsToLevelUpCorporationsMultiplier', 'Option_PointsToLevelUpCorporationsMultiplier_Name', 'x'],
  ['corporationStartLevel', 'Option_ChooseCorporationLevel_Name', 'n'], ['playerStartProgressionLevel', 'Option_ChoosePlayerProgressionLevel_Name', 'n'],
  ['enemiesAmount', 'Option_EnemiesAmount_Name', 'Option_EnemiesAmount_'], ['baseAttackFrequency', 'Option_BaseAttackFrequency_Name', 'Option_BaseAttackFrequency_'],
  ['fireWaveFrequency', 'Option_FireWaveFrequency_Name', 'Option_FireWaveFrequency_'], ['deathPenalty', 'Option_DeathPenalty_Name', 'Option_DeathPenalty_'],
]
// Inverted options display "Yes" when the corresponding disabled flag is false.
const GAME_OPTIONS = [
  ['bDisableAllEnemies', 'Option_DisableAllEnemies_Name', false], ['bDisableBuildingCosts', 'Option_DisableBuildingCost_Name', true],
  ['bDisableBuildingStability', 'Option_DisableBuildingStability', true], ['bGodMode', 'Option_GodMode_Name', false],
  ['bDisableAllCraftingAndUnlocksCosts', 'Option_DisableCraftingAndUnlocksCost_Name', true], ['bPassiveEnemies', 'Option_PassiveEnemies_Name', false],
  ['bDisableBaseAttacks', 'Option_DisableBaseAttacks_Name', true], ['bInfiniteStamina', 'Option_InfiniteStamina_Name', false],
  ['bUnlockAllInventorySlots', 'Option_UnlockAllInventorySlots_Name', false], ['bDisablePowerRequirement', 'Option_DisablePowerRequirement_Name', true],
  ['bRandomizeEnemiesSpawn', 'Option_RandomizeEnemiesSpawnDifficulty_Name', false],
]

const GameSettingsForm = (() => {
  const { esc, t } = I18n
  const groups = ['survival', 'enemies', 'progression', 'world', 'options']
  const rank = group => groups.includes(group) ? groups.indexOf(group) : groups.length
  const settings = new Map(GAME_SETTINGS.map(([field, key, kind]) => [field, { key, kind }]))
  const options = new Map(GAME_OPTIONS.map(([field, key, inverted]) => [field, { key, inverted }]))
  const yesNo = value => I18n.gt(value ? 'UICommon/ButtonYes' : 'UICommon/ButtonNo')
  const shownToggle = (field, value) => options.get(field)?.inverted ? !value : !!value

  function label(field) {
    const info = settings.get(field) || options.get(field)
    return info ? I18n.gt('UICustomGame/' + info.key) : field
  }
  function valueText(field, value) {
    if (field.kind === 'toggle') return yesNo(shownToggle(field.key, value))
    if (field.kind === 'multiplier') return '× ' + I18n.nb(value)
    if (field.kind === 'choice') {
      const info = settings.get(field.key)
      const key = info && 'UICustomGame/' + info.kind + value
      return key && I18n.hasGame(key) ? I18n.gt(key) : String(value)
    }
    return typeof value === 'number' ? I18n.nb(value) : String(value ?? '')
  }

  return class GameSettingsForm {
    static label = label
    static valueText = valueText

    constructor(values, schema, prefix = 'cfg') {
      this.original = { ...values }
      this.draft = { ...values }
      this.schema = [...schema]
      this.prefix = prefix
      this.invalid = {}
    }

    differences() {
      return this.schema.filter(f => f.editable && this.original[f.key] !== this.draft[f.key])
        .map(field => ({ field, before: this.original[field.key], after: this.draft[field.key] }))
    }

    editableValues() {
      return Object.fromEntries(this.schema.filter(f => f.editable).map(f => [f.key, this.draft[f.key]]))
    }

    get hasErrors() { return Object.keys(this.invalid).length > 0 }

    fieldHtml(f) {
      const key = f.key, value = this.draft[key], id = esc(this.prefix + '-' + key), name = esc(label(key))
      const line = (control, cls = '', caption = `<label for="${id}">${name}</label>`) => `<div class="setting cfg-row ${cls}" data-key="${esc(key)}">${caption}${control}</div>`
      if (!f.editable || !['multiplier', 'choice', 'toggle'].includes(f.kind)) {
        return line(`<span class="field"><b class="cfg-fixed">${esc(valueText(f, value))}</b></span>`, 'fixed', `<span>${name}</span>`)
      }
      if (f.kind === 'multiplier') {
        const { min = 0.1, max = 5, step = 0.1 } = f
        return line(`<span class="field"><span aria-hidden="true">×</span><input id="${id}" type="number" inputmode="decimal" data-cfg="${esc(key)}" data-kind="multiplier" min="${min}" max="${max}" step="${step}" value="${esc(value)}" aria-describedby="${id}-hint"></span>
          <small class="cfg-hint" id="${id}-hint" hidden>${t('cfgRange', min, max, step)}</small>`)
      }
      if (f.kind === 'choice') {
        const values = [...(f.values || [])]
        if (!values.includes(value)) values.push(value)
        return line(`<select id="${id}" data-cfg="${esc(key)}" data-kind="choice">${values.map(v => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(valueText(f, v))}</option>`).join('')}</select>`)
      }
      const on = shownToggle(key, value)
      return line(`<span class="field"><span class="switch"><input type="checkbox" role="switch" id="${id}" data-cfg="${esc(key)}" data-kind="toggle" ${on ? 'checked' : ''}><i aria-hidden="true"></i></span><span class="sw-text" aria-hidden="true">${esc(yesNo(on))}</span></span>`)
    }

    html({ className = '', intro = '' } = {}) {
      const ordered = [...this.schema].sort((a, b) => rank(a.group) - rank(b.group))
      return `<div class="cfg-form ${className}">${intro ? `<p class="note">${intro}</p>` : ''}${ordered.map(f => this.fieldHtml(f)).join('')}${this.schema.some(f => !f.editable) ? `<p class="note">${t('cfgFixedNote')}</p>` : ''}</div>`
    }

    refresh(root) {
      const changed = new Set(this.differences().map(d => d.field.key))
      root.querySelectorAll('.cfg-row[data-key]').forEach(row => {
        const key = row.dataset.key, bad = !!this.invalid[key]
        row.classList.toggle('changed', changed.has(key))
        row.classList.toggle('invalid', bad)
        const hint = row.querySelector('.cfg-hint')
        if (hint) hint.hidden = !bad
        const input = row.querySelector('[data-cfg]')
        if (input) input.setAttribute('aria-invalid', String(bad))
      })
    }

    bind(root, onChange) {
      const update = event => {
        const input = event.target, key = input.dataset.cfg
        if (!key) return
        const field = this.schema.find(f => f.key === key && f.editable)
        if (!field) return
        if (field.kind === 'multiplier') {
          const { min = 0.1, max = 5, step = 0.1 } = field
          const value = input.value === '' ? NaN : Number(input.value)
          const steps = (value - min) / step
          if (Number.isFinite(value) && value >= min - 1e-9 && value <= max + 1e-9 && Math.abs(steps - Math.round(steps)) < 1e-6) {
            this.draft[key] = Math.round(value * 1e6) / 1e6
            delete this.invalid[key]
          } else this.invalid[key] = true
        } else if (field.kind === 'choice') this.draft[key] = input.value
        else if (field.kind === 'toggle') {
          this.draft[key] = shownToggle(key, input.checked)
          input.closest('.cfg-row').querySelector('.sw-text').textContent = yesNo(input.checked)
        }
        this.refresh(root)
        onChange()
      }
      root.addEventListener('input', update)
      root.addEventListener('change', update)
    }
  }
})()
