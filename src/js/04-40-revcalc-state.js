import { moveSearchTerms, AbilityById, ITEMS, MOVES, MoveById, PokemonById, calcStats, escapeHTML, mvName, toId } from './01-core.js';
import { RotomUI } from './01-10-rotom-ui.js';
import { calculateDamage, effectiveSpeed } from './02-engine.js';
import { makeFieldState, makeSideState } from './03-10-calc-state.js';
import { rcBuildOpponentState } from './04-42-revcalc-candidates.js';
import { rcMovePriority } from './04-42-revcalc-exchange.js';

/* Reverse calculator state, field, move picker, item, ability, and speed helpers. */
function rcDefaultField() {
  return makeFieldState();
}

const revCalcState = {
  my: makeSideState(),
  opp: {
    pokemonIdx: '',
    ranks: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    status: 'none',
  },
  myMove: '',
  myMoveSet: ['', '', '', ''],
  myMoveBp: '',         // 빈 문자열 = move data의 default 사용
  observedTheirPct: '',
  oppMove: '',
  oppMoveBp: '',
  knownOppMoves: ['', '', '', ''],
  oppItemKnown: 'unknown',
  predictedOppMove: '',
  nextMyMove: '',
  selectedResultIndex: 0,
  openResultIndexes: [],
  nextRankOpen: false,
  nextMyRanks: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
  nextOppRanks: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
  observedMyHp: '',
  observationTiming: 'end',
  oppStartHpPct: 100,
  oppAbilityKnown: 'unknown',
  observedMoveOptions: { my: {}, opp: {} },
  turnOrder: 'unknown',
  field: rcDefaultField(),
  observedFields: {
    dealt: { defReflect: false, defLightScreen: false, isCritical: false },
    received: { defReflect: false, defLightScreen: false, isCritical: false },
  },
  // 미관측 도구는 현재 기술과 포켓몬에 맞춰 자동으로 구성한다.
  itemCandidates: [],
  itemCandidatesOpen: false,
  results: null,
  analyzing: false,
  analysisRunId: 0,
};

function rcAnalysisField() {
  return {
    ...rcDefaultField(),
    ...revCalcState.field,
    weather: revCalcState.field.weather || 'none',
    terrain: revCalcState.field.terrain || 'none',
    isCritical: !!revCalcState.field.isCritical,
    defReflect: !!revCalcState.field.defReflect,
    defLightScreen: !!revCalcState.field.defLightScreen,
  };
}

function rcActiveFieldSummary(field) {
  const parts = [];
  if (field.weather && field.weather !== 'none') parts.push(`weather=${field.weather}`);
  if (field.terrain && field.terrain !== 'none') parts.push(`terrain=${field.terrain}`);
  if (field.trickRoom) parts.push('trickroom');
  if (field.isGravity) parts.push('gravity');
  if (field.isCritical) parts.push('critical');
  if (field.defReflect) parts.push('reflect');
  if (field.defLightScreen) parts.push('lightscreen');
  return parts.join(',') || 'none';
}

// Opponent inference policy; manual Pokemon editors retain the complete nature list.
const RC_NATURE_IDS = ['adamant','jolly','impish','careful','modest','timid','bold','calm','naive','brave'];
const RC_MOVESET_SIZE = 4;
const RC_MOVE_COLLATOR = typeof Intl !== 'undefined'
  ? new Intl.Collator('ko-KR', { sensitivity: 'base', numeric: true })
  : null;

function rcSortMovesByName(moves) {
  return [...moves].sort((a, b) => {
    const byKo = RC_MOVE_COLLATOR
      ? RC_MOVE_COLLATOR.compare(mvName(a), mvName(b))
      : mvName(a).localeCompare(mvName(b));
    if (byKo) return byKo;
    return a.id.localeCompare(b.id);
  });
}

function rcMoveSearchTokens(m) {
  return [mvName(m), ...moveSearchTerms(m)]
    .map(v => String(v || '').trim().toLowerCase())
    .filter(Boolean);
}

const RC_OBSERVED_ACTIONS = [
  { id: '@skipped', koName: '미행동' },
  { id: '@switched', koName: '앞선 기술 뒤 교체로 대면 종료' },
];

