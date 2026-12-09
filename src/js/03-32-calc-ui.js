import { repeatDamageKo } from './02-repeat-damage.js';
import { RotomUI } from './01-10-rotom-ui.js';
import { AbilityById, ItemById, MoveById, PokemonById, abName, escapeHTML, getStabMod, movePowerLabel, mvName } from './01-core.js';
import { calculateDamage, calculatePowerDamage, displayName, formatCalcMultiplier, hkoLabel, powerMoveField } from './02-engine.js';
import { calcMoveConditionIssue, calcMoveWithConditions, isFixedPowerMove, state } from './03-10-calc-state.js';
import { renderToolTypePills } from './03-11-calc-shared-render.js';
import { estimateMovePower } from './03-20-calc-combobox.js';
import { makeCalcState } from './03-40-calc-entry-effects.js';

/* Approved calculator composition, using the shared UI and production damage engine. */
const powerUiStats=['hp','atk','def','spa','spd','spe'];
const powerUiCategoryNames={Physical:'물리',Special:'특수',Status:'변화'};
const powerUiEscape=value=>escapeHTML(String(value ?? ''));
const powerUiType=type=>renderToolTypePills([type]);
let powerUiMoveSlot=0;
let powerUiStatusTimer;
let powerUiEffectNames = null;

function powerUiNamedEffects() {
  return powerUiEffectNames ||= [...Object.values(AbilityById), ...Object.values(ItemById)]
    .map(data => displayName(data)).filter(Boolean).sort((a,b) => b.length-a.length);
}

function powerUiCalculateSlot(slot, calc = makeCalcState(), input = calc.input || calc) {
  const base = MoveById[calc.atk.moves[slot]];
  const movePower = estimateMovePower(input.atk, base ? calcMoveWithConditions(base,input.atk,slot,input.field) : null, input.def,
    {...input.field, isCritical:!!input.atk.moveCriticalOverrides[slot]});
  if (!base || base.cat === 'Status' || !PokemonById[calc.atk.pokemonIdx] || !PokemonById[calc.def.pokemonIdx]) return { base, calc, movePower };
  const move = calcMoveWithConditions(base,calc.atk,slot,calc.field);
  const field = {...powerMoveField(calc.atk,calc.def,move,calc.field), isCritical:!!calc.atk.moveCriticalOverrides[slot]};
  const result = calculatePowerDamage(calc.atk,calc.def,move,field);
  if (!result) return { base,move,calc,movePower,issue:calcMoveConditionIssue(move,calc.atk,calc.def,field) };
  if (move.id === 'dragondarts' && calc.field.gameType === 'Doubles' && !move.hitCount) {
    const split = calculatePowerDamage(calc.atk,calc.def,{ ...move,hitCount:1 },field);
    const range = x => x.damages[0]+'–'+x.damages.at(-1)+' HP';
    if (!result.typeImmune && !result.immunityNotes?.length && split && range(split) !== range(result)) return {base,move,result,calc,movePower,orderRanges:'분산 '+range(split)+' / 집중 '+range(result), branchNote:'기술 설정에서 이 대상 적중 횟수 선택'};
  }
  const orderSensitive = (!move.manualBp && ['userMovesFirstDouble','userMovesSecondDouble'].includes(move.variableBpKind))
    || AbilityById[result.koContext?.atkAbility]?.bpBoosts?.some(rule => rule.movesSecond);
  if (field.orderUncertain && orderSensitive && !isFixedPowerMove(move) && !result.typeImmune) {
    const branches = [true,false].map(first => calculatePowerDamage(calc.atk,calc.def,move,{
      ...field, orderUncertain:false, atkMovesFirst:first, atkMovesSecond:!first,
    }));
    if (branches.every(Boolean) && branches[0].damages.some((value,i) => value !== branches[1].damages[i])) {
      const range = branch => branch.damages[0] + '–' + branch.damages.at(-1) + ' HP';
      return { base, move, result, calc, movePower, orderRanges:'선공 '+range(branches[0])+' / 후공 '+range(branches[1]) };
    }
  }
  const ko = repeatDamageKo(calc.atk,calc.def,move,field,result);
  return { base,move,result,ko,calc,movePower };
}

