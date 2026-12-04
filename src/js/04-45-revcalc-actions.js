import { confirmUiReplacement } from './01-18-confirm.js';
import { toolStatApplyPointValue, toolStatApplyRankDelta, toolStatNormalizePointInputValue, toolStatShouldCommitPointInput } from './01-20-html-structure.js';
import { validMoveHitCount, AbilityById, ItemById, MoveById, NATURE_BY_ID, calcMaxHp, PokemonById, abName, itName } from './01-core.js';
import { setCalcMoveSlot } from './03-09-move-slots.js';
import { makeCalcState, resetAutoEntryFieldState, resetManualAutoFieldOverrides, setAutoEntryEffectsEnabled } from './03-40-calc-entry-effects.js';
import { battleHp } from './02-hit-state.js';
import { calcNatureLabel, cloneCalcValue, normalizeManualBp, normalizeMoveType, makeSideState, setSideCurrentHp, state } from './03-10-calc-state.js';
import { calcAbilityOptionDataForPokemon, calcItemOptionData, calcNatureOptionData } from './03-20-calc-combobox.js';
import { renderSide } from './03-30-calc-side-render.js';
import { triggerCalc } from './03-50-calc-results.js';
import { RC_MOVESET_SIZE, rcDefaultField, rcEnsureMoveInSet, rcForecastKey, rcItemCandidateCountLabel, rcMoveSet, rcNextMyRanks, rcNextOpponentRanks, rcObservedField, rcSetMovePickerValue, rcResetItemCandidatesForOpponent, revCalcState } from './04-40-revcalc-state.js';
import { rcAnalysisCache, rcAnalysisCacheKey, rcAnalyzeCachedAsync, rcCancelAnalysis } from './04-42-revcalc-candidates.js';
import { renderRevCalcAll, renderRevCalcInputs, renderRevCalcMy, renderRevCalcOpp, renderRevCalcResults } from './04-43-revcalc-render.js';
import { rcDefaultKnownOpponentItemForPokemon, rcFieldInputValue, rcSyncInputsFromDom } from './04-44-revcalc-events.js';

/* Reverse calculator input actions, analysis trigger, and calculator handoff. */
function rcInvalidateChangedObservation() {
  const previousKey = revCalcState.results?.inputKey || revCalcState.pendingInputKey;
  if (!previousKey || previousKey === rcAnalysisCacheKey()) return false;
  if (revCalcState.analyzing) { revCalcState.analysisRunId++; rcCancelAnalysis(); revCalcState.analyzing = false; }
  revCalcState.results = null;
  revCalcState.pendingInputKey = '';
  revCalcState.resultsStale = true;
  return true;
}

function rcReadExtraObservationInput(t) {
  const action = t.dataset?.rcAction;
  if (['oppStartHpPct', 'observationTiming', 'oppAbilityKnown'].includes(action)) revCalcState[action] = t.value;
  if (action === 'myStartHp') setSideCurrentHp(revCalcState.my, Number(t.value));
  if (action === 'myStatus') revCalcState.my.status = t.value;
  if (t.dataset?.rcMoveOption) {
    revCalcState.observedMoveOptions ||= { my: {}, opp: {} };
    const role = t.dataset.rcRole;
    revCalcState.observedMoveOptions[role] ||= {};
    revCalcState.observedMoveOptions[role][t.dataset.rcMoveOption] = t.type === 'checkbox' ? t.checked : t.dataset.rcMoveOption === 'disguiseBroken' ? t.value === 'broken' : t.dataset.rcMoveOption === 'forcedGrounded' ? t.value === 'grounded' : t.value;
  }
}

