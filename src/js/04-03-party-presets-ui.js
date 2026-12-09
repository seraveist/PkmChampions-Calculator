import { confirmUiReplacement } from './01-18-confirm.js';
import { moveSearchTerms, MOVES, MoveById, POKEMON, PokemonById, STATS, escapeHTML, mvName, pkName, pokemonSpriteSlot, renderTrustedHTML } from './01-core.js';
import { partyPresetCurrentLabel, partyPresetComboboxHtml, renderPartyPresetSlot, partyPresetListMarkup } from './04-03-party-presets-layout.js';
import { RotomUI } from './01-10-rotom-ui.js';
import { calcMatches, calcSearchText, sortMovesForCalcSelect, sortPokemonForCalcSelect } from './03-10-calc-state.js';
import { uiWirePickerDialog } from './03-19-picker-dialog.js';
import { calcAbilityOptionDataForPokemon, calcItemOptionData, calcNatureOptionData } from './03-20-calc-combobox.js';
import { calcComboboxHeaderHtml, calcRenderComboboxOption } from './03-21-calc-combobox-options.js';
import { PARTY_PRESET_LABELS, PARTY_PRESET_MAX_NAME_LENGTH, blankPartyPresetMember, exportPartyPresetJson, importPartyPresetJsonFile, normalizePartyPresetName, configurePartyPresetUi, refreshPartyPresetFromDisk, PARTY_PRESET_STORAGE_KEY, partyPresetCollapsedParties, partyPresetCopyOrDownload, partyPresetData, partyPresetExpandedSlots, partyPresetFilledMembers, partyPresetFocusLayer, partyPresetMember, partyPresetMemberClone, partyPresetModalReady, partyPresetModalReturnFocus, partyPresetPickerReturnFocus, partyPresetPickerTarget, partyPresetRestoreFocus, partyPresetSlotCollapseKey, partyPresetTextReturnFocus, partyPresetTextState, savePartyPresetData, undoPartyPresetImport, updatePartyPresetBackupControls, setPartyPresetModalReady, setPartyPresetModalReturnFocus, setPartyPresetPickerReturnFocus, setPartyPresetPickerTarget, setPartyPresetStatus, setPartyPresetTextReturnFocus, setPartyPresetTextState } from './04-00-party-presets-state.js';
import { saveCalcMemberToParty, importPartyPresetShowdownText, partyPresetApplyPartyToMatchup, partyPresetApplyPickerMember, partyPresetDefaultAbility, partyPresetDefaultItem, partyPresetExportShowdownParty } from './04-02-party-presets-integration.js';

/* Party presets: modal UI and events. */
function partyPresetMovePool(pokemonId) {
  const pokemon = PokemonById[pokemonId];
  const pool = pokemon ? (pokemon.ls || []).map(id => MoveById[id]).filter(Boolean) : MOVES;
  return sortMovesForCalcSelect(pool);
}

function partyPresetSearch(query, ...terms) {
  const needle = calcSearchText(query).trim();
  if (!needle) return true;
  return calcMatches(needle, ...terms);
}


function partyPresetOptions(type, member, query) {
  if (type === 'pokemon') {
    return sortPokemonForCalcSelect(POKEMON)
      .filter(p => partyPresetSearch(query, pkName(p), p.name, ...(p.aliases || [])));
  }
  if (type === 'ability') {
    return calcAbilityOptionDataForPokemon(member.pokemon, member.ability, { includeEmpty: true })
      .filter(option => partyPresetSearch(query, option.id, option.label, option.sub));
  }
  if (type === 'item') {
    return calcItemOptionData({ includeEmpty: true })
      .filter(option => partyPresetSearch(query, option.id, option.label, option.sub));
  }
  if (type === 'nature') {
    return calcNatureOptionData()
      .filter(option => partyPresetSearch(query, option.id, option.label, option.sub));
  }
  if (type === 'move') {
    const empty = [{ id: '', label: '없음' }];
    return [...empty, ...partyPresetMovePool(member.pokemon)]
      .filter(option => partyPresetSearch(query, option.label, ...moveSearchTerms(option)));
  }
  return [];
}

