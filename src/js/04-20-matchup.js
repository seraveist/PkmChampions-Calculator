import { moveSearchTerms, AbilityById, BATTLE_TYPES, ItemById, MOD, MoveById, POKEMON, PokemonById, TYPE_KO, abName, abilityData, escapeHTML, mvName, pkName, pokemonSpriteSlot, renderTrustedHTML, toId, typeEff } from './01-core.js';
import { RotomUI } from './01-10-rotom-ui.js';
import { bindUiTabKeyboard, syncUiTabs } from './01-20-html-structure.js';
import { calcFieldOptionLabel, calcFormGroupForPokemon, calcMatches, calcMoveCategoryLabel, calcSearchText, defaultPokemonAbilityId, sortMovesForCalcSelect, sortPokemonForCalcSelect } from './03-10-calc-state.js';
import { renderToolTypePills } from './03-11-calc-shared-render.js';
import { wirePokemonSelectCombobox, wireSharedComboboxKeyboard } from './03-20-calc-combobox.js';
import { calcRenderMoveOption, calcRenderSimpleMoveOption, calcRenderSimplePokemonOption } from './03-21-calc-combobox-options.js';

/* Team matchup and coverage table.
 * Loaded before 05-init.js by build.mjs alphabetical concatenation.
 */
const matchupSlots = [null, null, null, null, null, null];
const matchupAbilities = ['', '', '', '', '', ''];
const matchupCoverageMoves = Array.from({ length: 6 }, () => [null, null, null, null]);
let matchupMode = 'defense';
const matchupCoverageField = { weather: 'none', terrain: 'none' };
let matchupAttackType = '';


function matchupAbilityIds(pokemon) {
  return [...new Set(Object.values(pokemon?.ab || {})
    .map(name => toId(name))
    .filter(id => id && AbilityById[id]))];
}

function matchupDefaultAbilityId(pokemon) {
  const ids = matchupAbilityIds(pokemon);
  const defaultId = defaultPokemonAbilityId(pokemon);
  return ids.includes(defaultId) ? defaultId : (ids[0] || '');
}

function matchupSelectedAbilityId(slot, pokemon) {
  const abilityIds = matchupAbilityIds(pokemon);
  return abilityIds.includes(matchupAbilities[slot])
    ? matchupAbilities[slot]
    : matchupDefaultAbilityId(pokemon);
}

function matchupFormOptions(pokemon) {
  if (!pokemon) return [];
  const forms = new Map([[pokemon.id, pokemon]]);
  const group = calcFormGroupForPokemon(pokemon);
  group?.forms?.forEach(form => forms.set(form.id, form));

  const isSwitchableForm = pokemon.mega || pokemon.primal || pokemon.battleOnly || pokemon.changesFrom || pokemon.requiredItem;
  const baseId = isSwitchableForm
    ? toId(pokemon.base || pokemon.battleOnly || pokemon.changesFrom)
    : pokemon.id;
  const base = PokemonById[baseId];
  if (base) forms.set(base.id, base);
  POKEMON.forEach(candidate => {
    const candidateSwitches = candidate.mega || candidate.primal || candidate.battleOnly || candidate.changesFrom || candidate.requiredItem;
    if (candidateSwitches && matchupSameFormFamily(pokemon, candidate)) {
      forms.set(candidate.id, candidate);
    }
  });
  return [...forms.values()];
}

function matchupSameFormFamily(left, right) {
  if (!left || !right) return false;
  const familyId = pokemon => toId(
    (pokemon.mega || pokemon.primal || pokemon.battleOnly || pokemon.changesFrom)
      ? (pokemon.base || pokemon.battleOnly || pokemon.changesFrom)
      : (pokemon.base || pokemon.name)
  );
  return familyId(left) === familyId(right);
}

function matchupResolveItemForm(pokemonId, itemId) {
  const pokemon = PokemonById[pokemonId];
  const item = ItemById[itemId];
  if (!pokemon || !item) return pokemonId;

  const megaEntries = Object.entries(item.ms || item.megaStone || {});
  if (megaEntries.length) {
    if (megaEntries.some(([, target]) => toId(target) === pokemonId)) return pokemonId;
    const exact = megaEntries.find(([base]) => toId(base) === pokemonId);
    // A stone can map multiple forms of the same species; do not select the
    // first family member or silently substitute another form.
    const targetId = exact && toId(exact[1]);
    return (targetId && PokemonById[targetId]) ? targetId : pokemonId;
  }

  const requiredForm = POKEMON.find(candidate => (
    toId(candidate.requiredItem) === itemId
    && matchupSameFormFamily(pokemon, candidate)
  ));
  return requiredForm?.id || pokemonId;
}