let rcInputRefreshTimer = null;
let rcForecastRefreshId = 0;
function rcScheduleForecastRefresh() {
  if (typeof Worker !== 'function') return;
  const result = revCalcState.results;
  if (!result?.candidates?.length || revCalcState.analyzing || result.forecastError) return;
  const key = rcForecastKey();
  if (result.forecast?.key === key || result.pendingForecastKey === key) return;
  result.pendingForecastKey = key;
  result.forecast = null;
  const request = ++rcForecastRefreshId, inputKey = rcAnalysisCacheKey();
  rcAnalyzeCachedAsync().then(updated => {
    if (request !== rcForecastRefreshId || revCalcState.results !== result || rcAnalysisCacheKey() !== inputKey) return;
    result.forecast = updated.forecast;
    result.results?.forEach((group, i) => { group.cardReport = updated.results?.[i]?.cardReport; });
    result.pendingForecastKey = '';
    renderRevCalcResults();
  }).catch(() => { if (revCalcState.results === result) { result.pendingForecastKey = ''; result.forecastError = true; renderRevCalcResults(); } });
}



function rcComboKind(target) {
  if (target === 'mynature') return 'nature';
  if (target === 'myability') return 'ability';
  if (target === 'myitem') return 'item';
  return target;
}

function rcAbilityOptionsForCurrentPokemon() {
  return calcAbilityOptionDataForPokemon(revCalcState.my.pokemonIdx, revCalcState.my.ability);
}

function rcComboData(kind) {
  if (kind === 'item') {
    return calcItemOptionData();
  }
  if (kind === 'nature') {
    return calcNatureOptionData();
  }
  if (kind === 'ability') return rcAbilityOptionsForCurrentPokemon();
  return [];
}

function rcCurrentComboId(kind) {
  if (kind === 'item') return revCalcState.my.item || '';
  if (kind === 'nature') return revCalcState.my.nature || 'hardy';
  if (kind === 'ability') return revCalcState.my.ability || '';
  return '';
}

function rcComboLabel(kind, id) {
  if (kind === 'item') return id ? itName(ItemById[id] || { name: id }) : '없음';
  if (kind === 'nature') return calcNatureLabel(NATURE_BY_ID[id]) || id;
  if (kind === 'ability') return id ? abName(AbilityById[id] || { name: id }) : '없음';
  return id || '';
}

function rcComboSearchMatches(query, option) {
  const q = String(query || '').toLowerCase();
  if (!q) return true;
  return [option.id, option.label, option.sub, option.raw?.name, option.raw?.koName]
    .some(value => String(value || '').toLowerCase().includes(q));
}

// 위임 이벤트 핸들러






// 분석 시작


function rcSideConditions(side) {
  return {
    disguiseBroken: !!side.disguiseBroken, forcedGrounded: !!side.forcedGrounded, tailwind: !!side.tailwind,
    flashFireActive: !!side.flashFireActive, timesAttacked: Number(side.timesAttacked) || 0, stockpileCount: Number(side.stockpileCount) || 0,
    bondTriggered: !!side.bondTriggered, noReserve: !!side.noReserve,
    proteanUsed: !!side.proteanUsed, electricCharged: !!side.electricCharged,
    ...(side.types?.length ? { types: [...side.types] } : {}),
    fickleBeamMode: side.fickleBeamMode || 'auto',
  };
}

function rcRestoreObservedMoves(side, moves, role, selected, bp, field) {
  const options = revCalcState.observedMoveOptions?.[role] || {};
  const count = Math.min(RC_MOVESET_SIZE, moves.length);
  for (let slot = 0; slot < RC_MOVESET_SIZE; slot++) {
    const id = moves[slot] || '';
    if (side.moves[slot] !== id) setCalcMoveSlot(side, slot, id);
    if (!id) continue;
    if (id !== selected) continue;
    side.moveCriticalOverrides[slot] = !!field.isCritical;
    side.moveBpOverrides[slot] = normalizeManualBp(bp);
    side.moveTypeOverrides[slot] = normalizeMoveType(options.moveType);
    side.moveHitCounts[slot] = validMoveHitCount(MoveById[id], options.hitCount);
  }
  side.moves.length = count;
}