function renderPartyPresetOptions(type, member, query, currentId) {
  const options=partyPresetOptions(type,member,query);
  return calcComboboxHeaderHtml(type)+(options.length ? options.map(option=>calcRenderComboboxOption(type,option,currentId)).join('') : '<div class="combobox-option empty">검색 결과 없음</div>');
}

let lastClearedPartySlot = null;

function renderPartyPresetModal({ opening = false } = {}) {
  ensurePartyPresetModal();
  const body = document.getElementById('partyPresetBody');
  if (!body) return;
  const emptyOpen = opening ? undefined : body.querySelector('.party-preset-empty-group')?.open;
  const available = new Set(opening ? [] : [...body.querySelectorAll('[data-available-party][open]')].map(el => Number(el.dataset.availableParty)));
  renderTrustedHTML(body, partyPresetListMarkup(partyPresetData.parties,lastClearedPartySlot,emptyOpen,available));
  wirePartyPresetInputs();
  updatePartyPresetBackupControls();
}

function ensurePartyPresetModal() {
  if (document.getElementById('partyPresetModal')) return;
  const modal = document.createElement('dialog');
  modal.id = 'partyPresetModal';
  modal.className = 'ui-dialog ui-surface party-preset-modal-backdrop';
  modal.setAttribute('aria-labelledby','partyPresetTitle');
  modal.hidden = true;
  renderTrustedHTML(modal, `
    <div class="party-preset-modal">
      <div class="dialog-heading party-preset-modal-head">
        <div class="party-preset-heading"><h2 id="partyPresetTitle">파티 프리셋</h2>
          <p class="party-preset-backup-note" id="partyPresetBackupNote">이 브라우저에 자동 저장</p></div>
        <div class="party-preset-modal-actions">
          <button type="button" class="ui-label-action party-preset-action" id="partyPresetUndoImport" hidden disabled>가져오기 되돌리기</button>
          <button type="button" class="ui-label-action party-preset-action" id="partyPresetImport">전체 복원 (JSON)</button>
          <button type="button" class="ui-label-action party-preset-action" id="partyPresetExport">전체 백업 (JSON)</button>
          <input type="file" id="partyPresetImportFile" accept=".json,application/json" hidden>
        </div>
        <button type="button" class="ui-button icon-button party-preset-close" aria-label="닫기" id="partyPresetClose">${RotomUI.icon('close')}</button>
      </div>
      <p class="party-preset-status" id="partyPresetStatus" aria-live="polite"></p>
      <p class="party-preset-storage-warning" id="partyPresetStorageWarning" role="status" aria-live="polite" hidden></p>
      <div class="party-preset-modal-body ui-frame-body ui-subframe-stack" id="partyPresetBody"></div>
      <dialog class="ui-dialog ui-surface party-preset-text-dialog" id="partyPresetTextDialog" role="dialog" aria-modal="true" aria-labelledby="partyPresetTextTitle" hidden>
        <div class="party-preset-text-card">
          <div class="dialog-heading party-preset-text-head">
            <h2 id="partyPresetTextTitle">Showdown 텍스트</h2>
            <button type="button" class="ui-button icon-button party-preset-close" aria-label="닫기" id="partyPresetTextClose">${RotomUI.icon('close')}</button>
          </div>
          <p id="partyPresetEvGuide"></p>
          <textarea aria-describedby="partyPresetEvGuide" id="partyPresetTextArea" class="ui-control party-preset-textarea" aria-labelledby="partyPresetTextTitle" spellcheck="false"></textarea>
        <p class="party-preset-status" id="partyPresetTextStatus" role="status"></p>
          <div class="party-preset-text-actions">
            <button type="button" class="ui-label-action ui-btn-primary party-preset-action" id="partyPresetTextApply">가져오기 적용</button>
            <button type="button" class="ui-label-action party-preset-action" id="partyPresetTextCopy">복사</button>
          </div>
        </div>
      </dialog>
    </div>
  `);
  document.body.appendChild(modal);
}

function confirmPartyPresetReplacement(options) {
  return confirmUiReplacement(options);
}