function matchupSetSlotPokemon(slot, pokemonId, { abilityId = '', itemId = '' } = {}) {
  const previousId = matchupSlots[slot];
  const resolvedId = matchupResolveItemForm(pokemonId, itemId);
  const pokemon = PokemonById[resolvedId];
  if (!pokemon) {
    matchupSlots[slot] = null;
    matchupAbilities[slot] = '';
    matchupCoverageMoves[slot] = [null, null, null, null];
    return;
  }
  matchupSlots[slot] = pokemon.id;
  if (previousId !== pokemon.id) {
    matchupCoverageMoves[slot] = matchupCoverageMoves[slot].map(id => pokemon.ls?.includes(id) ? id : null);
  }
  const abilityIds = matchupAbilityIds(pokemon);
  matchupAbilities[slot] = abilityIds.includes(abilityId)
    ? abilityId
    : matchupDefaultAbilityId(pokemon);
}

// Only rules decidable from the attack type belong in a static type table.
function matchupTypeRule(rule) {
  return Object.keys(rule).every(key => ['types', 'effectiveness', 'mod'].includes(key))
    && (!rule.effectiveness || rule.effectiveness === 'superEffective');
}

function matchupDefenseEffect(type, entry) {
  const pokemon = entry?.pokemon || entry;
  const typeEffect = pokemon ? typeEff(type, pokemon.types) : 1;
  const data = abilityData(entry?.abilityId || '');
  if (typeEffect === 0) return { eff: 0, typeEffect, ability: null };
  const immune = (data.immunities || []).some(rule => matchupTypeRule(rule) && rule.types?.includes(type));
  if (immune || (data.superEffectiveOnly && typeEffect <= 1)) return { eff: 0, typeEffect, ability: data };
  let eff = typeEffect;
  for (const rule of [...(data.defensiveBpMods || []), ...(data.defensiveAttackMods || []), ...(data.defensiveFinalMods || [])]) {
    if (!matchupTypeRule(rule) || (rule.types && !rule.types.includes(type))) continue;
    if (rule.effectiveness === 'superEffective' && typeEffect <= 1) continue;
    const mod = typeof rule.mod === 'number' ? rule.mod : MOD[rule.mod];
    if (Number.isFinite(mod)) eff *= mod / 4096;
  }
  return { eff, typeEffect, ability: eff !== typeEffect ? data : null };
}

function defenseTypeProfile(type, entries, effects = entries.map(entry => matchupDefenseEffect(type, entry).eff)) {
  return {
    type,
    weakCount: effects.filter(eff => eff > 1).length,
    neutralCount: effects.filter(eff => eff === 1).length,
    resistCount: effects.filter(eff => eff > 0 && eff < 1).length,
    immuneCount: effects.filter(eff => eff === 0).length,
  };
}

function coverageSlotMoves(slot) {
  const pokemon = PokemonById[matchupSlots[slot]];
  if (!pokemon) return [];
  return (matchupCoverageMoves[slot] || []).map(id => MoveById[id]).filter(move =>
    move && move.cat !== 'Status' && pokemon.ls?.includes(move.id));
}

function coverageSlotHasType(slot, type) {
  return coverageSlotMoves(slot).some(move => coverageMoveType(slot, move) === type);
}

function coverageMoveType(slot, move, changes = null) {
  const pokemon = PokemonById[matchupSlots[slot]];
  if (!pokemon || !move || move.cat === 'Status') return '';
  const ability = abilityData(matchupSelectedAbilityId(slot, pokemon));
  let type = move.type;
  // Apply the field before ability conversion, in the same order as the calculator.
  const weather = ability.suppressesWeather ? 'none' : matchupCoverageField.weather;
  if (move.typeChangeKind === 'weatherBall') {
    const weatherType = ({ Sun:'Fire', 'Harsh Sunshine':'Fire', Rain:'Water', 'Heavy Rain':'Water', Sand:'Rock', Snow:'Ice' })[weather];
    if (weatherType && type !== weatherType) {
      type = weatherType;
      changes?.push(calcFieldOptionLabel('weather',weather) + ' → ' + TYPE_KO[type]);
    }
  }
  if (move.typeChangeKind === 'terrainPulse' && !pokemon.types.includes('Flying') && ability.grounded !== false) {
    const terrain = matchupCoverageField.terrain;
    const terrainType = ({ Electric:'Electric', Grassy:'Grass', Misty:'Fairy', Psychic:'Psychic' })[terrain];
    if (terrainType && type !== terrainType) {
      type = terrainType;
      changes?.push(calcFieldOptionLabel('terrain',terrain) + ' → ' + TYPE_KO[type]);
    }
  }
  const change = ability.typeChange;
  if (change && type !== change.type && (!change.from || change.from === type) && (!change.flag || move.flags?.[change.flag])) {
    type = change.type;
    changes?.push(abName(ability) + ' → ' + TYPE_KO[type]);
  }
  return type;
}