// Compact presentation only; the engine's damage and KO metadata stay intact.
function powerUiResultNote(note) {
  const text = String(note).trim();
  if (/^현재 HP \d+ 기준$/.test(text) || text === '타격별 피해·열매 소비 반영') return '';
  if (text === '이후 회복 없음' || text === '고정 대미지' || text === '효과 없음') return '';
  if (/ [+-]?\d+(?:–\d+)? HP$| 제거$/.test(text)) return text;
  if (!text.includes('자속')) {
    const namedEffect = powerUiNamedEffects()
      .find(name => text === name || [':', '×', ' '].some(separator => text.startsWith(name+separator)));
    if (namedEffect) return namedEffect;
  }
  if (text.startsWith('이번 턴 마지막으로 받은 HP 피해량')) return '피격량 입력';
  if (text.startsWith('받은 공격의 물리·특수 분류')) return '피격 분류 선택';
  if (text.startsWith('던질 수 있는 도구를 선택')) return '내던지기 도구 필요';
  if (text.startsWith('비축 횟수를 1~3회')) return '비축 1–3회 필요';
  return text
    .replace('상대가 선제 공격기를 준비 중인 조건 필요', '상대 선제 공격 필요')
    .replace('상대가 공격을 준비 중인 조건 필요', '상대 공격 필요')
    .replace('다른 보유 기술을 모두 사용한 조건 필요', '다른 기술 사용 필요')
    .replace('열매를 먹은 조건 필요', '열매 섭취 필요')
    .replace(/^.+? 타입: (.+ 무효)$/, '$1')
    .replace(/^(.+?): .+ 무효$/, '$1 무효')
    .replace(': 첫 공격 차단', ' 차단')
    .replace(': 생존 효과', ' 생존')
    .replace(' 회복 반영', ' 회복')
    .replace('이후 회복 없음', '회복 없음')
    .replace(/^(\d+)타 이내 확정$/, '최대 $1타')
    .replace('타격별 반영', '매 타격')
    .replace('타격별 공격 상승', '매 타격 공격↑')
    .replace('공격랭크', '공격')
    .replace('방어랭크', '방어')
    .replace(/^(물리|특수) 공격을 받은 조건에서만 사용할 수 있습니다\.$/, '$1 피격 필요')
    .replace('상대가 도구를 지녀야 사용할 수 있습니다.', '상대 도구 필요')
    .replace('필드가 있어야 사용할 수 있습니다.', '필드 필요')
    .replace('직접 입력한 위력이 0입니다.', '위력 0')
    .replace('현재 조건에서는 피해를 계산할 수 없습니다.', '계산 불가')
    .replace('대검돌격 이후 받는 피해', '대검돌격 후 피해')
    .replace(/\(쓰러진 아군 (\d+)\)/, '(기절 $1)')
    .replace(/\s*×\s*/g, ' ×')
    .trim();
}