function openPartyPresetModal() {
  refreshPartyPresetFromDisk();
  partyPresetCollapsedParties.clear();
  partyPresetExpandedSlots.clear();
  renderPartyPresetModal({ opening:true });
  const modal = document.getElementById('partyPresetModal');
  if (!modal) return;
  setPartyPresetModalReturnFocus(document.activeElement);
  setPartyPresetStatus('');
  modal.hidden = false;
  if(!modal.open) modal.showModal();
  modal.scrollTop = 0;
  document.getElementById('partyPresetBody')?.scrollTo({ top: 0, left: 0 });
  document.body.classList.add('party-preset-open');
  partyPresetFocusLayer(modal.querySelector('.party-preset-modal'), document.getElementById('partyPresetClose'));
}

function closePartyPresetModal() {
  lastClearedPartySlot = null;
  const modal = document.getElementById('partyPresetModal');
  if (!modal) return;
  closePartyPresetTextDialog({ restoreFocus: false });
  modal.close();
  modal.hidden = true;
  document.body.classList.remove('party-preset-open');
  const returnFocus = partyPresetModalReturnFocus;
  setPartyPresetModalReturnFocus(null);
  partyPresetRestoreFocus(returnFocus);
}

function ensurePartyPresetPickerModal() {
  if (document.getElementById('partyPresetPickerModal')) return;
  const modal = document.createElement('dialog');
  modal.id = 'partyPresetPickerModal';
  modal.className = 'ui-dialog ui-surface party-preset-picker-backdrop';
  modal.setAttribute('aria-labelledby','partyPresetPickerTitle');
  modal.hidden = true;
  renderTrustedHTML(modal, `
    <div class="party-preset-picker">
      <div class="dialog-heading party-preset-picker-head">
        <div>

          <h2 id="partyPresetPickerTitle">불러오기</h2>
        </div>
        <button type="button" class="ui-button icon-button party-preset-close" aria-label="닫기" id="partyPresetPickerClose">${RotomUI.icon('close')}</button>
      </div>
      <div class="party-preset-picker-body ui-frame-body ui-subframe-stack" id="partyPresetPickerBody"></div>
    </div>
  `);
  document.body.appendChild(modal);
}

function partyPresetPickerMode(target) {
  if (target === 'save:atk' || target === 'save:def') return 'save';
  return target === 'matchup' ? 'party' : 'member';
}

function partyPresetLoadHint(member, peers) {
  if (!peers?.length || peers.length < 2) return '';
  const parts = [];
  let matches = peers.filter(peer => peer !== member);
  for (const field of ['item','nature','ability']) {
    const label = partyPresetCurrentLabel(field,member);
    if (matches.some(peer => partyPresetCurrentLabel(field,peer) !== label)) {
      parts.push(field === 'item' && !member.item ? '도구 없음' : label);
      matches = matches.filter(peer => partyPresetCurrentLabel(field,peer) === label);
    }
  }
  for (let i = 0; i < 4 && matches.length; i++) {
    const move = member.moves?.[i] || '';
    if (matches.some(peer => (peer.moves?.[i] || '') !== move)) {
      parts.push(partyPresetCurrentLabel('move',member,i) || (i+1) + '번 기술 없음');
      matches = matches.filter(peer => (peer.moves?.[i] || '') === move);
    }
  }
  const stats = {hp:'HP',atk:'공격',def:'방어',spa:'특공',spd:'특방',spe:'속도'};
  for (const stat of STATS) {
    const points = member.evs?.[stat] || 0;
    if (matches.some(peer => (peer.evs?.[stat] || 0) !== points)) {
      parts.push(stats[stat] + ' ' + points);
      matches = matches.filter(peer => (peer.evs?.[stat] || 0) === points);
    }
  }
  return parts.join(' · ');
}