function coverageCountByType(type, slot = null) {
  if (slot !== null) return coverageSlotHasType(slot, type) ? 1 : 0;
  return matchupCoverageMoves.reduce((sum, _, i) => sum + (coverageSlotHasType(i, type) ? 1 : 0), 0);
}

function renderMatchupModeTabs() {
  const tabs = document.getElementById('matchupModeTabs');
  if (!tabs) return;
  const buttons = tabs.querySelectorAll('.matchup-mode-btn');
  const activeButton = [...buttons].find(btn => btn.dataset.matchupMode === matchupMode) || null;
  syncUiTabs(buttons, activeButton);
  bindUiTabKeyboard(tabs, { selector: '.matchup-mode-btn' });
  buttons.forEach(btn => {
    btn.onclick = () => {
      if (matchupMode === btn.dataset.matchupMode) return;
      matchupMode = btn.dataset.matchupMode;
      renderMatchupModeTabs();
      renderMatchupCoverageInputs();
      renderMatchupTable({ resetEditor: true });
    };
  });
}

function renderMatchupSlots() {
  const container=document.getElementById('matchupSlots');
  if(!container) return;
  renderTrustedHTML(container,matchupSlots.map((id,slot)=>{
    const p=PokemonById[id], forms=matchupFormOptions(p), abilities=matchupAbilityIds(p).map(id=>AbilityById[id]).filter(Boolean);
    const identity = `<span class="matchup-identity"><strong class="picker-label">${escapeHTML(p ? pkName(p) : '포켓몬 선택')}</strong>${p ? `<span class="type-list">${renderToolTypePills(p.types)}</span>` : ''}</span>`;
    const trigger = RotomUI.trigger(`${p ? pokemonSpriteSlot(p,{size:'md'}) : ''}${identity}`,{
      'data-slot':slot,'data-cb-type':'pokemon','data-field':`matchup-pokemon-${slot}`,value:p ? pkName(p) : '',
      'aria-label':`${slot+1}번 포켓몬 선택${p ? ': ' + pkName(p) : ''}`
    },'cb-input cb-trigger matchup-cb-input');
    return `<section class="matchup-slot ui-surface ${p ? 'filled' : ''}" data-slot="${slot}">
      <div class="matchup-slot-head">
        <span class="eyebrow">${String(slot+1).padStart(2,'0')}</span>
        <div class="combobox">${trigger}<div class="combobox-options" role="listbox"></div></div>
        ${p ? `<button type="button" class="ui-button icon-button ui-clear-button matchup-slot-clear" data-slot="${slot}" aria-label="${slot+1}번 포켓몬 비우기">${RotomUI.icon('close')}</button>` : ''}
      </div>
      ${p ? `<div class="matchup-slot-config">${forms.length>1 ? RotomUI.field('폼',RotomUI.select(forms.map(form=>[form.id,pkName(form)]),p.id,{class:'matchup-form-select','data-slot':slot,'aria-label':`${slot+1}번 폼`})) : ''}${RotomUI.field('특성',RotomUI.select(abilities.map(a=>[a.id,abName(a)]),matchupSelectedAbilityId(slot,p),{class:'matchup-ability-select','data-slot':slot,'aria-label':`${slot+1}번 특성`}))}</div>` : ''}</section>`;
  }).join(''));
  wireMatchupSlots();
}

