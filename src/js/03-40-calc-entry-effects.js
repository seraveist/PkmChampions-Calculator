import { AbilityById, ItemById, STAT_LABEL, battleAbilityContext, calcStats, effectiveBattleItem } from './01-core.js';
import { prepareDamageSide } from './02-damage-events.js';
import { displayName } from './02-engine.js';
import { autoEntryEffects, clampFallenAllies, deriveHpFlags, setAutoEntryEffects, setComboboxValue, state } from './03-10-calc-state.js';
import { ENTRY_EFFECTS, INTIMIDATE_BLOCKERS } from './03-20-calc-combobox.js';
import { syncSpikesLayerControl, updateRuinCheckboxes } from './03-60-calc-events.js';

/* Damage calculator derived state and automatic entry effects. */
let lastAutoEntry = emptyEntryMeta();

const manualAutoFieldOverrides = {
  ruinSword: null,
  ruinTablet: null,
  ruinBeads: null,
  ruinVessel: null,
};

const AUTO_ENTRY_FIELD_KEYS = ['weather', 'terrain'];
const autoEntryFieldState = {
  weather: { owner: null, base: 'none' },
  terrain: { owner: null, base: 'none' },
};

function defaultAutoFieldValue(fieldKey) {
  return fieldKey === 'weather' || fieldKey === 'terrain' ? 'none' : false;
}

function emptyEntryMeta() {
  return {
    logs: [],
    fields: {},
    rankDeltas: { atk: {}, def: {} },
    blocked: [],
  };
}

function cloneSideForCalc(side) {
  return deriveHpFlags({
    ...side,
    evs: { ...side.evs },
    ranks: { ...side.ranks },
    types: Array.isArray(side.types) ? [...side.types] : [],
    moves: Array.isArray(side.moves) ? [...side.moves] : [],
    moveHitCounts: [...(side.moveHitCounts || [null, null, null, null])],
    beatUpParty: [...(side.beatUpParty || [])],
    moveBpOverrides: Array.isArray(side.moveBpOverrides) ? [...side.moveBpOverrides] : [null, null, null, null],
    moveTypeOverrides: Array.isArray(side.moveTypeOverrides) ? [...side.moveTypeOverrides] : [null, null, null, null],
    moveCriticalOverrides: Array.isArray(side.moveCriticalOverrides) ? [...side.moveCriticalOverrides] : [false, false, false, false],
  });
}

function cloneFieldForCalc(field) {
  return { ...field, atkHelpingHand: field.gameType === 'Doubles' && !!field.atkHelpingHand };
}

function clampRank(value) {
  return Math.max(-6, Math.min(6, value));
}

function addRankDelta(meta, sideKey, stat, delta) {
  if (!delta) return;
  meta.rankDeltas[sideKey][stat] = (meta.rankDeltas[sideKey][stat] || 0) + delta;
}

function applyRankDelta(side, meta, sideKey, stat, delta) {
  const before = side.ranks[stat] || 0;
  const after = clampRank(before + delta);
  side.ranks[stat] = after;
  addRankDelta(meta, sideKey, stat, after - before);
  return after - before;
}

function sideEntryLabel(sideKey) {
  return sideKey === 'atk' ? '공격측' : '방어측';
}

function otherCalcSideKey(sideKey) {
  return sideKey === 'atk' ? 'def' : 'atk';
}

function entryFieldEffectForSide(sideKey, fieldKey) {
  const side = state[sideKey];
  const effect = side ? ENTRY_EFFECTS[side.ability] : null;
  const value = effect?.[fieldKey];
  return value ? { sideKey, value, label: effect.label } : null;
}

function setAppliedEntryField(fieldKey, value) {
  if (state.field[fieldKey] === value) return false;
  state.field[fieldKey] = value;
  return true;
}

function applyEntryFieldsFromSide(sideKey) {
  return updateEntryFieldSource(state, autoEntryFieldState, sideKey, otherCalcSideKey(sideKey), autoEntryEffects);
}

function updateEntryFieldSource(battle, sources, sideKey, otherKey, enabled) {
  let changed = false;
  for (const key of AUTO_ENTRY_FIELD_KEYS) {
    const tracked = sources[key];
    const value = ENTRY_EFFECTS[battle[sideKey]?.ability]?.[key];
    if (value) tracked.owner = sideKey;
    else if (tracked.owner === sideKey) {
      tracked.owner = ENTRY_EFFECTS[battle[otherKey]?.ability]?.[key] ? otherKey : null;
    } else continue;
    const next = enabled && tracked.owner ? ENTRY_EFFECTS[battle[tracked.owner].ability][key] : tracked.base;
    if (battle.field[key] !== next) {
      battle.field[key] = next;
      changed = true;
    }
  }
  return changed;
}

