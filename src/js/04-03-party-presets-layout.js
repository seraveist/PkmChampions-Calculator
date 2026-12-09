import { AbilityById, ItemById, MoveById, NATURE_BY_ID, PokemonById, STATS, abName, escapeHTML, itName, mvName, pkName, pokemonSpriteSlot } from './01-core.js';
import { RotomUI, uiStatTable } from './01-10-rotom-ui.js';
import { calcNatureLabel, makeSideState } from './03-10-calc-state.js';
import { renderToolTypePills } from './03-11-calc-shared-render.js';
import { PARTY_PRESET_LABELS, PARTY_PRESET_MAX_NAME_LENGTH, normalizePartyPresetName, partyPresetCollapsedParties, partyPresetExpandedSlots, partyPresetFilledMembers, partyPresetSlotCollapseKey } from './04-00-party-presets-state.js';

function partyPresetCurrentLabel(type, member, moveIndex = null) {
  if (type === 'pokemon') return member.pokemon && PokemonById[member.pokemon] ? pkName(PokemonById[member.pokemon]) : '';
  if (type === 'ability') return member.ability && AbilityById[member.ability] ? abName(AbilityById[member.ability]) : '없음';
  if (type === 'item') return member.item && ItemById[member.item] ? itName(ItemById[member.item]) : '없음';
  if (type === 'nature') return calcNatureLabel(NATURE_BY_ID[member.nature]);
  if (type === 'move') {
    const id = member.moves?.[moveIndex] || '';
    return id && MoveById[id] ? mvName(MoveById[id]) : '';
  }
  return '';
}

function partyPresetComboboxHtml({partyIndex,slotIndex,type,value,label='',moveIndex=''}) {
  const attrs={'data-party-index':partyIndex,'data-slot-index':slotIndex,'data-preset-field':type,'data-cb-type':type,'data-value':value || '',...(moveIndex!=='' ? {'data-move-index':moveIndex} : {})};
  if(type==='pokemon') return `<div class="combobox party-preset-combobox">${RotomUI.trigger(`<span class="picker-label">${escapeHTML(label || '포켓몬 선택')}</span>`,{...attrs,value:label,'aria-label':`포켓몬 ${slotIndex+1}`},'cb-input cb-trigger party-preset-input')}<div class="combobox-options" role="listbox"></div></div>`;
  const names={ability:'특성',item:'도구',nature:'성격',move:`기술 ${Number(moveIndex)+1}`};
  return RotomUI.picker(names[type],label,{...attrs,class:'party-preset-input'},'party-preset-combobox');
}

function renderPartyPresetSlot(member,partyIndex,slotIndex,clearedSlot) {
  const p=PokemonById[member.pokemon],collapsed=p && !partyPresetExpandedSlots.has(partyPresetSlotCollapseKey(partyIndex,slotIndex));
  const total=STATS.reduce((sum,stat)=>sum+(member.evs?.[stat] || 0),0);
  const attrs=`data-party-index="${partyIndex}" data-slot-index="${slotIndex}"`;
  const detailId=`party-${partyIndex}-slot-${slotIndex}`;
  const detailAction = collapsed ? '상세 펼치기' : '상세 접기';
  const side=p && {...makeSideState(member.pokemon),evs:member.evs,nature:member.nature};
  return `<section class="party-preset-slot ui-surface${p ? ' filled' : ''}${collapsed ? ' collapsed' : ''}" ${attrs}>
    <div class="party-preset-slot-head">
      <span class="party-preset-slot-label">${slotIndex+1}</span>
      ${p ? `<button type="button" class="ui-button icon-button party-preset-slot-toggle" ${attrs} data-party-slot-toggle aria-label="${escapeHTML(pkName(p))} ${detailAction}" title="${detailAction}" aria-expanded="${!collapsed}" aria-controls="${detailId}">${RotomUI.icon('details')}</button>${pokemonSpriteSlot(p)}` : ''}
      ${partyPresetComboboxHtml({partyIndex,slotIndex,type:'pokemon',value:member.pokemon,label:partyPresetCurrentLabel('pokemon',member)})}
      ${p ? `<button type="button" class="ui-button icon-button ui-clear-button party-preset-clear" ${attrs} aria-label="포켓몬 ${slotIndex+1} 비우기">${RotomUI.icon('close')}</button>` : ''}
    </div>
    ${!p && clearedSlot?.partyIndex === partyIndex && clearedSlot.slotIndex === slotIndex ? '<button type="button" class="ui-label-action" data-undo-cleared-slot>비우기 되돌리기</button>' : ''}
    ${p ? `<div class="party-preset-detail" id="${detailId}" ${collapsed ? 'hidden' : ''}>
      <div class="section-heading">${renderToolTypePills(p.types)}<span class="budget">노력치 <strong>${total}</strong> / 66</span></div>
      <div class="attributes">${['ability','item','nature'].map(type=>partyPresetComboboxHtml({partyIndex,slotIndex,type,value:member[type],label:partyPresetCurrentLabel(type,member)})).join('')}</div>
      ${uiStatTable(side,{evAttr:'data-preset-ev',evAttrs:{class:'party-preset-ev-input','data-party-index':partyIndex,'data-slot-index':slotIndex},base:false,label:`포켓몬 ${slotIndex+1} 능력치`})}
      <div class="party-preset-move-row">${[0,1,2,3].map(moveIndex=>partyPresetComboboxHtml({partyIndex,slotIndex,type:'move',value:member.moves[moveIndex],label:partyPresetCurrentLabel('move',member,moveIndex),moveIndex})).join('')}</div>
    </div>` : ''}
  </section>`;
}