function wireMatchupSlots() {
  const container = document.getElementById('matchupSlots');
  if (!container) return;
  container.querySelectorAll('.matchup-cb-input').forEach(input => {
    const slot = parseInt(input.dataset.slot, 10);
    wirePokemonSelectCombobox(input, {
      getOptions: () => sortPokemonForCalcSelect(POKEMON),
      getCurrentId: () => matchupSlots[slot] || '',
      getDisplayLabel: () => {
        const id = matchupSlots[slot] || '';
        return id && PokemonById[id] ? pkName(PokemonById[id]) : '';
      },
      renderOption: typeof calcRenderSimplePokemonOption === 'function' ? calcRenderSimplePokemonOption : null,
      renderHeader: '',
      wiredKey: 'matchupPokemonWired',
      onSelect: id => {
        if (!id || !PokemonById[id]) return;
        matchupSetSlotPokemon(slot, id);
        renderMatchupSlots();
        renderMatchupCoverageInputs();
        renderMatchupTable();
      },
    });
  });
  container.querySelectorAll('.matchup-form-select').forEach(select => {
    select.addEventListener('change', () => {
      const slot = parseInt(select.dataset.slot, 10);
      matchupSetSlotPokemon(slot, select.value);
      renderMatchupSlots();
      renderMatchupCoverageInputs();
      renderMatchupTable();
    });
  });
  container.querySelectorAll('.matchup-ability-select').forEach(select => {
    select.addEventListener('change', () => {
      const slot = parseInt(select.dataset.slot, 10);
      const pokemon = PokemonById[matchupSlots[slot]];
      matchupAbilities[slot] = matchupAbilityIds(pokemon).includes(select.value)
        ? select.value
        : matchupDefaultAbilityId(pokemon);
      renderMatchupCoverageInputs();
      renderMatchupTable();
    });
  });
  container.querySelectorAll('.matchup-slot-clear').forEach(btn => {
    btn.addEventListener('click', () => {
      const slot = parseInt(btn.dataset.slot, 10);
      matchupSlots[slot] = null;
      matchupAbilities[slot] = '';
      matchupCoverageMoves[slot] = [null, null, null, null];
      renderMatchupSlots();
      renderMatchupCoverageInputs();
      renderMatchupTable();
      container.querySelector(`.matchup-cb-input[data-slot="${slot}"]`)?.focus({preventScroll:true});
    });
  });
}

function coverageMovePool(slot) {
  const p = matchupSlots[slot] ? PokemonById[matchupSlots[slot]] : null;
  const pool = (p?.ls || []).map(id => MoveById[id]).filter(Boolean);
  return sortMovesForCalcSelect(pool.filter(m => m.cat !== 'Status' && m.type && BATTLE_TYPES.includes(m.type)));
}

function matchupMoveMatchesQuery(move, search) {
  return calcMatches(
    search,
    ...moveSearchTerms(move),
    mvName(move),
    move.type,
    TYPE_KO[move.type],
    calcMoveCategoryLabel(move.cat),
    String(move.bp || '')
  );
}

function matchupMoveOptionRows(slot, moveIndex, query) {
  const search = calcSearchText(query);
  const noneOption = { id: '', label: '\uC5C6\uC74C' };
  const noneMatches = calcMatches(search, noneOption.label, 'none') ? [noneOption] : [];
  const matches = coverageMovePool(slot).filter(move => matchupMoveMatchesQuery(move, search));
  const currentId = matchupCoverageMoves[slot]?.[moveIndex] || '';
  return [...noneMatches, ...matches]
    .map(option => (
      typeof calcRenderSimpleMoveOption === 'function'
        ? calcRenderSimpleMoveOption(option, currentId)
        : calcRenderMoveOption(option, currentId)
    ))
    .join('');
}