function renderPartyPresetPicker() {
  ensurePartyPresetPickerModal();
  const body = document.getElementById('partyPresetPickerBody');
  const title = document.getElementById('partyPresetPickerTitle');
  if (!body || !title) return;
  const mode = partyPresetPickerMode(partyPresetPickerTarget);
  title.textContent = mode === 'save' ? '파티에 저장할 슬롯 선택' : mode === 'party' ? '파티 불러오기' : '포켓몬 불러오기';

  if (mode !== 'save' && !partyPresetData.parties.some(p => partyPresetFilledMembers(p).length)) {
    renderTrustedHTML(body, '<p class="party-preset-picker-empty">저장된 포켓몬 없음</p>');
    return;
  }
  if (mode === 'party') {
    renderTrustedHTML(body, `
      <section class="party-preset-picker-section party-preset-picker-party-section ui-surface">
        <div class="party-preset-picker-party-grid">
          ${partyPresetData.parties.map((party, partyIndex) => {
            const members = partyPresetFilledMembers(party);
            if (!members.length) return '';
            const labels = members.map(entry => pkName(PokemonById[entry.member.pokemon])).join(' · ');
            return `
              <button type="button" class="ui-button party-preset-picker-party" data-party-picker-party="${partyIndex}">
                <span class="party-preset-picker-sprite-row" aria-hidden="true">
                  ${members.map(entry => pokemonSpriteSlot(PokemonById[entry.member.pokemon], { size: 'sm', className: 'party-preset-picker-sprite' })).join('')}
                </span>
                <b>${escapeHTML(normalizePartyPresetName(party.name, partyIndex))}</b>
                <span>${escapeHTML(labels)}</span>
              </button>
            `;
          }).join('')}
        </div>
      </section>
    `);
    return;
  }

  const savedMembers = partyPresetData.parties.map(partyPresetFilledMembers);
  const loadGroups = new Map();
  if (mode !== 'save') {
    for (const members of savedMembers) {
      for (const {member} of members) {
        if (!loadGroups.has(member.pokemon)) loadGroups.set(member.pokemon,[]);
        loadGroups.get(member.pokemon).push(member);
      }
    }
  }
  renderTrustedHTML(body, partyPresetData.parties.map((party, partyIndex) => {
    const members = mode === 'save' ? party.members.map((member, slotIndex) => ({ member, slotIndex })) : savedMembers[partyIndex];
    if (!members.length) return '';
    return `
      <section class="party-preset-picker-section ui-surface">
        <div class="party-preset-picker-section-head">${escapeHTML(normalizePartyPresetName(party.name, partyIndex))}</div>
        <div class="party-preset-picker-member-grid">
          ${members.map(({ member, slotIndex }) => {
            const pokemon = PokemonById[member.pokemon];
            const hint = partyPresetLoadHint(member,loadGroups.get(member.pokemon));
            return `
              <button type="button" class="ui-button party-preset-picker-member" data-party-picker-party="${partyIndex}" data-party-picker-slot="${slotIndex}">
                ${pokemonSpriteSlot(pokemon, { className: 'party-preset-picker-member-sprite' })}
                <span>슬롯 ${slotIndex + 1}</span>
                <b>${pokemon ? escapeHTML(pkName(pokemon)) : '빈 슬롯'}</b>
                ${hint ? `<small class="party-preset-load-hint">${escapeHTML(hint)}</small>` : ''}
              </button>
            `;
          }).join('')}
        </div>
      </section>
    `;
  }).join(''));
}

function openPartyPresetPicker(target, trigger = document.activeElement) {
  refreshPartyPresetFromDisk();
  ensurePartyPresetPickerModal();
  setPartyPresetPickerReturnFocus(trigger);
  setPartyPresetPickerTarget(target || '');
  renderPartyPresetPicker();
  const modal = document.getElementById('partyPresetPickerModal');
  if (!modal) return;
  modal.hidden = false;
  if(!modal.open) modal.showModal();
  modal.scrollTop = 0;
  document.getElementById('partyPresetPickerBody')?.scrollTo({ top: 0, left: 0 });
  document.body.classList.add('party-preset-open');
  partyPresetFocusLayer(modal.querySelector('.party-preset-picker'), document.getElementById('partyPresetPickerClose'));
}

function closePartyPresetPicker() {
  const modal = document.getElementById('partyPresetPickerModal');
  if (modal) { modal.close();modal.hidden = true; }
  setPartyPresetPickerTarget('');
  if (document.getElementById('partyPresetModal')?.hidden !== false) {
    document.body.classList.remove('party-preset-open');
  }
  const trigger = partyPresetPickerReturnFocus;
  setPartyPresetPickerReturnFocus(null);
  const target = trigger?.dataset?.partyImportTarget;
  const returnFocus = trigger?.isConnected || !target ? trigger
    : document.querySelector(`[data-party-import-target="${CSS.escape(target)}"]`);
  partyPresetRestoreFocus(returnFocus);
}