function powerUiMovePresentation(slot, calc, calculated = powerUiCalculateSlot(slot,calc)) {
  const {base,move,result,ko,issue,movePower,orderRanges} = calculated;
  const manualPower = calc.atk.moveBpOverrides?.[slot] != null;
  const manualType = !!calc.atk.moveTypeOverrides?.[slot];
  let powerMarkup = base && base.cat !== 'Status' && typeof movePower.eff === 'number' ? `<div class="move-power"><span class="move-power-label">결정력</span><strong class="move-power-value">${movePower.eff.toLocaleString('ko-KR')}</strong></div>` : '';
  let powerText = '';
  if (base && base.cat !== 'Status') {
    const listedPower = movePowerLabel(base);
    const power = manualPower ? calc.atk.moveBpOverrides[slot] : isFixedPowerMove(base) ? listedPower : result?.bp || listedPower;
    powerText = typeof power === 'number' || power === '80/160' ? '위력 ' + power : power;
    if (manualPower) powerText += ' (수동)';
  }
  const pickerContent = `<span class="move-name picker-label">${powerUiEscape(base ? mvName(base) : '기술 선택')}</span>${base ? `<span class="move-meta">${powerUiType(result?.moveType || move?.type || base.type)}${manualType ? '<span>(수동)</span>' : ''}<span>${powerUiCategoryNames[result?.category || base.cat]}</span><span>${powerUiEscape(powerText)}</span></span>` : ''}`;

  let damage = '';
  let koText = [ko?.label,ko?.turns].filter(Boolean).join(' ');
  let guaranteed = '';
  const notes = new Set(), details = new Set();
  const add = text => { if (text) notes.add(text); };
  if (issue) {
    const hint = powerUiResultNote(issue);
    if (hint === '피격량 입력' || hint === '피격 분류 선택') koText = hint;
    else { koText = '실패'; add(hint); }
    powerMarkup = '';
  }
  if (ko?.label === '실패') {
    add(powerUiResultNote(ko.sub));
    powerMarkup = '';
  } else if (result) {
    const min = Math.min(...result.damages), max = Math.max(...result.damages);
    const range = (min === max ? min : min+'–'+max) + ' HP';
    const blocked = max > 0 && result.immunityNotes?.length && calculateDamage(calc.atk, calc.def, move, {
      ...powerMoveField(calc.atk, calc.def, move, calc.field), damagePurpose:'observed', resolveHitState:true, singleHitCalculation:true,
    })?.effectiveness === 0;
    const immune = result.typeImmune || blocked || ko?.label === '무효';
    if (immune) {
      damage = '<strong class="damage-text">0 HP</strong>';
      for (const reason of result.immunityNotes || []) {
        if (reason.includes('무효') && !reason.includes(' 타입:')) add(reason.split(':')[0]);
      }
      if (max > 0) details.add('차단 전 피해 ' + range);
      if (powerMarkup) details.add('결정력 ' + movePower.eff.toLocaleString('ko-KR'));
      powerMarkup = '';
    } else {
      const adjusted = ko?.firstHitRange;
      const [low,high] = adjusted || [min,max];
      const hpRange = low === high ? low + ' HP' : low + '–' + high + ' HP';
      const minPct = adjusted ? low / result.defHP * 100 : result.minPct;
      const maxPct = adjusted ? high / result.defHP * 100 : result.maxPct;
      const percent = minPct === maxPct ? minPct.toFixed(1) : minPct.toFixed(1)+'–'+maxPct.toFixed(1);
      if (adjusted) details.add((ko.firstUseSurvival ? '생존 효과 적용 전 ' : '차단 전 피해 ') + range);
      damage = orderRanges
        ? '<span class="damage-raw damage-branches">'+powerUiEscape(orderRanges)+'</span>'
        : !high ? '<strong class="damage-text">0 HP</strong>'
        : `<div class="damage-text"><span class="damage-amount">${percent}<small>%</small></span><span class="damage-raw">${hpRange}</span></div><div class="ui-meter damage-bar" aria-hidden="true"><span class="ui-meter-fill range" data-damage-width="${Math.min(100,maxPct)}"></span><span class="ui-meter-fill" data-damage-width="${Math.min(100,minPct)}"></span></div>`;
      if (adjusted) for (const reason of result.immunityNotes || []) {
        if (reason.includes('첫 공격 차단')) add(reason.split(':')[0]);
      }
      add(ko?.firstUseSurvival);
      if (!(orderRanges && move.id === 'dragondarts') && result.hitCounts?.some(count=>count>1)) {
        const lo=Math.min(...result.hitCounts), hi=Math.max(...result.hitCounts);
        add((lo===hi ? lo : lo+'–'+hi)+'회 적중');
      }
      if (orderRanges) details.add(calculated.branchNote || '동속 · 행동 순서에 따라 피해 변동');
    }
    if (!isFixedPowerMove(move)) {
      const ability = result.koContext?.atkAbility || '';
      const stab = getStabMod(calc.atk,result.moveType,ability,calc.field,result.koContext?.defAbility,move);
      if (stab > 4096) {
        const data = AbilityById[ability];
        details.add((data?.volatileStab || data?.stabBoost ? abName(data)+' ' : '')+'자속 '+formatCalcMultiplier(stab));
      }
    }
    for (const mod of result.mods || []) {
      if (['테라 매칭 STAB×2','다능 STAB×2.25'].includes(mod)) continue;
      if (mod.includes('급소') && !immune) add(powerUiResultNote(mod));
      else if (powerUiResultNote(mod)) details.add(mod);
    }
    if (!immune && state.atk.moveCriticalOverrides[slot] && !result.mods?.some(mod=>mod.includes('급소'))) add('급소');
    if (ko?.switchAlternative) details.add(ko.switchAlternative);
    for (const note of (ko?.sub || '').split(' · ')) {
      if (/^\d+타 이내 확정$/.test(note)) guaranteed = note.replace(' 이내 확정',' 확정');
      else if (note === '현재 필드 유지 기준') details.add(note);
      else if (note) add(powerUiResultNote(note));
    }
  }
  const koDetails = [
    ko?.pct && '<span class="ko-probability">'+powerUiEscape(ko.pct)+'</span>',
    guaranteed && '<span class="ko-guaranteed">'+powerUiEscape(guaranteed)+'</span>',
  ].filter(Boolean).join(' · ');
  const koMarkup = koText ? '<strong>'+powerUiEscape(koText)+'</strong>'
    + (koDetails ? '<small class="ko-details">'+koDetails+'</small>' : '') : '';
  return {
    powerMarkup, pickerContent, damage, koMarkup,
    koRandom: ko?.label === '난수', notes: [...notes].map(n=>'<span class="ui-tag">'+powerUiEscape(n)+'</span>').join(''),
    details: [...details].map(powerUiEscape).join(' · '),
    moveName: base ? mvName(base) : '',
    pickerDisabled: !PokemonById[state.atk.pokemonIdx],
    settingsDisabled: !base || base.cat === 'Status',
  };
}