function renderMatchupCoverageInputs() {
  const container=document.getElementById('matchupCoverageInputs');
  if(!container) return;
  renderMatchupCoverageField();
  if(matchupMode!=='coverage') { renderTrustedHTML(container,''); return; }
  renderTrustedHTML(container,matchupSlots.map((id,slot)=>{
    const p=PokemonById[id];
    if(!p) return '';
    return `<section class="matchup-coverage-card ui-surface"><div class="section-heading"><h3>${escapeHTML(pkName(p))}</h3></div><div class="matchup-move-grid">${matchupCoverageMoves[slot].map((id,moveIndex)=>{
      const m=MoveById[id];
      return `<div class="matchup-move-field"><span class="matchup-move-num">${moveIndex+1}</span><div class="combobox">${RotomUI.trigger(`<span class="picker-label">${escapeHTML(m ? mvName(m) : '기술 선택')}</span><span class="matchup-move-type-slot">${m ? renderToolTypePills([coverageMoveType(slot,m)]) : ''}</span>`,{'data-slot':slot,'data-move-index':moveIndex,'data-cb-type':'move','data-field':`matchup-move-${slot}-${moveIndex}`,value:m ? mvName(m) : '','aria-label':`${pkName(p)} ${moveIndex+1}번 기술`},'ui-field-trigger cb-input cb-trigger matchup-move-input')}<div class="combobox-options" role="listbox"></div></div><button type="button" class="ui-button icon-button ui-clear-button matchup-move-clear" data-slot="${slot}" data-move-index="${moveIndex}" aria-label="${moveIndex+1}번 기술 비우기" ${m ? '' : 'disabled'}>${RotomUI.icon('close')}</button></div>`;
    }).join('')}</div></section>`;
  }).join(''));
  wireMatchupCoverageInputs();
}

function wireMatchupCoverageInputs() {
  const container=document.getElementById('matchupCoverageInputs');
  if(!container) return;
  container.querySelectorAll('.matchup-move-input').forEach(input=>{
    const slot=Number(input.dataset.slot),index=Number(input.dataset.moveIndex),list=input.closest('.combobox')?.querySelector('.combobox-options');
    if(!list) return;
    const combo=wireSharedComboboxKeyboard(input,list,{
      showOptions:query=>renderTrustedHTML(list,matchupMoveOptionRows(slot,index,query) || '<div class="combobox-option empty">검색 결과 없음</div>'),
      onSelect:option=>{
        const id=option.dataset.id || '';
        matchupCoverageMoves[slot][index]=coverageMovePool(slot).some(m=>m.id===id) ? id : null;
        renderMatchupCoverageInputs();renderMatchupTable();
      },
    });
    input.addEventListener('click',()=>combo.open(''));
  });
  container.querySelectorAll('.matchup-move-clear').forEach(button=>button.addEventListener('click',()=>{
    matchupCoverageMoves[Number(button.dataset.slot)][Number(button.dataset.moveIndex)]=null;
    renderMatchupCoverageInputs();renderMatchupTable();
  }));
}

function renderMatchupCoverageField() {
  const box = document.getElementById('matchupCoverageField');
  if (!box) return;
  box.hidden = matchupMode !== 'coverage';
  for (const key of ['weather', 'terrain']) {
    const select = document.getElementById(`matchup-${key}`);
    if (!select) continue;
    select.value = matchupCoverageField[key];
    select.onchange = () => {
      matchupCoverageField[key] = select.value;
      renderMatchupCoverageInputs();
      renderMatchupTable();
    };
  }
}

function renderMatchupLegend() {
  const box=document.getElementById('matchupLegend');
  if(!box) return;
  if(matchupMode==='coverage') {
    box.hidden = true;
    return;
  }
  const conditional=[...new Set(selectedMatchupEntries().filter(({abilityId})=>{
    const data=abilityData(abilityId);
    return data.defenseStatBoosts?.length || [...(data.defensiveAttackMods || []),...(data.defensiveFinalMods || []),...(data.immunities || [])].some(rule=>!matchupTypeRule(rule));
  }).map(({abilityId})=>abName(abilityData(abilityId))))];
  box.hidden = !conditional.length;
  renderTrustedHTML(box, box.hidden ? '' : `<span>조건부 효과 제외 · ${escapeHTML(conditional.join(', '))}</span>`);
}

function selectedMatchupEntries() {
  return matchupSlots
    .map((id, slot) => ({
      slot,
      pokemon: id ? PokemonById[id] : null,
      abilityId: matchupSelectedAbilityId(slot, PokemonById[id]),
    }))
    .filter(entry => entry.pokemon);
}

function renderMatchupTable({ resetEditor = false } = {}) {
  const entries = selectedMatchupEntries();
  const attack = matchupMode === 'coverage';
  const entered = entries.filter(({slot}) => coverageSlotMoves(slot).length).length;
  const editor = document.getElementById('matchupEditor');
  if (resetEditor || !entries.length || (attack && !entered)) editor.open = !entries.length || (attack && !entered);
  document.getElementById('matchupEditorLabel').textContent = attack ? '파티 · 기술 편집' : '파티 편집';
  document.getElementById('matchupEditorCount').textContent = attack ? `기술 입력 ${entered}/${entries.length}` : `${entries.length}마리`;
  document.getElementById('matchupTableTitle').textContent = attack ? '기술 타입별 보유 마릿수' : '방어 일관성';
  document.getElementById('matchupCellDetail').textContent = '';
  document.getElementById('matchupDefense').hidden = attack;
  document.getElementById('matchupAttack').hidden = !attack;
  if (attack) renderCoverageMatchupTable(entries);
  else renderDefenseMatchupTable(entries);
  renderMatchupLegend();
}