function mapEntryFieldSources(sources, first, second, mappedFirst, mappedSecond) {
  return Object.fromEntries(AUTO_ENTRY_FIELD_KEYS.map(key => {
    const { owner, base } = sources[key];
    return [key, { owner: owner === first ? mappedFirst : owner === second ? mappedSecond : null, base }];
  }));
}

function setManualCalcField(fieldKey, value) {
  if (!AUTO_ENTRY_FIELD_KEYS.includes(fieldKey)) return false;
  const nextValue = value || 'none';
  const tracked = autoEntryFieldState[fieldKey];
  tracked.owner = null;
  tracked.base = nextValue;
  return setAppliedEntryField(fieldKey, nextValue);
}

function setAutoEntryEffectsEnabled(enabled) {
  const nextEnabled = !!enabled;
  let changed = autoEntryEffects !== nextEnabled;
  setAutoEntryEffects(nextEnabled);
  for (const fieldKey of AUTO_ENTRY_FIELD_KEYS) {
    const tracked = autoEntryFieldState[fieldKey];
    const effect = tracked.owner ? entryFieldEffectForSide(tracked.owner, fieldKey) : null;
    const nextValue = nextEnabled && effect ? effect.value : tracked.base;
    changed = setAppliedEntryField(fieldKey, nextValue) || changed;
  }
  lastAutoEntry = emptyEntryMeta();
  return changed;
}

function swapAutoEntryFieldOwners() {
  for (const fieldKey of AUTO_ENTRY_FIELD_KEYS) {
    const tracked = autoEntryFieldState[fieldKey];
    if (tracked.owner) tracked.owner = otherCalcSideKey(tracked.owner);
  }
}

function resetAutoEntryFieldState() {
  for (const fieldKey of AUTO_ENTRY_FIELD_KEYS) {
    autoEntryFieldState[fieldKey].owner = null;
    autoEntryFieldState[fieldKey].base = state.field[fieldKey] || 'none';
  }
  applyEntryFieldsFromSide('atk');
  applyEntryFieldsFromSide('def');
}

function entryRankText(before, after) {
  return Object.entries(after).map(([stat,value]) => {
    const delta = value - (before[stat] || 0);
    return delta ? STAT_LABEL[stat] + ' ' + (delta > 0 ? '+' : '') + delta : '';
  }).filter(Boolean).join(' · ');
}

function appendActiveEntryFieldMeta(meta) {
  if (!autoEntryEffects) return;
  for (const fieldKey of AUTO_ENTRY_FIELD_KEYS) {
    const owner = autoEntryFieldState[fieldKey].owner;
    const effect = owner ? entryFieldEffectForSide(owner, fieldKey) : null;
    if (!effect || state.field[fieldKey] !== effect.value) continue;
    meta.fields[fieldKey] = effect;
    meta.logs.push(sideEntryLabel(owner) + ' ' + displayName(AbilityById[state[owner].ability]) + ' · ' + effect.label.replace(/^진입 시 /,''));
  }
}

function applyTraceEntry(side, other) {
  if (battleAbilityContext(side, other).atkAb !== 'trace' || side.item === 'abilityshield') return '';
  const copied = side.traceAbility || other.ability;
  if (!copied || copied === 'noability' || !AbilityById[copied] || AbilityById[copied].noTrace) return '';
  side.ability = copied;
  return copied;
}

