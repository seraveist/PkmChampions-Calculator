import { RotomUI } from './01-10-rotom-ui.js';
import { PokemonById, escapeHTML } from './01-core.js';
import { CALC_STATUS_OPTIONS, CALC_TERRAIN_OPTIONS, CALC_WEATHER_OPTIONS, cloneCalcValue, makeSideState } from './03-10-calc-state.js';
import { fineTuneState, ftClampInt, ftComboLabel, ftCurrentComboId, ftHpConditionLabels, ftHpRuleLabel, ftSetEv, ftStatKeys } from './04-30-finetune.js';

/* Fine-tune conditions and actionable HP/speed targets. */
function ftApplyTarget(stat, point) {
  if (!['hp', 'spe'].includes(stat) || !PokemonById[fineTuneState.my.pokemonIdx]) return false;
  const wanted = ftClampInt(point, 0, 32);
  const others = ftStatKeys().reduce((sum, key) => sum + (key === stat ? 0 : fineTuneState.my.evs[key] || 0), 0);
  const shortage = Math.max(0, others + wanted - 66);
  if (shortage) return false;
  ftSetEv(stat, wanted);
  return true;
}

function ftSelectHtml(label,options,value,attrs,variant='') {
  return RotomUI.field(label,RotomUI.select(options.map(option => [option.id,option.label]),value,{'aria-label':label,...attrs},variant));
}

function ftPickerHtml(label,target) {
  return RotomUI.picker(label,ftComboLabel(target,ftCurrentComboId(target)),{class:'ft-cb-input','data-ft-pick':target});
}

function ftCheckHtml(label,checked,attrs) {
  return RotomUI.check(label,{...attrs,checked});
}

function ftSideConditionsHtml(role) {
  const side = fineTuneState[role];
  if (!PokemonById[side.pokemonIdx]) return '';
  const prefix = '';
  const check = (label, key) => ftCheckHtml(label, side[key], { 'data-ft-side': role, 'data-ft-flag': key });
  return `<div class="ft-planner-controls">
    ${ftSelectHtml('상태', CALC_STATUS_OPTIONS, side.status, { 'data-ft-side': role, 'data-ft-value': 'status' }, 'ui-select--choice ui-select--status')}
    ${check('순풍', 'tailwind')}
    ${side.ability === 'unburden' ? check('곡예 발동', 'unburdenActive') : ''}
    ${side.ability === 'slowstart' ? check('슬로스타트 적용', 'slowStartActive') : ''}
    <button type="button" class="ui-label-action" data-ft-clear-conditions="${role}">랭크·상태 초기화</button>
  </div>`;
}

function ftFieldHtml(open) {
  const field = fineTuneState.field;
  return `<details class="field-panel ui-surface" data-ft-field-panel ${open ? 'open' : ''}><summary class="ui-disclosure"><span class="field-label">${RotomUI.icon('settings')}필드 설정</span>${RotomUI.icon('chevron')}</summary><div class="field-controls">
    ${ftSelectHtml('날씨',CALC_WEATHER_OPTIONS,field.weather,{'data-ft-field':'weather'})}
    ${ftSelectHtml('필드',CALC_TERRAIN_OPTIONS,field.terrain,{'data-ft-field':'terrain'})}
    ${ftCheckHtml('중력',field.isGravity,{'data-ft-field':'isGravity'})}
  </div></details>`;
}

function ftHpTargetHtml(target, expanded = false) {
  const {hp, ev, delta, shortfall, entries} = target;
  const labels = ftHpConditionLabels(entries,hp).map(label => '<span>' + escapeHTML(label) + '</span>').join('');
  const pairs = entries.map(({rule}) => `<div><dt>${escapeHTML(ftHpRuleLabel(rule,hp))}</dt><dd>${escapeHTML(rule.rule)}</dd></div>`).join('');
  const action = shortfall
    ? `<span class="ui-state ui-state--warning">${shortfall}pt 부족</span>`
    : `<button type="button" class="ui-label-action ui-action--apply" data-ft-target="hp" data-ft-point="${ev}" aria-label="HP ${hp}, 노력치 ${ev} 적용">적용</button>`;
  return `<div class="ft-hp-target" data-ft-target-hp="${hp}">
    <button type="button" class="ui-button ft-hp-toggle" data-ft-hp-toggle="${hp}" aria-expanded="${expanded}" aria-controls="ft-hp-rules-${hp}" aria-label="HP ${hp} 조건별 계산식">${RotomUI.icon('chevron')}<strong>${hp}</strong><span class="ft-hp-unit">HP</span></button>
    <div class="ft-hp-conditions"><div class="ft-hp-labels" ${expanded ? 'hidden' : ''}>${labels}</div>
      <dl class="ft-hp-pairs" id="ft-hp-rules-${hp}" ${expanded ? '' : 'hidden'}>${pairs}</dl></div>
    <span class="ft-hp-effort"><b>H${ev}</b> <small>(${delta > 0 ? '+' : ''}${delta})</small></span>${action}
  </div>`;
}

function ftSpeedTargetHtml(side, row) {
  const status = (label,kind) => '<span class="ui-state ui-state--' + kind + ' ft-speed-outcome">' + label + '</span>';
  let content;
  if (row.need === null) content = status('도달 불가','negative');
  else if (row.shortfall) content = status(row.shortfall + 'pt 부족','warning');
  else {
    content = row.achieved ? status('현재 달성','positive') : '';
    if (row.need !== (side.evs.spe || 0)) content += '<button type="button" class="ui-label-action ui-action--apply ft-speed-outcome" data-ft-target="spe" data-ft-point="' + row.need + '">' + (row.achieved ? 'S' + row.need + ' 적용' : '적용') + '</button>';
  }
  return '<div class="ft-speed-actions">' + content + '</div>';
}

function ftHandlePlannerChange(target) {
  const role = target.dataset.ftSide;
  if (target.dataset.ftField) {
    const key = target.dataset.ftField;
    if (['weather', 'terrain'].includes(key)) fineTuneState.fieldSources[key] = { owner: null, base: target.value };
    if (['weather', 'terrain', 'isGravity'].includes(key)) fineTuneState.field[key] = target.type === 'checkbox' ? target.checked : target.value;
  } else if (role && ['my', 'opp'].includes(role) && target.dataset.ftFlag) {
    const key = target.dataset.ftFlag;
    if (['tailwind', 'unburdenActive', 'slowStartActive'].includes(key)) fineTuneState[role][key] = target.checked;
  } else if (role && ['my', 'opp'].includes(role) && target.dataset.ftValue === 'status') {
    fineTuneState[role].status = target.value;
  } else return false;
  return true;
}

function ftClearConditions(role) {
  if (!['my', 'opp'].includes(role)) return;
  const side = fineTuneState[role], defaults = makeSideState(side.pokemonIdx);
  for (const key of ['ranks', 'status', 'tailwind', 'unburdenActive', 'slowStartActive']) side[key] = cloneCalcValue(defaults[key]);
}

export { ftApplyTarget, ftSelectHtml, ftPickerHtml, ftCheckHtml, ftSideConditionsHtml, ftFieldHtml, ftHpTargetHtml, ftSpeedTargetHtml, ftHandlePlannerChange, ftClearConditions };