function matchupDefenseCell(type, entry, effect, tabStop) {
  const {eff, typeEffect, ability} = effect;
  const cls = eff === 0 ? 'eff-0' : eff >= 4 ? 'eff-4' : eff > 1 ? 'eff-2' : eff === 1 ? 'eff-1' : eff <= 0.25 ? 'eff-025' : 'eff-05';
  const name = pkName(entry.pokemon);
  const rounded = Number(eff.toFixed(3));
  const value = (rounded === eff ? '' : '≈') + rounded + '×';
  const basis = ability ? `타입 ${typeEffect}× → ${abName(ability)} ${value}` : value;
  const info = escapeHTML([TYPE_KO[type], name, basis].join(' · '));
  return `<td class="${cls}" data-value="${eff}"><button type="button" class="matchup-cell${value.length > 5 ? ' long-value' : ''}" data-matchup-info="${info}" aria-label="${info}" title="${info}" tabindex="${tabStop ? 0 : -1}">${value}</button></td>`;
}

function renderDefenseMatchupTable(entries = selectedMatchupEntries()) {
  const head = document.getElementById('matchupHead'), body = document.getElementById('matchupBody');
  if (!head || !body) return;
  document.getElementById('matchupPartyCols').span = entries.length || 1;
  head.hidden = !entries.length;
  const headers = entries.map(({pokemon}) => {
    const name = escapeHTML(pkName(pokemon));
    return `<th scope="col" aria-label="${name}"><button type="button" class="matchup-pokemon-head" data-matchup-info="${name}" aria-label="${name}" title="${name}">${pokemonSpriteSlot(pokemon,{size:'md'})}<span class="matchup-pokemon-name">${name}</span></button></th>`;
  });
  renderTrustedHTML(head, `<tr><th scope="col">공격 타입</th><th scope="col" aria-sort="descending">등배 이상<span class="matchup-sort" aria-hidden="true"> ↓</span></th>${headers.join('')}</tr>`);
  if (!entries.length) {
    renderTrustedHTML(body, '<tr><td colspan="3" class="empty-state-cell">포켓몬을 선택하세요.</td></tr>');
    return;
  }
  const rows = BATTLE_TYPES.map(type => {
    const effects = entries.map(entry => matchupDefenseEffect(type, entry));
    const {weakCount, neutralCount} = defenseTypeProfile(type, entries, effects.map(effect => effect.eff));
    return {type, effects, weakCount, through: weakCount + neutralCount};
  });
  rows.sort((a,b) => b.through - a.through || b.weakCount - a.weakCount);
  renderTrustedHTML(body, rows.map(({type, effects, through}, index) => {
    const cells = entries.map((entry,i) => matchupDefenseCell(type, entry, effects[i], index === 0 && i === 0));
    return `<tr><th scope="row"><span class="type-pill matchup-table-type t-${type}">${TYPE_KO[type]}</span></th><td class="summary">${through}/${entries.length}</td>${cells.join('')}</tr>`;
  }).join(''));
}

function coverageHolders(type, entries) {
  return entries.flatMap(({slot,pokemon}) => {
    const moves = [...new Set(coverageSlotMoves(slot).filter(move => coverageMoveType(slot,move) === type))];
    return moves.length ? [{slot,pokemon,moves}] : [];
  });
}

function renderMatchupAttackDetail(holders) {
  const target = document.getElementById('matchupAttackDetail');
  const rows = holders.map(({slot,pokemon,moves}) => {
    const labels = moves.map(move => {
      const changes = [];
      coverageMoveType(slot,move,changes);
      const reason = changes.length ? ` <small class="muted">(${escapeHTML(changes.join(' · '))})</small>` : '';
      return escapeHTML(mvName(move)) + reason;
    });
    return `<tr><th scope="row">${escapeHTML(pkName(pokemon))}</th><td>${labels.join(' · ')}</td></tr>`;
  });
  const type = TYPE_KO[matchupAttackType];
  const result = rows.length
    ? `<table aria-label="${type} 기술 보유 포켓몬" class="ui-data-table data-table"><tbody>${rows.join('')}</tbody></table>`
    : '<div class="ui-empty">입력된 기술 없음</div>';
  renderTrustedHTML(target, `<div class="section-heading"><h3>${type} 기술</h3></div><div class="ui-surface">${result}</div>`);
}