let partySlotSavePending = false;
async function saveCalcPartySlot(partyIndex, slotIndex) {
  if (partySlotSavePending) return;
  partySlotSavePending = true;
  try {
    const result = await saveCalcMemberToParty(partyPresetPickerTarget.split(':')[1], partyIndex, slotIndex, confirmPartyPresetReplacement);
    if (result === 'cancelled') return;
    if (result !== 'saved') {
      renderPartyPresetPicker();
      document.getElementById('partyPresetPickerTitle').textContent = result === 'changed'
        ? '슬롯이 변경되었습니다. 저장할 슬롯을 다시 선택해 주세요.'
        : '슬롯을 저장하지 못했습니다. 파티를 확인해 주세요.';
      return;
    }
    closePartyPresetPicker();
    const status = document.getElementById('calculation-status');
    if (status) status.textContent = '파티 ' + (partyIndex + 1) + ' · 슬롯 ' + (slotIndex + 1) + ' 저장';
  } finally {
    partySlotSavePending = false;
  }
}

function applyPartyPresetPickerSelection(partyIndex, slotIndex = null) {
  if (partyPresetPickerMode(partyPresetPickerTarget) === 'save') return saveCalcPartySlot(partyIndex, slotIndex);
  let applied = false;
  if (partyPresetPickerMode(partyPresetPickerTarget) === 'party') {
    applied = partyPresetApplyPartyToMatchup(partyIndex);
  } else {
    applied = partyPresetApplyPickerMember(
      partyPresetPickerTarget,
      partyPresetMemberClone(partyPresetData.parties?.[partyIndex]?.members?.[slotIndex])
    );
  }
  if (applied) closePartyPresetPicker();
}

function openPartyPresetTextDialog(partyIndex, mode) {
  const dialog = document.getElementById('partyPresetTextDialog');
  const title = document.getElementById('partyPresetTextTitle');
  const area = document.getElementById('partyPresetTextArea');
  const applyButton = document.getElementById('partyPresetTextApply');
  const copyButton = document.getElementById('partyPresetTextCopy');
  if (!dialog || !title || !area) return;

  setPartyPresetStatus();
  setPartyPresetTextReturnFocus(document.activeElement);
  setPartyPresetTextState({ partyIndex, mode });
  const partyName = partyPresetData.parties?.[partyIndex]?.name || `파티 ${partyIndex + 1}`;
  const isExport = mode === 'export';
  title.textContent = `${partyName} Showdown 텍스트 ${isExport ? '내보내기' : '가져오기'}`;
  area.value = isExport ? partyPresetExportShowdownParty(partyIndex) : '';
  document.getElementById('partyPresetEvGuide').textContent = isExport ? 'EVs · 챔피언스 포인트' : 'EVs · 챔피언스 포인트 (능력당 32, 합계 66). 일반 EV 환산 없음 · 초과 시 능력치 순서로 제한';
  area.placeholder = isExport ? '' : 'Showdown 텍스트 붙여넣기';
  area.readOnly = isExport;
  if (applyButton) applyButton.hidden = isExport;
  if (copyButton) copyButton.hidden = !isExport;
  dialog.hidden = false;
  if(!dialog.open) dialog.showModal();
  requestAnimationFrame(() => {
    area.focus();
    if (isExport) area.select();
  });
}

function closePartyPresetTextDialog({ restoreFocus = true } = {}) {
  const dialog = document.getElementById('partyPresetTextDialog');
  if (dialog) { dialog.close();dialog.hidden = true; }
  const returnFocus = partyPresetTextReturnFocus;
  setPartyPresetTextReturnFocus(null);
  if (restoreFocus) {
    const { partyIndex, mode } = partyPresetTextState;
    const trigger = document.querySelector('[data-party-showdown-' + mode + '="' + partyIndex + '"]');
    partyPresetRestoreFocus(returnFocus?.isConnected ? returnFocus : trigger);
  }
}

async function applyPartyPresetTextImport() {
  const area = document.getElementById('partyPresetTextArea');
  if (!area) return;
  if (await importPartyPresetShowdownText(partyPresetTextState.partyIndex, area.value)) {
    closePartyPresetTextDialog();
  }
}