function rcIsObservedPicker(target) {
  return target === 'myMove' || target === 'oppMove';
}

function rcObservedPickerValue(target) {
  const role = target === 'myMove' ? 'my' : 'opp';
  const action = revCalcState.observedMoveOptions?.[role]?.actionResult;
  return RC_OBSERVED_ACTIONS.find(option => option.id === '@' + action)?.id || revCalcState[target] || '';
}

function rcMoveNoneOption() {
  return { id: '', name: 'None', koName: '없음', cat: '', type: '', bp: '' };
}

function rcMoveMatchesQuery(m, query, mode = 'contains') {
  const raw = String(query || '').trim().toLowerCase();
  if (!raw) return true;
  const idQuery = toId(raw);
  return rcMoveSearchTokens(m).some(token => {
    const idToken = toId(token);
    if (mode === 'prefix') {
      return token.startsWith(raw) || (!!idQuery && idToken.startsWith(idQuery));
    }
    return token.includes(raw) || (!!idQuery && idToken.includes(idQuery));
  });
}

function rcFilterMovePool(pool, query) {
  const raw = String(query || '').trim();
  if (!raw) return pool.slice(0, 40);
  const prefixMatches = pool.filter(m => rcMoveMatchesQuery(m, raw, 'prefix'));
  const matches = prefixMatches.length ? prefixMatches : pool.filter(m => rcMoveMatchesQuery(m, raw, 'contains'));
  return matches.slice(0, 40);
}

function rcFindMoveByTypedName(raw, pool) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (toId(text) === 'none' || text === '없음') return '';
  const id = toId(text);
  const lowerText = text.toLowerCase();
  const exact = pool.find(m => {
    const tokens = rcMoveSearchTokens(m);
    return tokens.includes(lowerText) || (!!id && (m.id === id || toId(m.name) === id || toId(mvName(m)) === id));
  });
  if (exact) return exact.id;
  return undefined;
}

function rcBestMoveForTypedName(raw, pool) {
  const exact = rcFindMoveByTypedName(raw, pool);
  if (exact !== undefined) return exact;
  const matches = rcFilterMovePool(pool, raw);
  return matches[0]?.id;
}

function rcMoveLabel(moveId) {
  return MoveById[moveId] ? mvName(MoveById[moveId]) : RC_OBSERVED_ACTIONS.find(option => option.id === moveId)?.koName || '';
}

function rcMoveSet() {
  if (!Array.isArray(revCalcState.myMoveSet)) revCalcState.myMoveSet = ['', '', '', ''];
  while (revCalcState.myMoveSet.length < RC_MOVESET_SIZE) revCalcState.myMoveSet.push('');
  if (revCalcState.myMoveSet.length > RC_MOVESET_SIZE) revCalcState.myMoveSet = revCalcState.myMoveSet.slice(0, RC_MOVESET_SIZE);
  return revCalcState.myMoveSet;
}

function rcEnsureMoveInSet(moveId) {
  if (!moveId) return;
  const moves = rcMoveSet();
  if (moves.includes(moveId)) return;
  const empty = moves.findIndex(id => !id);
  moves[empty >= 0 ? empty : 0] = moveId;
}

function rcVisibleMoveSet() {
  const moves = rcMoveSet().filter(id => MoveById[id] && MoveById[id].cat !== 'Status');
  if (revCalcState.myMove && MoveById[revCalcState.myMove]?.cat !== 'Status' && !moves.includes(revCalcState.myMove)) {
    moves.unshift(revCalcState.myMove);
  }
  return moves.slice(0, RC_MOVESET_SIZE);
}

function rcKnownOpponentMoves() {
  return [...new Set([revCalcState.oppMove, ...(revCalcState.knownOppMoves || [])].filter(id => MoveById[id]))].slice(0, 4);
}

function rcForecastKey() {
  return JSON.stringify([[...new Set(rcVisibleMoveSet())], rcKnownOpponentMoves(), revCalcState.predictedOppMove || revCalcState.oppMove, revCalcState.nextMyMove || revCalcState.myMove, rcNextMyRanks(), rcNextOpponentRanks()]);
}