function applyDerivedEntryRankEffects(calcState, meta) {
  for (const sideKey of ['atk', 'def']) {
    const side = calcState[sideKey];
    const otherKey = otherCalcSideKey(sideKey);
    const other = calcState[otherKey];
    const abilities = battleAbilityContext(side, other);
    const effect = ENTRY_EFFECTS[abilities.atkAb];
    if (!effect) continue;

    if (effect.selfBoost) {
      const before = { ...side.ranks };
      for (const [stat, n] of Object.entries(effect.selfBoost)) applyRankDelta(side, meta, sideKey, stat, n);
      const changes = entryRankText(before,side.ranks);
      if (changes) meta.logs.push(sideEntryLabel(sideKey)+' '+displayName(AbilityById[abilities.atkAb])+' · '+changes);
    }

    if (effect.opponentBoost) {
      const otherAb = abilities.defAb;
      const otherItem = effectiveBattleItem(other, otherAb);
      const blocksIntimidate = INTIMIDATE_BLOCKERS.includes(otherAb) && !['rattled', 'guarddog'].includes(otherAb);
      if (effect.blockable && (blocksIntimidate || otherAb === 'hypercutter' || otherItem === 'clearamulet')) {
        const blocker = otherItem === 'clearamulet' ? displayName(ItemById[otherItem]) : displayName(AbilityById[otherAb], otherAb);
        const log = `${sideEntryLabel(sideKey)} 위협 무효 (${blocker})`;
        meta.blocked.push(log);
        meta.logs.push(log);
      } else {
        const before = { ...other.ranks };
        for (const [stat, n] of Object.entries(effect.opponentBoost)) {
          const delta = otherAb === 'contrary' || otherAb === 'guarddog' ? -n : otherAb === 'simple' ? n * 2 : n;
          const applied = applyRankDelta(other, meta, otherKey, stat, delta);
          if (applied < 0 && otherAb === 'defiant') applyRankDelta(other, meta, otherKey, 'atk', 2);
          if (applied < 0 && otherAb === 'competitive') applyRankDelta(other, meta, otherKey, 'spa', 2);
          if (effect.blockable && otherAb === 'rattled') applyRankDelta(other, meta, otherKey, 'spe', 1);
        }
        const changes = entryRankText(before,other.ranks);
        if (changes) {
          const reaction = ['defiant','competitive','contrary','simple','guarddog','rattled'].includes(otherAb) ? displayName(AbilityById[otherAb])+' ' : '';
          meta.logs.push(sideEntryLabel(sideKey)+' 위협 · '+sideEntryLabel(otherKey)+' '+reaction+changes);
        }
      }
    }

    if (effect.download) {
      const otherStats = calcStats(other);
      const stat = otherStats.def < otherStats.spd ? 'atk' : 'spa';
      if (applyRankDelta(side, meta, sideKey, stat, 1) !== 0) {
        meta.logs.push(`${sideEntryLabel(sideKey)} 다운로드 · ${STAT_LABEL[stat]} +1`);
      }
    }
  }
}

function applyContinuousAbilityEffects(calcState, meta) {
  for (const sideKey of ['atk', 'def']) {
    const side = calcState[sideKey];
    const effect = ENTRY_EFFECTS[battleAbilityContext(side, calcState[otherCalcSideKey(sideKey)]).atkAb];
    if (!effect) continue;
    if (effect.ruin) {
      const RUIN_MAP = { spd: 'ruinBeads', atk: 'ruinTablet', def: 'ruinSword', spa: 'ruinVessel' };
      const fieldKey = RUIN_MAP[effect.ruin];
      if (fieldKey && !manualAutoFieldOverrides[fieldKey] && !calcState.field[fieldKey]) {
        calcState.field[fieldKey] = true;
        meta.fields[fieldKey] = { sideKey, value: true, label: effect.label };
        meta.logs.push(`${sideEntryLabel(sideKey)} ${effect.label.replace(': ',' · ')}`);
      }
    }
  }
}

function applyEntryEffectsToCalcState(calcState) {
  const meta = emptyEntryMeta();
  if (!autoEntryEffects) return meta;

  for (const key of ['atk', 'def']) {
    const copied = applyTraceEntry(calcState[key], calcState[otherCalcSideKey(key)]);
    if (!copied) continue;
    meta.logs.push(sideEntryLabel(key) + ' 트레이스 · ' + displayName(AbilityById[copied]));
    for (const fieldKey of AUTO_ENTRY_FIELD_KEYS) {
      const value = ENTRY_EFFECTS[copied]?.[fieldKey];
      if (value && calcState.field[fieldKey] === 'none') calcState.field[fieldKey] = value;
    }
  }
  appendActiveEntryFieldMeta(meta);
  applyDerivedEntryRankEffects(calcState, meta);
  applyContinuousAbilityEffects(calcState, meta);
  return meta;
}