// 결과 spread 를 계산기 방어측에 적용
function rcApplyResultToCalc(idx) {
  const r = revCalcState.results;
  if (!r || !r.results || !r.results[idx]) return;
  const c = r.results[idx];
  const oppP = PokemonById[revCalcState.opp.pokemonIdx];
  if (!oppP) return;
  // 새 def state 빌드
  const defState = makeSideState(oppP.id);
  defState.evs = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
  if (c.hpEv) defState.evs.hp = c.hpEv;
  if (c.defEv) defState.evs[c.defStat] = c.defEv;
  if (c.atkEv) defState.evs[c.atkStat] = c.atkEv;
  if (c.speEv) defState.evs.spe = c.speEv;
  defState.nature = c.nature;
  if (c.item) defState.item = c.item;
  defState.ability = c.ability || defState.ability;
  defState.ranks = { ...revCalcState.opp.ranks };
  defState.status = revCalcState.opp.status || 'none';
  const dealt = rcObservedField('dealt'), received = rcObservedField('received');
  Object.assign(defState, rcSideConditions(revCalcState.observedMoveOptions?.opp || {}));
  setSideCurrentHp(defState, battleHp({ ...defState, hpPct: Number(revCalcState.oppStartHpPct) / 100 }));
  const theirMoves = [...(revCalcState.knownOppMoves || [])];
  if (revCalcState.oppMove && !theirMoves.includes(revCalcState.oppMove)) {
    const empty = theirMoves.findIndex(id => !id);
    theirMoves[empty < 0 ? 0 : empty] = revCalcState.oppMove;
  }
  rcRestoreObservedMoves(defState, theirMoves, 'opp', revCalcState.oppMove, revCalcState.oppMoveBp, received);
  const mine = cloneCalcValue(revCalcState.my);
  Object.assign(mine, rcSideConditions({ ...mine, ...revCalcState.observedMoveOptions?.my }));
  rcRestoreObservedMoves(mine, rcMoveSet(), 'my', revCalcState.myMove, revCalcState.myMoveBp, dealt);
  // Imported ranks already describe the start of the observed exchange.
  resetManualAutoFieldOverrides();
  setAutoEntryEffectsEnabled(false);
  state.def = defState;
  state.atk = mine;
  state.field = { ...dealt };
  resetAutoEntryFieldState();
  renderSide('atk');
  renderSide('def');
  triggerCalc();
  const calcNav = document.querySelector('.nav-tab[data-page="calc"]');
  if (calcNav) calcNav.click();
}