function rcLearnableMovesForPokemon(p, includeStatus = false) {
  const pool = p?.ls?.length > 0
    ? MOVES.filter(m => p.ls.includes(m.id))
    : MOVES;
  return rcSortMovesByName(pool.filter(m => includeStatus || m.cat !== 'Status'));
}

function rcMoveOptionLabel(m) {
  if (!m?.id) return m?.koName || '없음';
  return mvName(m);
}

function rcRenderSimpleMoveOption(option, currentId) {
  const id = option?.id || '';
  const selected = String(id) === String(currentId || '');
  const optionClass = ['combobox-option', 'ui-option', 'rc-move-simple-option', selected ? 'selected' : '']
    .filter(Boolean)
    .join(' ');
  return `<div class="${optionClass}" data-id="${escapeHTML(id)}" role="option" aria-selected="${selected ? 'true' : 'false'}"><b>${escapeHTML(rcMoveOptionLabel(option))}</b></div>`;
}

function rcObservedMyMoveIds() {
  const ids = rcMoveSet().filter(id => MoveById[id]);
  return ids.filter((id, idx, arr) => arr.indexOf(id) === idx);
}

function rcNormalizeObservedMyMove() {
  const ids = rcObservedMyMoveIds();
  if (revCalcState.nextMyMove && !ids.includes(revCalcState.nextMyMove)) revCalcState.nextMyMove = '';
  if (revCalcState.predictedOppMove && !rcKnownOpponentMoves().includes(revCalcState.predictedOppMove)) revCalcState.predictedOppMove = revCalcState.oppMove || '';
  if (revCalcState.myMove && !ids.includes(revCalcState.myMove)) {
    rcSetMovePickerValue('myMove', '');
  }
}

function rcMovePoolForPicker(target) {
  const myP = PokemonById[revCalcState.my.pokemonIdx];
  const oppP = PokemonById[revCalcState.opp.pokemonIdx];
  if (target === 'moveslot') return rcLearnableMovesForPokemon(myP, true);
  if (target === 'oppMove') return [...RC_OBSERVED_ACTIONS, ...rcLearnableMovesForPokemon(oppP, true)];
  if (target === 'knownOppMove') return rcLearnableMovesForPokemon(oppP, true);
  if (target === 'predictedOppMove') return rcKnownOpponentMoves().map(id => MoveById[id]);
  if (target === 'nextMyMove') return rcObservedMyMoveIds().map(id => MoveById[id]);
  if (target === 'myMove') return [...RC_OBSERVED_ACTIONS, ...rcObservedMyMoveIds().map(id => MoveById[id])];
  return MOVES;
}

function rcRenderMoveCombobox(target, value, options = {}) {
  const slotAttr = Number.isInteger(options.slot) ? ` data-rc-move-slot="${options.slot}"` : '';
  const compactClass = options.compact ? ' compact' : '';
  if (rcIsObservedPicker(target)) value = rcObservedPickerValue(target);
  const placeholder = options.placeholder || (rcIsObservedPicker(target) ? '미관측' : '기술 선택');
  const sideLabel = target === 'myMove' || target === 'moveslot' ? '내' : '상대';
  const fieldLabel = Number.isInteger(options.slot) ? `${sideLabel} 기술 ${options.slot + 1}` : `${sideLabel} 공격 사용 기술`;
  return `
    <div class="combobox rc-move-combobox tool-move-combobox${compactClass}">
      <button type="button" class="ui-button ui-select-trigger ui-field-trigger cb-trigger cb-input rc-move-input tool-move-input" data-rc-move-picker="${target}"${slotAttr} value="${escapeHTML(rcMoveLabel(value))}" aria-label="${fieldLabel}: ${escapeHTML(rcMoveLabel(value) || placeholder)}"><span class="ui-select-content picker-label">${escapeHTML(rcMoveLabel(value) || placeholder)}</span>${RotomUI.icon('chevron')}</button>
      <div class="combobox-options"></div>
    </div>
  `;
}