function powerUiMoveMarkup(slot, calc, view = powerUiMovePresentation(slot, calc)) {
  // Structural controls are only constructed for a new row, never for a refresh.
  const moveButton = powerUiMovePickerMarkup(slot,view);
  return `<article class="move-row" data-move-row="${slot}">${moveButton}<div class="move-comparison">${view.powerMarkup}<div class="damage-summary">${view.damage}</div></div><div class="ko${view.koRandom ? ' ko--random' : ''}">${view.koMarkup}</div><button type="button" class="ui-button icon-button move-settings-button" data-move-settings="${slot}" aria-haspopup="dialog" aria-controls="calc-move-settings" aria-label="기술 ${slot+1} 조건 설정" ${view.settingsDisabled ? 'disabled' : ''}>${RotomUI.icon('settings')}</button><div class="move-notes">${view.notes}</div>
    <details class="move-breakdown" data-calc-move-details ${view.details ? '' : 'hidden'}><summary class="ui-disclosure">계산 내역${RotomUI.icon('chevron')}</summary><p>${view.details}</p></details></article>`;
}

function powerUiMovePickerMarkup(slot, view) {
  return `<div class="combobox result-move-picker">${RotomUI.trigger(view.pickerContent,{'data-cb-type':'move','data-side':'atk','data-field':`moves.${slot}`,value:view.moveName,title:view.moveName || '기술 선택','aria-label':`기술 ${slot+1}: ${view.moveName || '선택'}`,disabled:view.pickerDisabled},'cb-input cb-trigger move-select')}<div class="combobox-options" role="listbox"></div></div>`;
}

// Assignment stays in the module that owns the live binding.
function setPowerUiStatusTimer(value) { powerUiStatusTimer = value; return value; }

// Assignment stays in the module that owns the live binding.
function setPowerUiMoveSlot(value) { powerUiMoveSlot = value; return value; }

export { powerUiStats, powerUiCategoryNames, powerUiEscape, powerUiType, powerUiMoveSlot, powerUiStatusTimer, powerUiEffectNames, powerUiNamedEffects, powerUiCalculateSlot, powerUiResultNote, powerUiMovePresentation, powerUiMoveMarkup, powerUiMovePickerMarkup, setPowerUiStatusTimer, setPowerUiMoveSlot };