function copyPartyPresetTextExport() {
  const area = document.getElementById('partyPresetTextArea');
  if (!area) return;
  const partyIndex = partyPresetTextState.partyIndex;
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  partyPresetCopyOrDownload(area.value, `pokechamps-party-${partyIndex + 1}-${date}.txt`);
}

function updatePartyPresetName(input, { normalize = false } = {}) {
  const partyIndex = Number(input.dataset.partyNameIndex);
  const party = partyPresetData.parties?.[partyIndex];
  if (!party) return;
  const nextName = normalize
    ? normalizePartyPresetName(input.value, partyIndex)
    : String(input.value || '').slice(0, PARTY_PRESET_MAX_NAME_LENGTH);
  party.name = nextName;
  input.value = nextName;
  savePartyPresetData();
}

function updatePartyPresetPokemon(partyIndex, slotIndex, pokemonId) {
  if (lastClearedPartySlot?.partyIndex === partyIndex && lastClearedPartySlot.slotIndex === slotIndex) lastClearedPartySlot = null;
  const member = partyPresetMember(partyIndex, slotIndex);
  if (!pokemonId) {
    partyPresetData.parties[partyIndex].members[slotIndex] = blankPartyPresetMember();
    partyPresetExpandedSlots.delete(partyPresetSlotCollapseKey(partyIndex, slotIndex));
    return;
  }
  if (member.pokemon !== pokemonId) {
    partyPresetData.parties[partyIndex].members[slotIndex] = {
      ...blankPartyPresetMember(),
      pokemon: pokemonId,
      ability: partyPresetDefaultAbility(pokemonId),
      item: partyPresetDefaultItem(pokemonId),
    };
  }
  partyPresetCollapsedParties.set(partyIndex,false);
  partyPresetExpandedSlots.add(partyPresetSlotCollapseKey(partyIndex, slotIndex));
}

function updatePartyPresetField(partyIndex, slotIndex, field, value, moveIndex = null) {
  const member = partyPresetMember(partyIndex, slotIndex);
  if (field === 'pokemon') {
    updatePartyPresetPokemon(partyIndex, slotIndex, value);
  } else if (field === 'move') {
    member.moves[moveIndex] = value || '';
  } else if (field === 'ability') {
    member.ability = value || '';
  } else if (field === 'item') {
    member.item = value || '';
  } else if (field === 'nature') {
    member.nature = value || 'hardy';
  }
  savePartyPresetData();
}

function updatePartyPresetEv(input) {
  const partyIndex = Number(input.dataset.partyIndex);
  const slotIndex = Number(input.dataset.slotIndex);
  const stat = input.dataset.presetEv;
  const member = partyPresetMember(partyIndex, slotIndex);
  const requested = Math.max(0, Math.min(32, parseInt(input.value, 10) || 0));
  const otherTotal = STATS.reduce((sum, key) => sum + (key === stat ? 0 : (member.evs?.[key] || 0)), 0);
  member.evs[stat] = Math.min(requested, Math.max(0, 66 - otherTotal));
  savePartyPresetData();
  renderPartyPresetModal();
}


function wirePartyPresetCombobox(input) {
  const list=input.closest('.combobox')?.querySelector('.combobox-options');
  const {partyIndex,slotIndex,presetField:type}=input.dataset;
  const moveIndex=input.dataset.moveIndex===undefined ? null : Number(input.dataset.moveIndex);
  uiWirePickerDialog(input,list,{
    showOptions:query=>{
      const member=partyPresetMember(Number(partyIndex),Number(slotIndex));
      renderTrustedHTML(list,renderPartyPresetOptions(type,member,query,type==='move' ? member.moves[moveIndex] : member[type]));
    },
    onSelect:option=>{
      const added = type === 'pokemon' && option.dataset.id && !partyPresetMember(Number(partyIndex),Number(slotIndex)).pokemon;
      updatePartyPresetField(Number(partyIndex),Number(slotIndex),type,option.dataset.id || '',moveIndex);
      renderPartyPresetModal();
      if (added) {
        const slot = document.querySelector('.party-preset-slot[data-party-index="' + partyIndex + '"][data-slot-index="' + slotIndex + '"]');
        slot?.querySelector('.party-preset-slot-head')?.scrollIntoView({block:'nearest'});
      }
    }
  });
}