// 계산기 → 형태 역계산 sync
function loadSideToRevCalc(sideKey, { render = true } = {}) {
  const calc = makeCalcState();
  const src = calc[sideKey];
  rcNewObservation({ render: false });
  revCalcState.my = cloneCalcValue(src);
  revCalcState.nextMyRanks = { atk: 0, def: 0, spa: 0, spd: 0, spe: 0, ...(src.ranks || {}) };
  revCalcState.myMoveSet = [...(src.moves || [])].slice(0, RC_MOVESET_SIZE);
  while (revCalcState.myMoveSet.length < RC_MOVESET_SIZE) revCalcState.myMoveSet.push('');
  revCalcState.myMove = revCalcState.myMoveSet.find(id => MoveById[id]?.cat !== 'Status') || '';
  const slot = src.moves.indexOf(revCalcState.myMove);
  revCalcState.myMoveBp = src.moveBpOverrides[slot] ?? '';
  const otherKey = sideKey === 'atk' ? 'def' : 'atk';
  const other = calc[otherKey];
  revCalcState.opp.pokemonIdx = other.pokemonIdx;
  revCalcState.opp.ranks = { ...other.ranks };
  revCalcState.nextOppRanks = { atk: 0, def: 0, spa: 0, spd: 0, spe: 0, ...other.ranks };
  revCalcState.opp.status = other.status || 'none';
  revCalcState.oppItemKnown = 'unknown';
  revCalcState.oppAbilityKnown = 'unknown';
  revCalcState.observedMoveOptions = { my: rcSideConditions(src), opp: rcSideConditions(other) };
  const move = MoveById[revCalcState.myMove];
  revCalcState.observedMoveOptions.my.moveType = src.moveTypeOverrides[slot] || '';
  const hits = validMoveHitCount(move, src.moveHitCounts[slot]);
  if (hits) revCalcState.observedMoveOptions.my.hitCount = hits;
  if (PokemonById[other.pokemonIdx]) {
    revCalcState.oppStartHpPct = Math.ceil(battleHp(other) * 10000 / calcMaxHp(other)) / 100;
  }
  const direction = revCalcState.observedFields[sideKey === 'atk' ? 'dealt' : 'received'];
  direction.defReflect = !!calc.field.defReflect;
  direction.defLightScreen = !!calc.field.defLightScreen;
  revCalcState.observedFields.dealt.isCritical = !!src.moveCriticalOverrides[slot];
  revCalcState.results = null;
  revCalcState.resultsStale = false;
  rcResetItemCandidatesForOpponent();
  const { weather, terrain, trickRoom, isGravity } = calc.field;
  revCalcState.field = { ...rcDefaultField(), weather, terrain, trickRoom: !!trickRoom, isGravity: !!isGravity };
  if (render) {
    document.querySelector('.nav-tab[data-page="revcalc"]')?.click();
    renderRevCalcAll();
  }
}

function rcNewObservation({ opponentId = '', keepField = false, render = true } = {}) {
  revCalcState.analysisRunId++;
  rcForecastRefreshId++;
  clearTimeout(rcInputRefreshTimer);
  rcCancelAnalysis();
  rcAnalysisCache.clear();
  const ranks = () => ({ atk: 0, def: 0, spa: 0, spd: 0, spe: 0 });
  const build = revCalcState.my;
  revCalcState.my = { ...makeSideState(build.pokemonIdx), evs: { ...build.evs }, nature: build.nature,
    ability: build.ability, item: build.item, moves: [...(build.moves || [])] };
  Object.assign(revCalcState, {
    opp: { pokemonIdx: opponentId, ranks: ranks(), status: 'none' },
    myMove: '', myMoveBp: '', oppMove: '', oppMoveBp: '', knownOppMoves: ['', '', '', ''],
    observedTheirPct: '', observedMyHp: '', oppStartHpPct: 100, observationTiming: 'end', hpTolerance: 0,
    oppItemKnown: rcDefaultKnownOpponentItemForPokemon(PokemonById[opponentId]), oppAbilityKnown: 'unknown',
    predictedOppMove: '', nextMyMove: '', nextMyRanks: ranks(), nextOppRanks: ranks(), nextRankOpen: false,
    turnOrder: 'unknown', observedMoveOptions: { my: {}, opp: {} },
    observedFields: { dealt: { defReflect:false, defLightScreen:false, isCritical:false }, received: { defReflect:false, defLightScreen:false, isCritical:false } },
    field: keepField ? revCalcState.field : rcDefaultField(), itemCandidates: [], itemCandidatesOpen: false,
    results: null, resultsStale: false, pendingInputKey: '', analyzing: false, selectedResultIndex: 0, openResultIndexes: [],
  });
  if (render) renderRevCalcAll();
}