function rcSetMovePickerValue(target, id, slot = null) {
  const moveId = id && MoveById[id] ? id : '';
  if (target === 'knownOppMove') {
    const index = Number(slot);
    if (Number.isInteger(index) && index >= 0 && index < RC_MOVESET_SIZE) {
      revCalcState.knownOppMoves ||= ['', '', '', ''];
      revCalcState.knownOppMoves[index] = moveId;
    }
    return;
  }
  if (target === 'moveslot') {
    const idx = parseInt(slot, 10);
    if (Number.isInteger(idx) && idx >= 0 && idx < RC_MOVESET_SIZE) {
      rcMoveSet()[idx] = moveId;
      rcNormalizeObservedMyMove();
    }
    return;
  }
  if (rcIsObservedPicker(target)) {
    const special = RC_OBSERVED_ACTIONS.find(option => option.id === id);
    if (rcObservedPickerValue(target) === (special?.id || moveId)) return;
    const role = target === 'myMove' ? 'my' : 'opp';
    const options = revCalcState.observedMoveOptions[role];
    if (options.actionResult === 'switched' || special?.id === '@switched') {
      revCalcState.observedTheirPct = '';
      revCalcState.observedMyHp = '';
    }
    for (const key of ['actionResult', 'hitCount', 'fickleBeamMode', 'timesAttacked', 'stockpileCount', 'moveType']) delete options[key];
    if (special) options.actionResult = special.id.slice(1);
    revCalcState[target] = moveId;
    revCalcState[role + 'MoveBp'] = '';
    revCalcState.observedFields[role === 'my' ? 'dealt' : 'received'].isCritical = false;
    if (role === 'opp') {
      revCalcState.predictedOppMove = moveId;
      rcResetItemCandidatesForOpponent();
    }
    return;
  }
  if (target === 'predictedOppMove') {
    revCalcState.predictedOppMove = moveId;
  }
  if (target === 'nextMyMove') revCalcState.nextMyMove = moveId;
}

function rcTypeBoostItemIdsForTypes(types = []) {
  const wanted = new Set(types || []);
  return ITEMS
    .filter(item => item.typeBoostType && wanted.has(item.typeBoostType))
    .map(item => item.id);
}

const RC_ITEM_CANDIDATE_EXTRA_IDS = new Set([
  'leftovers',
  'normalgem',
]);

const RC_ITEM_CANDIDATE_EXCLUDED_IDS = new Set([
  'brightpowder',
  'cherishball',
  'focusband',
  'focussash',
  'kingsrock',
  'mentalherb',
  'quickclaw',
  'whiteherb',
]);

function rcItemAffectsObservedNumbers(item) {
  if (!item?.id) return false;
  if (RC_ITEM_CANDIDATE_EXCLUDED_IDS.has(item.id)) return false;
  if (RC_ITEM_CANDIDATE_EXTRA_IDS.has(item.id)) return true;
  return !!(
    item.typeBoostType ||
    item.powerBoostKind ||
    item.attackStatBoost ||
    item.defenseStatBoost ||
    item.finalDamageBoost ||
    item.speciesTypeBoost ||
    item.speedStatBoost ||
    item.residualRecovery ||
    item.hpRecovery ||
    item.resistBerryType ||
    item.multiHitModifier ||
    item.groundImmunity ||
    item.grounded !== undefined ||
    item.ignoresWeatherDamageModifiers ||
    item.paradoxActivation
  );
}

function rcItemCandidateMasterList() {
  return ITEMS
    .filter(item => !item.ms && rcItemAffectsObservedNumbers(item))
    .filter((item, idx, arr) => arr.findIndex(other => other.id === item.id) === idx);
}

function rcSanitizeItemCandidateIds(ids = []) {
  const allowed = new Set(rcItemCandidateMasterList().map(item => item.id));
  return ids
    .filter(id => !id || allowed.has(id))
    .filter((id, idx, arr) => arr.indexOf(id) === idx);
}

