'use strict';
// Game settings of a world (FCrCustomGameSettings), as the official server management of the game reads and
// takes them (build 27247824): GetSessionCustomGameSettings gives
// {saveName, settings: {...21 fields..., bCustomGameSettingsApplied}, bHasMetadata, bIsIncompatible, bCustomGame};
// LoadCustomSessionSave takes the 21 fields as a JSON string, WITHOUT bCustomGameSettingsApplied (refused with it).
// This list is the only source of what is sent to the game: any other field, type or value is refused.

const MULTIPLIER = { kind: 'multiplier', min: 0.1, max: 5, step: 0.1 };
// Start levels: shown, not editable on an existing world (their effect after the creation is not established).
const LEVEL = { kind: 'level', editable: false };
const choice = (values) => ({ kind: 'choice', values });
const TOGGLE = { kind: 'toggle' };

const SCHEMA = [
  ['survivalStatsDepletionRate', 'survival', MULTIPLIER],
  ['enemiesHpModifier', 'enemies', MULTIPLIER],
  ['enemiesDamageDoneModifier', 'enemies', MULTIPLIER],
  ['enemiesAmount', 'enemies', choice(['Less', 'Normal', 'More'])],
  ['bDisableAllEnemies', 'enemies', TOGGLE],
  ['bPassiveEnemies', 'enemies', TOGGLE],
  ['bRandomizeEnemiesSpawn', 'enemies', TOGGLE],
  ['pointsToLevelUpCorporationsMultiplier', 'progression', MULTIPLIER],
  ['corporationStartLevel', 'progression', LEVEL],
  ['playerStartProgressionLevel', 'progression', LEVEL],
  ['baseAttackFrequency', 'world', choice(['Rarely', 'Normal', 'Often', 'OncePerUpgrade'])],
  ['bDisableBaseAttacks', 'world', TOGGLE],
  ['fireWaveFrequency', 'world', choice(['Rarely', 'Normal', 'Often'])],
  ['deathPenalty', 'survival', choice(['Casual', 'Normal', 'Hard'])],
  ['bInfiniteStamina', 'survival', TOGGLE],
  ['bGodMode', 'survival', TOGGLE],
  ['bDisableBuildingCosts', 'options', TOGGLE],
  ['bDisableBuildingStability', 'options', TOGGLE],
  ['bDisableAllCraftingAndUnlocksCosts', 'options', TOGGLE],
  ['bUnlockAllInventorySlots', 'options', TOGGLE],
  ['bDisablePowerRequirement', 'options', TOGGLE],
].map(([key, group, spec]) => ({ key, group, editable: true, ...spec }));
const KEYS = SCHEMA.map((s) => s.key);
const BY_KEY = new Map(SCHEMA.map((s) => [s.key, s]));

// Standard world, build 27247824. Compared with GetSessionCustomGameSettings and the standard save fixture.
const WORLD_DEFAULTS = {
  survivalStatsDepletionRate: 1, enemiesHpModifier: 1, enemiesDamageDoneModifier: 1,
  pointsToLevelUpCorporationsMultiplier: 1, corporationStartLevel: 1, playerStartProgressionLevel: 1,
  enemiesAmount: 'Normal', baseAttackFrequency: 'Normal', fireWaveFrequency: 'Normal', deathPenalty: 'Normal',
  bDisableAllEnemies: false, bDisableBuildingCosts: false, bDisableBuildingStability: false, bGodMode: false,
  bDisableAllCraftingAndUnlocksCosts: false, bPassiveEnemies: false, bDisableBaseAttacks: false,
  bInfiniteStamina: false, bUnlockAllInventorySlots: false, bDisablePowerRequirement: false, bRandomizeEnemiesSpawn: false,
};

class SettingsError extends Error { constructor(field) { super(`invalid game setting ${field}`); this.field = field; } }

const round1 = (v) => Math.round(v * 10) / 10;
function checkValue(spec, v) {
  if (spec.kind === 'multiplier') return typeof v === 'number' && Number.isFinite(v) && v >= spec.min - 1e-9 && v <= spec.max + 1e-9 && Math.abs(round1(v) - v) < 1e-9;
  if (spec.kind === 'level') return Number.isInteger(v) && v >= 0 && v <= 100;
  if (spec.kind === 'choice') return typeof v === 'string' && spec.values.includes(v);
  return typeof v === 'boolean';
}

/** The 21 settings of a world from what the game gives (any extra field dropped). Throws if one is missing or odd. */
function fromGame(settings) {
  if (!settings || typeof settings !== 'object') throw new SettingsError('settings');
  const out = {};
  for (const s of SCHEMA) {
    const v = settings[s.key];
    // What the game itself holds is kept as it is, as long as the type matches (a value outside our range stays).
    const typeOk = s.kind === 'multiplier' ? typeof v === 'number' && Number.isFinite(v)
      : s.kind === 'level' ? Number.isInteger(v) : s.kind === 'choice' ? typeof v === 'string' : typeof v === 'boolean';
    if (!typeOk) throw new SettingsError(s.key);
    out[s.key] = v;
  }
  return out;
}

/**
 * The settings to send: the current ones (fromGame), with the changes asked by the page.
 * changes: {key: value} of editable fields only. Throws SettingsError(field) at the first problem.
 * -> {settings, changed: [keys]}
 */
function merge(current, changes) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new SettingsError('settings');
  const next = { ...current };
  const changed = [];
  for (const [key, value] of Object.entries(changes)) {
    const spec = BY_KEY.get(key);
    if (!spec) throw new SettingsError(key);
    if (value === current[key]) continue;
    if (!spec.editable || !checkValue(spec, value)) throw new SettingsError(key);
    next[key] = spec.kind === 'multiplier' ? round1(value) : value;
    changed.push(key);
  }
  return { settings: next, changed };
}

/** JSON string for LoadCustomSessionSave: exactly the 21 fields, in the order of the schema. */
function toOverrides(settings) {
  const out = {};
  for (const k of KEYS) out[k] = settings[k];
  return JSON.stringify(out);
}

/** What the page receives: fields without internal details. */
const publicSchema = () => SCHEMA.map(({ key, group, kind, editable, values, min, max, step }) => ({
  key, group, kind, editable, ...(values ? { values: [...values] } : {}), ...(kind === 'multiplier' ? { min, max, step } : {}),
}));

const worldDefaults = () => ({ ...WORLD_DEFAULTS });
const newWorldValues = (settings) => merge(worldDefaults(), settings);

module.exports = { SCHEMA, KEYS, SettingsError, fromGame, merge, toOverrides, publicSchema, worldDefaults, newWorldValues };