function wirePartyPresetInputs() {
  const modal = document.getElementById('partyPresetModal');
  if (!modal) return;
  modal.querySelectorAll('.party-preset-name-input').forEach(input => {
    input.addEventListener('input', () => updatePartyPresetName(input));
    input.addEventListener('blur', () => updatePartyPresetName(input, { normalize: true }));
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') input.blur();
      event.stopPropagation();
    });
  });
  modal.querySelectorAll('.party-preset-input').forEach(wirePartyPresetCombobox);
  modal.querySelectorAll('.party-preset-ev-input').forEach(input => {
    input.addEventListener('change', () => updatePartyPresetEv(input));
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') input.blur();
    });
  });
  modal.querySelectorAll('.party-preset-clear').forEach(button => {
    button.addEventListener('click', () => {
      const partyIndex = Number(button.dataset.partyIndex);
      const slotIndex = Number(button.dataset.slotIndex);
      partyPresetCollapsedParties.set(partyIndex,false);
      lastClearedPartySlot = { partyIndex, slotIndex, member: partyPresetMemberClone(partyPresetMember(partyIndex, slotIndex)) };
      partyPresetData.parties[partyIndex].members[slotIndex] = blankPartyPresetMember();
      partyPresetExpandedSlots.delete(partyPresetSlotCollapseKey(partyIndex, slotIndex));
      savePartyPresetData();
      renderPartyPresetModal();
      modal.querySelector('[data-undo-cleared-slot]')?.focus();
    });
  });
  const undo = modal.querySelector('[data-undo-cleared-slot]');
  undo?.addEventListener('click', () => {
    if (!lastClearedPartySlot) return;
    const { partyIndex, slotIndex, member } = lastClearedPartySlot;
    if (partyPresetMember(partyIndex, slotIndex).pokemon) return;
    lastClearedPartySlot = null;
    partyPresetData.parties[partyIndex].members[slotIndex] = member;
    savePartyPresetData();
    renderPartyPresetModal();
    modal.querySelector('.party-preset-clear[data-party-index="' + partyIndex + '"][data-slot-index="' + slotIndex + '"]')?.focus();
    setPartyPresetStatus(pkName(PokemonById[member.pokemon]) + ' 복구');
  });
  modal.querySelectorAll('[data-party-showdown-import]').forEach(button => {
    button.addEventListener('click', () => {
      openPartyPresetTextDialog(Number(button.dataset.partyShowdownImport), 'import');
    });
  });
  modal.querySelectorAll('[data-party-showdown-export]').forEach(button => {
    button.addEventListener('click', () => {
      openPartyPresetTextDialog(Number(button.dataset.partyShowdownExport), 'export');
    });
  });
  modal.querySelectorAll('[data-party-image-export]').forEach(button => {
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        const { exportPartyPresetSummaryImage } = await import('./04-01-party-presets-image.js');
        await exportPartyPresetSummaryImage(Number(button.dataset.partyImageExport));
      } catch {
        setPartyPresetStatus(`${PARTY_PRESET_LABELS.imageExport} \uC2E4\uD328`, 'error');
      } finally {
        button.disabled = false;
      }
    });
  });
}

function refreshPartyPresetViews() {
  lastClearedPartySlot = null;
  const modal = document.getElementById('partyPresetModal');
  if (modal?.open) renderPartyPresetModal();
  if (document.getElementById('partyPresetPickerModal')?.open) renderPartyPresetPicker();
}