function rcDefaultItemCandidatesForOpponent() {
  const oppP = PokemonById[revCalcState.opp.pokemonIdx];
  const outgoing = MoveById[revCalcState.oppMove], incoming = MoveById[revCalcState.myMove];
  const types = outgoing ? [outgoing.type] : oppP?.types || [];
  const ids = ['', 'choicescarf', ...rcTypeBoostItemIdsForTypes(types)];
  if (outgoing && outgoing.cat !== 'Status') ids.push('lifeorb', 'expertbelt', outgoing.cat === 'Physical' ? 'choiceband' : 'choicespecs', ...(outgoing.type === 'Normal' ? ['normalgem'] : []));
  if (incoming && incoming.cat !== 'Status') {
    ids.push('leftovers', 'sitrusberry');
    if (incoming.cat === 'Special') ids.push('assaultvest');
    if (oppP?.nfe) ids.push('eviolite');
    ids.push(...ITEMS.filter(item => item.resistBerryType === incoming.type).map(item => item.id));
  }
  return rcSanitizeItemCandidateIds(ids);
}

function rcResetItemCandidatesForOpponent() {
  if (revCalcState.oppItemKnown !== 'unknown') {
    revCalcState.itemCandidates = [];
    return;
  }
  revCalcState.itemCandidates = rcDefaultItemCandidatesForOpponent();
}

function rcKnownOpponentItem() {
  if (revCalcState.oppItemKnown === undefined || revCalcState.oppItemKnown === 'unknown') return null;
  return revCalcState.oppItemKnown || '';
}

function rcActiveItemCandidates() {
  const known = rcKnownOpponentItem();
  if (known !== null) return [known];
  const candidates = rcDefaultItemCandidatesForOpponent();
  const normalized = rcSanitizeItemCandidateIds(candidates);
  return normalized.includes('') ? normalized : ['', ...normalized];
}

function rcItemCandidateCountLabel(candidates = rcActiveItemCandidates()) {
  const ids = candidates || [];
  const visibleCount = ids.filter(Boolean).length;
  return ids.includes('') ? `${visibleCount}개 + 없음` : `${visibleCount}개`;
}

function rcObservedField(kind) {
  const sideField = revCalcState.observedFields?.[kind] || {};
  return {
    ...rcAnalysisField(),
    defReflect: !!sideField.defReflect,
    defLightScreen: !!sideField.defLightScreen,
    isCritical: !!sideField.isCritical,
  };
}

function rcDefaultOpponentAbility(oppP) {
  return toId(oppP?.ab && (oppP.ab['0'] || oppP.ab['H']) || '');
}

function rcPokemonAbilityIds(oppP) {
  const ids = Object.values(oppP?.ab || {}).map(abN => toId(abN)).filter(Boolean);
  return ids.filter((id, idx, arr) => arr.indexOf(id) === idx);
}

function rcDamageSignature(result) {
  if (!result) return 'none';
  return JSON.stringify({
    damages: result.damages || [],
    effectiveness: result.effectiveness,
    moveType: result.moveType,
    bp: result.bp,
  });
}

function rcAbilityAffectsObservedDamage(oppP, abilityId, role, move, field) {
  if (!abilityId || !move || move.cat === 'Status') return false;
  const evs = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
  const withAbility = rcBuildOpponentState(oppP, { evs, nature: 'hardy', item: '', ability: abilityId });
  const withoutAbility = rcBuildOpponentState(oppP, { evs, nature: 'hardy', item: '', ability: '' });
  const resultWith = role === 'atk'
    ? calculateDamage(withAbility, revCalcState.my, move, field)
    : calculateDamage(revCalcState.my, withAbility, move, field);
  const resultWithout = role === 'atk'
    ? calculateDamage(withoutAbility, revCalcState.my, move, field)
    : calculateDamage(revCalcState.my, withoutAbility, move, field);
  return rcDamageSignature(resultWith) !== rcDamageSignature(resultWithout);
}