function partyPresetRoster(party, index, clearedSlot, availableOpen) {
  const members = [], available = [];
  party.members.forEach((member,slot) => {
    const isCleared = clearedSlot?.partyIndex === index && clearedSlot.slotIndex === slot;
    const group = PokemonById[member.pokemon] || isCleared ? members : available;
    group.push(renderPartyPresetSlot(member,index,slot,clearedSlot));
  });
  const grid = cards => '<div class="party-preset-slot-grid">' + cards.join('') + '</div>';
  if (!members.length) return grid(available);
  return grid(members) + (available.length ? `<details class="party-preset-available" data-available-party="${index}" ${availableOpen ? 'open' : ''}>
    <summary class="ui-disclosure">포켓몬 추가 ${RotomUI.icon('chevron')}</summary>${grid(available)}
  </details>` : '');
}

function partyPresetPartyFrame(party, index, filled, clearedSlot, availableOpen) {
  const collapsed = partyPresetCollapsedParties.get(index) ?? (filled === 0);
  const name = escapeHTML(normalizePartyPresetName(party.name,index));
  const bodyId = 'party-slots-' + index;
  return `<section class="party-preset-party ui-surface${filled ? ' populated' : ''}${collapsed ? ' collapsed' : ''}" data-party-index="${index}" aria-label="${name}">
    <div class="party-preset-party-head">
      <div class="party-preset-party-title">
        <button type="button" class="ui-button icon-button" data-party-toggle="${index}" aria-label="파티 ${index+1} ${collapsed ? '펼치기' : '접기'}" aria-expanded="${!collapsed}" aria-controls="${bodyId}">${RotomUI.icon('chevron')}</button>
        <input type="text" class="ui-control party-preset-name-input" data-party-name-index="${index}" value="${name}" maxlength="${PARTY_PRESET_MAX_NAME_LENGTH}" aria-label="파티 ${index+1} 이름">
        <span class="party-preset-party-count">${filled}/6</span>
      </div>
      ${collapsed ? '' : `<div class="party-preset-party-actions">
        <button type="button" class="ui-label-action party-preset-party-action" data-party-showdown-import="${index}">텍스트 가져오기</button>
        ${filled ? `<button type="button" class="ui-label-action party-preset-party-action" data-party-showdown-export="${index}">텍스트 내보내기</button>
          <button type="button" class="ui-label-action party-preset-party-action" data-party-image-export="${index}">${PARTY_PRESET_LABELS.imageExport}</button>` : ''}
      </div>`}
    </div>
    <div class="party-preset-roster" id="${bodyId}" ${collapsed ? 'hidden' : ''}>
      ${collapsed ? '' : partyPresetRoster(party,index,clearedSlot,availableOpen)}
    </div>
  </section>`;
}

function partyPresetListMarkup(parties, clearedSlot, emptyOpen, available) {
  const populated = [], empty = [];
  parties.forEach((party,index) => {
    const count = partyPresetFilledMembers(party).length;
    // Keep the last cleared slot in reach until the user can undo it.
    const group = count || clearedSlot?.partyIndex === index ? populated : empty;
    group.push(partyPresetPartyFrame(party,index,count,clearedSlot,available.has(index)));
  });
  const emptyGroup = empty.length ? `<details class="party-preset-empty-group" ${(emptyOpen ?? !populated.length) ? 'open' : ''}>
    <summary class="ui-disclosure">빈 파티 (${empty.length}) ${RotomUI.icon('chevron')}</summary>
    <div class="party-preset-empty-list">${empty.join('')}</div>
  </details>` : '';
  return populated.join('') + emptyGroup;
}

export { partyPresetCurrentLabel, partyPresetComboboxHtml, renderPartyPresetSlot, partyPresetListMarkup };