function initPartyPresets() {
  if (partyPresetModalReady) return;
  configurePartyPresetUi({ confirm: confirmPartyPresetReplacement, refresh: refreshPartyPresetViews, render: () => { lastClearedPartySlot = null; renderPartyPresetModal(); } });
  setPartyPresetModalReady(true);
  window.addEventListener('storage', event => {
    if (event.key !== PARTY_PRESET_STORAGE_KEY && event.key !== null) return;
    if (document.activeElement?.matches?.('input, textarea, [contenteditable]')) return;
    refreshPartyPresetFromDisk();
  });
  ensurePartyPresetModal();
  ensurePartyPresetPickerModal();
  document.getElementById('partyPresetOpen')?.addEventListener('click', openPartyPresetModal);
  document.getElementById('partyPresetClose')?.addEventListener('click', closePartyPresetModal);
  document.getElementById('partyPresetPickerClose')?.addEventListener('click', closePartyPresetPicker);
  document.getElementById('partyPresetExport')?.addEventListener('click', exportPartyPresetJson);
  document.getElementById('partyPresetUndoImport')?.addEventListener('click', undoPartyPresetImport);
  document.getElementById('partyPresetImport')?.addEventListener('click', () => {
    document.getElementById('partyPresetImportFile')?.click();
  });
  document.getElementById('partyPresetImportFile')?.addEventListener('change', event => {
    const input = event.currentTarget;
    importPartyPresetJsonFile(input.files?.[0]);
    input.value = '';
  });
  document.getElementById('partyPresetTextClose')?.addEventListener('click', closePartyPresetTextDialog);
  document.getElementById('partyPresetTextApply')?.addEventListener('click', applyPartyPresetTextImport);
  document.getElementById('partyPresetTextCopy')?.addEventListener('click', copyPartyPresetTextExport);
  document.getElementById('partyPresetModal')?.addEventListener('mousedown', event => {
    if (event.target?.id === 'partyPresetModal') closePartyPresetModal();
  });
  document.getElementById('partyPresetModal')?.addEventListener('click',event=>{
    const slot=event.target.closest('[data-party-slot-toggle]');
    const party=event.target.closest('[data-party-toggle]');
    if(slot) {
      const key=partyPresetSlotCollapseKey(Number(slot.dataset.partyIndex),Number(slot.dataset.slotIndex));
      if(partyPresetExpandedSlots.has(key)) partyPresetExpandedSlots.delete(key); else partyPresetExpandedSlots.add(key);
    } else if(party) {
      const key=Number(party.dataset.partyToggle);
      partyPresetCollapsedParties.set(key,party.getAttribute('aria-expanded') === 'true');
    } else return;
    const selector=slot ? `[data-party-slot-toggle][data-party-index="${slot.dataset.partyIndex}"][data-slot-index="${slot.dataset.slotIndex}"]` : `[data-party-toggle="${party.dataset.partyToggle}"]`;
    renderPartyPresetModal();document.querySelector(selector)?.focus({preventScroll:true});
  });
  document.getElementById('partyPresetPickerModal')?.addEventListener('mousedown', event => {
    if (event.target?.id === 'partyPresetPickerModal') closePartyPresetPicker();
  });
  document.addEventListener('click', event => {
    const trigger = event.target.closest('[data-party-import-target]');
    if (trigger) {
      event.preventDefault();
      openPartyPresetPicker(trigger.dataset.partyImportTarget, trigger);
      return;
    }
    const partyButton = event.target.closest('[data-party-picker-party]');
    if (partyButton && document.getElementById('partyPresetPickerModal')?.contains(partyButton)) {
      event.preventDefault();
      const partyIndex = Number(partyButton.dataset.partyPickerParty);
      const slotIndex = partyButton.dataset.partyPickerSlot === undefined ? null : Number(partyButton.dataset.partyPickerSlot);
      applyPartyPresetPickerSelection(partyIndex, slotIndex);
    }
  });
  for(const [id,close] of [['partyPresetModal',closePartyPresetModal],['partyPresetPickerModal',closePartyPresetPicker],['partyPresetTextDialog',closePartyPresetTextDialog]]) {
    document.getElementById(id)?.addEventListener('cancel',event=>{event.preventDefault();close();});
  }
}

export { refreshPartyPresetViews, confirmPartyPresetReplacement, partyPresetMovePool, partyPresetSearch, partyPresetOptions, partyPresetCurrentLabel, renderPartyPresetOptions, partyPresetComboboxHtml, renderPartyPresetSlot, renderPartyPresetModal, ensurePartyPresetModal, openPartyPresetModal, closePartyPresetModal, ensurePartyPresetPickerModal, partyPresetPickerMode, renderPartyPresetPicker, openPartyPresetPicker, closePartyPresetPicker, applyPartyPresetPickerSelection, openPartyPresetTextDialog, closePartyPresetTextDialog, applyPartyPresetTextImport, copyPartyPresetTextExport, updatePartyPresetName, updatePartyPresetPokemon, updatePartyPresetField, updatePartyPresetEv, wirePartyPresetCombobox, wirePartyPresetInputs, initPartyPresets };