function rcOpponentAbilityCandidates(oppP, observations = []) {
  const obsList = Array.isArray(observations)
    ? observations.filter(obs => obs?.role && obs?.move)
    : [];
  const defaultId = rcDefaultOpponentAbility(oppP);
  const byId = new Map([[defaultId || '', { id: defaultId || '', impact: false }]]);
  for (const id of rcPokemonAbilityIds(oppP)) {
    if (!id) continue;
    const impact = obsList.some(obs => rcAbilityAffectsObservedDamage(oppP, id, obs.role, obs.move, obs.field))
      || (revCalcState.turnOrder !== 'unknown' && !!(AbilityById[id]?.speedStatBoosts || AbilityById[id]?.paradoxBoost || AbilityById[id]?.suppressesWeather));
    if (id === defaultId) {
      byId.get(defaultId || '').impact = impact;
    } else {
      byId.set(id, { id, impact });
    }
  }
  return [...byId.values()];
}

function rcMatchingRemainingPct(rolls, observedPct, defenderHp) {
  let matches = 0;
  for (const d of rolls) {
    if (d < 0) continue;
    const remaining = Math.max(0, defenderHp - d);
    const remainingPct = Math.floor(remaining / defenderHp * 100);
    if (remainingPct === observedPct) matches++;
  }
  return matches;
}

function rcMatchingRemainingHp(rolls, observedHp, startingHp) {
  let matches = 0;
  for (const d of rolls) {
    if (d < 0) continue;
    const remaining = Math.max(0, startingHp - d);
    if (remaining === observedHp) matches++;
  }
  return matches;
}

function rcCurrentHpValue(side) {
  const stats = calcStats(side);
  const rawPct = Number(side.hpPct ?? 1);
  const hpPct = Number.isFinite(rawPct) ? Math.max(0.01, Math.min(1, rawPct > 1 ? rawPct / 100 : rawPct)) : 1;
  return Math.max(1, Math.floor(stats.hp * hpPct));
}

function rcStageModifiedStat(value, stage) {
  const rank = Math.max(-6, Math.min(6, parseInt(stage, 10) || 0));
  if (rank >= 0) return Math.floor(value * (2 + rank) / 2);
  return Math.floor(value * 2 / (2 - rank));
}