let bind0445RevcalcActionsBound = false;
function bind0445RevcalcActions() {
  if (bind0445RevcalcActionsBound) return;
  bind0445RevcalcActionsBound = true;
  for (const type of ['input', 'change', 'click']) document.getElementById('page-revcalc')?.addEventListener(type, e => {
    if (type !== 'click') rcReadExtraObservationInput(e.target);
    clearTimeout(rcInputRefreshTimer);
    rcInputRefreshTimer = setTimeout(() => { if (rcInvalidateChangedObservation()) renderRevCalcResults(); }, 0);
  });
  document.getElementById('page-revcalc')?.addEventListener('keydown', e => {
    if (!['Enter', ' '].includes(e.key) || e.target.dataset?.rcToggleResult === undefined) return;
    e.preventDefault(); e.target.click();
  });
  document.getElementById('page-revcalc')?.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.rcRankSelect || t.dataset.rcOppRankSelect) {
      const role = t.dataset.rcRankSelect ? 'my' : 'opp';
      revCalcState[role].ranks[t.dataset.rcRankSelect || t.dataset.rcOppRankSelect] = Math.max(-6,Math.min(6,Number(t.value) || 0));
      renderRevCalcResults(); return;
    }
    const pointInputStat = t.dataset.toolStatPointInput || t.dataset.rcEv;
    if (pointInputStat) {
      const stat = pointInputStat;
      const normalized = toolStatNormalizePointInputValue(t.value);
      if (normalized !== t.value) t.value = normalized;
      const finalVal = toolStatApplyPointValue(revCalcState.my, stat, t.value);
      if (!toolStatShouldCommitPointInput(t.value, e.type)) return;
      if (String(finalVal) !== String(t.value)) t.value = finalVal;
      renderRevCalcMy();
      renderRevCalcInputs();
      return;
    }
    if (t.dataset.rcAction === 'myNature') { revCalcState.my.nature = t.value; renderRevCalcMy(); renderRevCalcInputs(); return; }
    if (t.dataset.rcAction === 'myAbility') { revCalcState.my.ability = t.value; return; }
    if (t.dataset.rcAction === 'oppItemKnown') {
      revCalcState.oppItemKnown = t.value;
      rcResetItemCandidatesForOpponent();
      renderRevCalcInputs();
      return;
    }
    if (t.dataset.rcAction === 'oppStatus') { revCalcState.opp.status = t.value; return; }
    if (t.dataset.rcAction === 'myMove') {
      rcSetMovePickerValue('myMove', t.value);
      rcEnsureMoveInSet(t.value);
      renderRevCalcInputs();
      renderRevCalcResults();
      return;
    }
    if (t.dataset.rcAction === 'oppMove') {
      rcSetMovePickerValue('oppMove', t.value);
      renderRevCalcInputs();
      return;
    }
    if (t.dataset.rcAction === 'predictedOppMove') {
      revCalcState.predictedOppMove = t.value;
      renderRevCalcResults();
      return;
    }
    if (t.dataset.rcMoveslot !== undefined) {
      const idx = parseInt(t.dataset.rcMoveslot, 10);
      if (Number.isInteger(idx) && idx >= 0 && idx < RC_MOVESET_SIZE) {
        rcMoveSet()[idx] = t.value;
        if (!revCalcState.myMove && t.value) revCalcState.myMove = t.value;
        renderRevCalcInputs();
        renderRevCalcResults();
      }
      return;
    }
    if (t.dataset.rcAction === 'myMoveBp') { revCalcState.myMoveBp = t.value; return; }
    if (t.dataset.rcAction === 'oppMoveBp') { revCalcState.oppMoveBp = t.value; return; }
    if (t.dataset.rcAction === 'observedTheirPct') { revCalcState.observedTheirPct = t.value; return; }
    if (t.dataset.rcAction === 'observedMyHp') { revCalcState.observedMyHp = t.value; return; }
    if (t.dataset.rcAction === 'turnOrder') { revCalcState.turnOrder = t.value; renderRevCalcInputs(); return; }
    if (t.dataset.rcField) {
      const k = t.dataset.rcField;
      revCalcState.field[k] = rcFieldInputValue(t);
      return;
    }
    if (t.dataset.rcObservedField) {
      const side = t.dataset.rcObservedField;
      const key = t.dataset.rcFieldKey;
      if (!revCalcState.observedFields[side]) revCalcState.observedFields[side] = {};
      revCalcState.observedFields[side][key] = !!t.checked;
      return;
    }
    if (t.dataset.rcItem !== undefined) {
      const id = t.dataset.rcItem;
      if (t.checked && !revCalcState.itemCandidates.includes(id)) revCalcState.itemCandidates.push(id);
      if (!t.checked) revCalcState.itemCandidates = revCalcState.itemCandidates.filter(x => x !== id);
      const badge = document.querySelector('#page-revcalc .rc-item-candidate-count');
      if (badge) badge.textContent = rcItemCandidateCountLabel();
      return;
    }
  });
  document.getElementById('page-revcalc')?.addEventListener('input', e => {
    const t = e.target;
    const pointInputStat = t.dataset.toolStatPointInput || t.dataset.rcEv;
    if (pointInputStat) {
      const normalized = toolStatNormalizePointInputValue(t.value);
      if (normalized !== t.value) t.value = normalized;
      const finalVal = toolStatApplyPointValue(revCalcState.my, pointInputStat, t.value);
      if (!toolStatShouldCommitPointInput(t.value, e.type)) return;
      if (String(finalVal) !== String(t.value)) t.value = finalVal;
      renderRevCalcMy();
      renderRevCalcInputs();
      return;
    }
    if (!t.dataset?.rcAction) return;
    if (t.dataset.rcAction === 'myMoveBp') revCalcState.myMoveBp = t.value;
    if (t.dataset.rcAction === 'oppMoveBp') revCalcState.oppMoveBp = t.value;
    if (t.dataset.rcAction === 'observedTheirPct') revCalcState.observedTheirPct = t.value;
    if (t.dataset.rcAction === 'observedMyHp') revCalcState.observedMyHp = t.value;
  });
  document.getElementById('page-revcalc')?.addEventListener('click', e => {
    const t = e.target;
    const itemToggle = t.closest?.('[data-rc-toggle-item-candidates]');
    if (itemToggle) {
      e.preventDefault();
      revCalcState.itemCandidatesOpen = !revCalcState.itemCandidatesOpen;
      renderRevCalcInputs();
      return;
    }
    const nextRankToggle = t.closest?.('[data-rc-toggle-next-ranks]');
    if (nextRankToggle) {
      e.preventDefault();
      revCalcState.nextRankOpen = !revCalcState.nextRankOpen;
      renderRevCalcResults();
      return;
    }
    const toggledRow = t.closest?.('[data-rc-toggle-result]');
    if (toggledRow) {
      const idx = parseInt(toggledRow.dataset.rcToggleResult, 10);
      const opened = new Set(Array.isArray(revCalcState.openResultIndexes) ? revCalcState.openResultIndexes : []);
      if (opened.has(idx)) opened.delete(idx);
      else opened.add(idx);
      revCalcState.openResultIndexes = [...opened].sort((a, b) => a - b);
      if (!revCalcState.predictedOppMove) revCalcState.predictedOppMove = revCalcState.oppMove || '';
      renderRevCalcResults();
      document.querySelector('button[data-rc-toggle-result="' + idx + '"]')?.focus({preventScroll:true});
      return;
    }
    const pointSetStat = t.dataset.toolStatPointSet || t.dataset.rcEvset;
    if (pointSetStat !== undefined) {
      const stat = pointSetStat;
      toolStatApplyPointValue(revCalcState.my, stat, t.dataset.toolStatPointValue ?? t.dataset.rcEvval);
      renderRevCalcMy();
      renderRevCalcInputs();
      return;
    }
    const myRankStat = t.dataset.rcRank || (t.dataset.rcOpprank ? '' : t.dataset.toolStatRank);
    if (myRankStat) {
      const stat = myRankStat;
      const dir = t.dataset.toolStatRankDir || t.dataset.rcDir;
      toolStatApplyRankDelta(revCalcState.my, stat, dir);
      revCalcState.nextMyRanks[stat] = revCalcState.my.ranks[stat];
      renderRevCalcMy();
      renderRevCalcInputs();
      return;
    }
    const oppRankStat = t.dataset.rcOpprank;
    if (oppRankStat) {
      const stat = oppRankStat;
      const dir = t.dataset.toolStatRankDir || t.dataset.rcDir;
      toolStatApplyRankDelta(revCalcState.opp, stat, dir);
      revCalcState.nextOppRanks[stat] = revCalcState.opp.ranks[stat];
      renderRevCalcOpp();
      return;
    }
    if (t.dataset.rcNextrank) {
      const stat = t.dataset.rcNextrank;
      const dir = parseInt(t.dataset.rcDir, 10);
      const ranks = rcNextOpponentRanks();
      ranks[stat] = Math.max(-6, Math.min(6, (ranks[stat] || 0) + dir));
      renderRevCalcResults();
      return;
    }
    if (t.dataset.rcNextmyrank) {
      const stat = t.dataset.rcNextmyrank;
      const dir = parseInt(t.dataset.rcDir, 10);
      const ranks = rcNextMyRanks();
      ranks[stat] = Math.max(-6, Math.min(6, (ranks[stat] || 0) + dir));
      renderRevCalcResults();
      return;
    }
    if (t.dataset.rcApplyresult !== undefined) {
      rcApplyResultToCalc(parseInt(t.dataset.rcApplyresult, 10));
      return;
    }
  });
  document.getElementById('rcAnalyze')?.addEventListener('click', async () => {
    if (revCalcState.analyzing) {
      revCalcState.analysisRunId++;
      rcCancelAnalysis();
      revCalcState.analyzing = false;
      renderRevCalcResults();
      return;
    }

    rcSyncInputsFromDom();
    const runId = ++revCalcState.analysisRunId;
    revCalcState.results = null;
    revCalcState.pendingInputKey = rcAnalysisCacheKey();
    revCalcState.resultsStale = false;
    revCalcState.analyzing = true;
    renderRevCalcResults();
    try {
      const result = await rcAnalyzeCachedAsync();
      if (runId !== revCalcState.analysisRunId) return;
      if (revCalcState.pendingInputKey !== rcAnalysisCacheKey()) { rcInvalidateChangedObservation(); return; }
      revCalcState.results = result;
      revCalcState.pendingInputKey = '';
      revCalcState.selectedResultIndex = 0;
      revCalcState.openResultIndexes = [0];
      if (!revCalcState.predictedOppMove) revCalcState.predictedOppMove = revCalcState.oppMove || '';
    } catch (e) {
      if (runId !== revCalcState.analysisRunId || e?.message === 'RC_ANALYSIS_CANCELLED') return;
      revCalcState.results = { error: '분석 실패: ' + e.message };
    } finally {
      if (runId !== revCalcState.analysisRunId) return;
      revCalcState.analyzing = false;
      renderRevCalcResults();
    }
  });
  document.getElementById('rcNewObservation')?.addEventListener('click', async () => {
    if (revCalcState.opp.pokemonIdx || revCalcState.myMove || revCalcState.observedMyHp !== '' || revCalcState.observedTheirPct !== '') {
      const accepted = await confirmUiReplacement({ title: '새 관측', message: '내 포켓몬의 배치를 유지하고 상대 포켓몬, 필드, 입력한 HP와 분석 결과를 지웁니다.', actionLabel: '관측 초기화' });
      if (!accepted) return;
    }
    rcNewObservation();
  });
}

export { rcInvalidateChangedObservation, rcReadExtraObservationInput, rcInputRefreshTimer, rcForecastRefreshId, rcScheduleForecastRefresh, rcComboKind, rcAbilityOptionsForCurrentPokemon, rcComboData, rcCurrentComboId, rcComboLabel, rcComboSearchMatches, rcApplyResultToCalc, loadSideToRevCalc, rcNewObservation, bind0445RevcalcActionsBound, bind0445RevcalcActions };