function renderCoverageMatchupTable(entries = selectedMatchupEntries()) {
  const grid = document.getElementById('matchupAttackTypes');
  if (!entries.some(({slot}) => coverageSlotMoves(slot).length)) {
    const message = entries.length ? '공격 기술을 입력하세요.' : '포켓몬을 선택하고 공격 기술을 입력하세요.';
    renderTrustedHTML(grid, `<div class="ui-empty">${message}</div>`);
    renderTrustedHTML(document.getElementById('matchupAttackDetail'),'');
    return;
  }
  const types = BATTLE_TYPES.map(type => ({type, holders:coverageHolders(type,entries)}));
  if (!matchupAttackType) matchupAttackType = types.find(row => row.holders.length).type;
  renderTrustedHTML(grid, types.map(({type,holders}) => {
    const count = holders.length;
    return `<button type="button" class="ui-button ui-button--filter ui-select-trigger matchup-type-choice" data-attack-type="${type}" aria-pressed="${type === matchupAttackType}" aria-label="${TYPE_KO[type]} 기술 보유 ${count}마리">${renderToolTypePills([type])}<b>${count}</b></button>`;
  }).join(''));
  renderMatchupAttackDetail(types.find(row => row.type === matchupAttackType).holders);
}

let bind0420MatchupBound = false;
function bind0420Matchup() {
  if (bind0420MatchupBound || typeof document === 'undefined' || !document.getElementById) return;
  const grid = document.getElementById('matchupAttackTypes');
  const table = document.getElementById('matchupTable');
  if (!grid?.addEventListener || !table?.addEventListener) return;
  bind0420MatchupBound = true;
  grid.addEventListener('click', event => {
    const choice = event.target.closest('[data-attack-type]');
    if (!choice) return;
    matchupAttackType = choice.dataset.attackType;
    grid.querySelectorAll('[data-attack-type]').forEach(button => button.setAttribute('aria-pressed',String(button === choice)));
    renderMatchupAttackDetail(coverageHolders(matchupAttackType,selectedMatchupEntries()));
  });
  const showCell = event => {
    const button = event.target.closest('[data-matchup-info]');
    if (!button) return;
    document.getElementById('matchupCellDetail').textContent = button.dataset.matchupInfo;
    if (button.classList.contains('matchup-cell') && button.tabIndex !== 0) {
      table.querySelector('.matchup-cell[tabindex="0"]')?.setAttribute('tabindex','-1');
      button.tabIndex = 0;
    }
  };
  table.addEventListener('focusin',showCell);
  table.addEventListener('click',showCell);
  table.addEventListener('keydown',event => {
    const button = event.target.closest('.matchup-cell');
    const step = {ArrowUp:[-1,0],ArrowDown:[1,0],ArrowLeft:[0,-1],ArrowRight:[0,1]}[event.key];
    if (!button || !step) return;
    event.preventDefault();
    const cell = button.closest('td');
    const next = table.rows[cell.parentElement.rowIndex + step[0]]?.cells[cell.cellIndex + step[1]];
    next?.querySelector('.matchup-cell')?.focus();
  });
}

export { matchupSlots, matchupAbilities, matchupCoverageMoves, matchupMode, matchupCoverageField, matchupAbilityIds, matchupDefaultAbilityId, matchupSelectedAbilityId, matchupFormOptions, matchupSameFormFamily, matchupResolveItemForm, matchupSetSlotPokemon, matchupTypeRule, matchupDefenseEffect, defenseTypeProfile, coverageSlotMoves, coverageSlotHasType, coverageMoveType, coverageCountByType, renderMatchupModeTabs, renderMatchupSlots, wireMatchupSlots, coverageMovePool, matchupMoveMatchesQuery, matchupMoveOptionRows, renderMatchupCoverageInputs, wireMatchupCoverageInputs, renderMatchupCoverageField, renderMatchupLegend, renderMatchupTable, selectedMatchupEntries, renderDefenseMatchupTable, renderCoverageMatchupTable, bind0420MatchupBound, bind0420Matchup };