function rcNextOpponentRanks() {
  if (!revCalcState.nextOppRanks) revCalcState.nextOppRanks = { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
  for (const stat of ['atk','def','spa','spd','spe']) {
    revCalcState.nextOppRanks[stat] = Math.max(-6, Math.min(6, parseInt(revCalcState.nextOppRanks[stat], 10) || 0));
  }
  return revCalcState.nextOppRanks;
}

function rcNextMyRanks() {
  if (!revCalcState.nextMyRanks) revCalcState.nextMyRanks = { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
  for (const stat of ['atk','def','spa','spd','spe']) {
    revCalcState.nextMyRanks[stat] = Math.max(-6, Math.min(6, parseInt(revCalcState.nextMyRanks[stat], 10) || 0));
  }
  return revCalcState.nextMyRanks;
}

function rcBuildMyNextState() {
  return {
    ...revCalcState.my,
    evs: { ...(revCalcState.my.evs || {}) },
    ranks: { ...rcNextMyRanks() },
  };
}

function rcSpeedWithMods(baseSpeed, rank, item, status) {
  let speed = rcStageModifiedStat(baseSpeed, rank);
  if (item === 'choicescarf') speed = Math.floor(speed * 1.5);
  if (status === 'Paralysis') speed = Math.floor(speed * 0.5);
  return Math.max(1, speed);
}

function rcMySpeedValue() {
  return effectiveSpeed(revCalcState.my, rcAnalysisField());
}

function rcOpponentSpeedValue(oppP, nature, item, speEv, ability, field = rcAnalysisField()) {
  const oppState = rcBuildOpponentState(oppP, {
    evs: { spe: speEv },
    nature,
    item,
    ...(ability !== undefined ? { ability } : {}),
  });
  return effectiveSpeed(oppState, field, revCalcState.my);
}

function rcSpeedCandidateInfo(oppP, nature, item, field = rcAnalysisField(), ability) {
  const rawOrder = revCalcState.turnOrder || 'unknown';
  const myPriority = revCalcState.myMove ? rcMovePriority(revCalcState.my, MoveById[revCalcState.myMove], field) : null;
  const oppPriority = revCalcState.oppMove ? rcMovePriority(rcBuildOpponentState(oppP, { ability, item }), MoveById[revCalcState.oppMove], field) : null;
  const interrupted = ['my','opp'].some(role => ['skipped','switched'].includes(revCalcState.observedMoveOptions?.[role]?.actionResult));
  const priorityUnknown = interrupted || myPriority == null || oppPriority == null || myPriority !== oppPriority;
  const order = !priorityUnknown && (rawOrder === 'opp-first' || rawOrder === 'my-first') ? rawOrder : 'unknown';
  const mySpeed = effectiveSpeed(revCalcState.my, field, rcBuildOpponentState(oppP, { ability, item }));
  if (order === 'unknown') {
    return {
      active: false,
      valid: true,
      speEv: 0,
      speMin: 0,
      speMax: 32,
      mySpeed,
      oppSpeed: rcOpponentSpeedValue(oppP, nature, item, 0, ability, field),
      label: priorityUnknown && rawOrder !== 'unknown' ? '우선도 확인 필요 · 속도 미확인' : '속도 조건 없음',
    };
  }

  const ok = [];
  for (let speEv = 0; speEv <= 32; speEv++) {
    const oppSpeed = rcOpponentSpeedValue(oppP, nature, item, speEv, ability, field);
    let matches = false;
    if (order === 'opp-first') {
      matches = field.trickRoom ? oppSpeed <= mySpeed : oppSpeed >= mySpeed;
    } else if (order === 'my-first') {
      matches = field.trickRoom ? oppSpeed >= mySpeed : oppSpeed <= mySpeed;
    }
    if (matches) ok.push({ speEv, oppSpeed });
  }

  if (!ok.length) {
    return { active: true, valid: false, speEv: 33, speMin: null, speMax: null, mySpeed, oppSpeed: null, label: '속도 조건 불일치' };
  }

  const chosen = ok[0];
  return {
    active: true,
    valid: true,
    speEv: chosen.speEv,
    speMin: ok[0].speEv,
    speMax: ok[ok.length - 1].speEv,
    mySpeed,
    oppSpeed: chosen.oppSpeed,
    label: chosen.oppSpeed === mySpeed ? '동속 가능' : item === 'choicescarf' ? '구애스카프 속도 조건 충족' : '속도 조건 충족',
  };
}

export { rcIsObservedPicker, rcObservedPickerValue, rcDefaultField, revCalcState, rcAnalysisField, rcActiveFieldSummary, RC_NATURE_IDS, RC_MOVESET_SIZE, RC_MOVE_COLLATOR, rcSortMovesByName, rcMoveSearchTokens, rcMoveNoneOption, rcMoveMatchesQuery, rcFilterMovePool, rcFindMoveByTypedName, rcBestMoveForTypedName, rcMoveLabel, rcMoveSet, rcEnsureMoveInSet, rcVisibleMoveSet, rcKnownOpponentMoves, rcForecastKey, rcLearnableMovesForPokemon, rcMoveOptionLabel, rcRenderSimpleMoveOption, rcObservedMyMoveIds, rcNormalizeObservedMyMove, rcMovePoolForPicker, rcRenderMoveCombobox, rcSetMovePickerValue, rcTypeBoostItemIdsForTypes, RC_ITEM_CANDIDATE_EXTRA_IDS, RC_ITEM_CANDIDATE_EXCLUDED_IDS, rcItemAffectsObservedNumbers, rcItemCandidateMasterList, rcSanitizeItemCandidateIds, rcDefaultItemCandidatesForOpponent, rcResetItemCandidatesForOpponent, rcKnownOpponentItem, rcActiveItemCandidates, rcItemCandidateCountLabel, rcObservedField, rcDefaultOpponentAbility, rcPokemonAbilityIds, rcDamageSignature, rcAbilityAffectsObservedDamage, rcOpponentAbilityCandidates, rcMatchingRemainingPct, rcMatchingRemainingHp, rcCurrentHpValue, rcStageModifiedStat, rcNextOpponentRanks, rcNextMyRanks, rcBuildMyNextState, rcSpeedWithMods, rcMySpeedValue, rcOpponentSpeedValue, rcSpeedCandidateInfo };