function makeCalcState() {
  const calcState = {
    atk: cloneSideForCalc(state.atk),
    def: cloneSideForCalc(state.def),
    field: cloneFieldForCalc(state.field),
  };
  for (const side of [calcState.atk, calcState.def]) side.fallenAllies = clampFallenAllies(side.fallenAllies, calcState.field.gameType);
  calcState.input = { atk:state.atk, def:state.def, field:state.field };
  calcState.entryMeta = applyEntryEffectsToCalcState(calcState);
  for (const key of ['atk','def']) {
    const next = prepareDamageSide(calcState[key],calcState[otherCalcSideKey(key)],calcState.field);
    if (next !== calcState[key]) calcState.entryMeta.logs.push(sideEntryLabel(key)+' '+next.stateEvents.at(-1));
    calcState[key] = next;
  }
  return calcState;
}

function activeAutoFieldBase(fieldKey) {
  const prev = state.field[fieldKey] ?? defaultAutoFieldValue(fieldKey);
  if (lastAutoEntry.fields?.[fieldKey]) return { active: true, prev };
  return { active: false, prev };
}

function markManualAutoFieldOverride(fieldKey) {
  if (!(fieldKey in manualAutoFieldOverrides) || manualAutoFieldOverrides[fieldKey]) return;
  const auto = activeAutoFieldBase(fieldKey);
  if (auto.active) manualAutoFieldOverrides[fieldKey] = { prev: auto.prev };
}

function resetManualAutoFieldOverrides() {
  let changed = false;
  for (const fieldKey of Object.keys(manualAutoFieldOverrides)) {
    const override = manualAutoFieldOverrides[fieldKey];
    if (!override) continue;
    const nextValue = override.prev ?? defaultAutoFieldValue(fieldKey);
    if (state.field[fieldKey] !== nextValue) {
      state.field[fieldKey] = nextValue;
      changed = true;
    }
    manualAutoFieldOverrides[fieldKey] = null;
  }
  return changed;
}

function syncFieldControls(fieldState = null) {
  const f = fieldState || makeCalcState().field;
  document.querySelectorAll('[data-power-field]').forEach(input => { input.checked = !!f[input.dataset.powerField]; });
  document.querySelectorAll('[data-power-choice]').forEach(input => { input.value = f[input.dataset.powerChoice] || 'auto'; });
  const setChecked = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.checked = !!value;
  };
  setComboboxValue('weather', f.weather, 'weather');
  setComboboxValue('terrain', f.terrain, 'terrain');
  setComboboxValue('gameType', f.gameType || state.field.gameType, 'gameType');
  setChecked('defReflect', f.defReflect);
  setChecked('defLightScreen', f.defLightScreen);
  const hand = document.getElementById('atkHelpingHand');
  if (hand) {
    hand.disabled = f.gameType !== 'Doubles';
    hand.checked = !hand.disabled && !!f.atkHelpingHand;
  }
  setChecked('defStealthRock', f.defStealthRock);
  setChecked('defSpikes', f.defSpikesLayers > 0);
  setComboboxValue('defSpikesLayers', String(Math.max(1, f.defSpikesLayers || 1)), 'spikesLayers');
  if (typeof syncSpikesLayerControl === 'function') syncSpikesLayerControl(f.defSpikesLayers > 0);
  setChecked('autoEntry', autoEntryEffects);
  setChecked('gravity', f.isGravity);
  if (typeof updateRuinCheckboxes === 'function') updateRuinCheckboxes(f);
}

function formatRankValue(value) {
  return value > 0 ? `+${value}` : `${value}`;
}

/* ════════════════════════════════════════════════════════════
   결과 렌더링
   ════════════════════════════════════════════════════════════ */

// Assignment stays in the module that owns the live binding.
function setLastAutoEntry(value) { lastAutoEntry = value; return value; }

export { updateEntryFieldSource, mapEntryFieldSources, lastAutoEntry, manualAutoFieldOverrides, AUTO_ENTRY_FIELD_KEYS, autoEntryFieldState, defaultAutoFieldValue, emptyEntryMeta, cloneSideForCalc, cloneFieldForCalc, clampRank, addRankDelta, applyRankDelta, sideEntryLabel, otherCalcSideKey, entryFieldEffectForSide, setAppliedEntryField, applyEntryFieldsFromSide, setManualCalcField, setAutoEntryEffectsEnabled, swapAutoEntryFieldOwners, resetAutoEntryFieldState, appendActiveEntryFieldMeta, applyDerivedEntryRankEffects, applyContinuousAbilityEffects, applyEntryEffectsToCalcState, makeCalcState, activeAutoFieldBase, markManualAutoFieldOverride, resetManualAutoFieldOverrides, syncFieldControls, formatRankValue, setLastAutoEntry };
