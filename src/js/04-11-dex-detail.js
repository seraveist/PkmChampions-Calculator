import { RotomUI } from './01-10-rotom-ui.js';
import { abilityStatStageText, AbilityById, BATTLE_TYPES, ItemById, MoveById, POKEMON, PokemonById, TYPE_KO, abName, escapeHTML, itName, mvName, pkName, pokemonSpriteSlot, renderTrustedHTML, toId, typeEff } from './01-core.js';
import { syncUiPanels, uiButton } from './01-20-html-structure.js';
import { applyPokemonToCalcSide } from './03-10-calc-state.js';
import { applyMoveToCalcSlot, renderSide } from './03-30-calc-side-render.js';
import { triggerCalc } from './03-50-calc-results.js';
import { MOVE_CATEGORY_LABEL, currentDex, dexEntryIsCurrent, dexDescriptionBlock, dexEmptyText, dexMoveCategoryBadge, dexPokemonByLooseName, dexTypePill, itemCategoryOf, moveAccuracyLabel, moveCategoryLabel, movePowerLabel, movePowerNote, pokemonFormLabel, pokemonListName, restoreDexScroll, saveDexViewState, setDexFullPageMode } from './04-10-dex.js';

/* Dex detail views, related data, and calculator handoff. */
const PokemonByAbility = (() => {
  const idx = {};
  for (const p of POKEMON) {
    for (const aId of new Set(Object.values(p.ab || {}).map(toId))) {
      if (!aId) continue;
      (idx[aId] = idx[aId] || []).push(p);
    }
  }
  return idx;
})();

// 기술 → 사용 가능 포켓몬 인덱스 (learnset 기반)
const PokemonByMove = (() => {
  const idx = {};
  for (const p of POKEMON) {
    if (!p.ls) continue;
    for (const moveId of p.ls) {
      (idx[moveId] = idx[moveId] || []).push(p);
    }
  }
  return idx;
})();

const PokemonFormsByBase = (() => {
  const idx = {};
  for (const p of POKEMON) {
    const baseId = toId(p.base) || p.id;
    (idx[baseId] = idx[baseId] || []).push(p);
  }
  return idx;
})();

function relatedPokemonForms(p) {
  const baseId = toId(p.base) || p.id;
  return (PokemonFormsByBase[baseId] || []).filter(form => form.id !== p.id);
}

// 컨텍스트 — 풀페이지와 모달을 분리해서 추적 (적용 버튼이 어떤 항목을 가리키는지)
let dexFullPageCtx = { type: null, id: null };
let dexModalCtx = { type: null, id: null, parent: null };

// 공통: 타입+id 로 표시용 컨텐츠 생성
function buildDexContent(type, id, options = {}) {
  if (type === 'pokemon') {
    const p = PokemonById[id]; if (!p) return null;
    const [body, actions] = renderPokemonDetail(p, options);
    return { titleKo: pkName(p), titleEn: p.name, body, actions };
  } else if (type === 'move') {
    const m = MoveById[id]; if (!m || !dexEntryIsCurrent(m, 'moves')) return null;
    const [body, actions] = renderMoveDetail(m, options);
    return { titleKo: mvName(m), titleEn: m.name, body, actions };
  } else if (type === 'ability') {
    const a = AbilityById[id]; if (!a || !dexEntryIsCurrent(a, 'abilities')) return null;
    const [body, actions] = renderAbilityDetail(a, options);
    return { titleKo: abName(a), titleEn: a.name, body, actions };
  } else if (type === 'item') {
    const it = ItemById[id]; if (!it) return null;
    const [body, actions] = renderItemDetail(it, options);
    return { titleKo: itName(it), titleEn: it.name, body, actions };
  }
  return null;
}

function openDexDetail(type, id, parentCtx = null) {
  const modal = document.getElementById('dexDetailModal');
  if (!modal) return;
  const learnsetFilter = { type: null, category: null };
  const content = buildDexContent(type, id, { learnsetFilter });
  if (!content) return;
  dexModalCtx = { type, id, parent: parentCtx, learnsetFilter };
  document.getElementById('dexDetailTitle').textContent = content.titleKo;
  document.getElementById('dexDetailTitleEn').textContent = content.titleEn !== content.titleKo ? content.titleEn : '';
  const detailBody = document.getElementById('dexDetailBody');
  renderTrustedHTML(detailBody, content.body);
  applyDexDynamicStyles(detailBody);
  const actionsEl = document.getElementById('dexDetailActions');
  const actions = (content.actions || '').trim();
  renderTrustedHTML(actionsEl, actions);
  actionsEl.hidden = !actions;
  if (!modal.open) modal.showModal();
  detailBody.scrollTop = 0;
  detailBody.scrollLeft = 0;
}

// 도감 목록에서 상세 열기
function openDexDetailPage(type, id) {
  const learnsetFilter = { type: null, category: null };
  const content = buildDexContent(type, id, { fullPage: true, learnsetFilter });
  if (!content) return;
  saveDexViewState(currentDex);
  dexFullPageCtx = { type, id, learnsetFilter };
  const container = document.getElementById('dexFullPageDetail');
  if (!container) return;
  const hasActions = !!(content.actions || '').trim();
  const headerActions = type === 'pokemon' && hasActions
    ? `<div class="dex-fullpage-head-actions">${content.actions}</div>`
    : '';
  renderTrustedHTML(container, `
    <div class="dex-fullpage-head">
      <button type="button" class="ui-label-action dex-fullpage-back" id="dexFullPageBack">뒤로</button>
      ${headerActions}
    </div>
    <div class="dex-fullpage-body" data-detail-kind="${type}" id="dexFullPageBody">${content.body}</div>
  `);
  applyDexDynamicStyles(container);
  syncUiPanels(document.querySelectorAll('.dex-content'), container);
  setDexFullPageMode(true);
  document.getElementById('dexFullPageBack')?.focus?.({ preventScroll: true });
}

function closeDexFullPage({ restoreFocus = false } = {}) {
  const previousId = dexFullPageCtx.id;
  const container = document.getElementById('dexFullPageDetail');
  if (!container) return;
  renderTrustedHTML(container, '');
  container.classList.remove('active');
  dexFullPageCtx = { type: null, id: null };
  setDexFullPageMode(false);
  const target = document.getElementById('dex-' + currentDex);
  if (target) syncUiPanels(document.querySelectorAll('.dex-content'), target);
  restoreDexScroll(currentDex);
  if (restoreFocus && previousId) target?.querySelector('[data-dex-id="' + CSS.escape(previousId) + '"] .dex-row-open')?.focus({ preventScroll: true });
}

// 관련 항목에서 연 상세는 해당 도감 탭에 표시한다.
function navigateToDexDetailPage(type, id) {
  closeDexDetail();
  // dex 탭 페이지로 강제 이동 (사용자가 계산기 탭에 있더라도)
  const dexNavTab = document.querySelector('.nav-tab[data-page="dex"]');
  if (dexNavTab && !dexNavTab.classList.contains('active')) dexNavTab.click();
  // 열리는 상세와 서브탭 동기화
  const subTabMap = { pokemon: 'pokemon', move: 'moves', ability: 'abilities', item: 'items' };
  const wantSub = subTabMap[type];
  if (wantSub && wantSub !== currentDex) {
    const subTabBtn = document.querySelector(`.dex-tab[data-dex="${wantSub}"]`);
    if (subTabBtn) subTabBtn.click(); // 탭 클릭 핸들러가 currentDex / 필터 / 풀페이지 정리까지 수행
  }
  openDexDetailPage(type, id);
}

function applyDexDynamicStyles(root) {
  root?.querySelectorAll('[data-stat-percent]').forEach((bar) => {
    const percent = Math.max(0, Math.min(100, Number(bar.dataset.statPercent) || 0));
    bar.style.width = `${percent}%`;
  });
}

function dexDetailOverview(name, english, meta, { fullPage = false, sprite = '' } = {}) {
  if (!fullPage && !sprite && !meta) return '';
  const heading = fullPage ? `<h2 class="dex-detail-name"><b>${escapeHTML(name)}</b>${english && english !== name ? `<small lang="en">${escapeHTML(english)}</small>` : ''}</h2>` : '';
  return `<div class="dex-detail-overview">${sprite}<div class="dex-detail-identity">${heading}${meta ? `<div class="dex-detail-meta-row">${meta}</div>` : ''}</div></div>`;
}

function dexDetailSection(title, body) {
  return body ? `<section class="ui-frame dex-modal-section"><h3 class="dex-modal-section-title">${title}</h3>${body}</section>` : '';
}

function dexPokemonLink(pokemon) {
  return uiButton(pokemonSpriteSlot(pokemon, { size: 'sm' }) + `<span>${escapeHTML(pkName(pokemon))}</span>`, {
    class: 'ui-label-action dex-link dex-related-link', 'data-dex-link': 'pokemon', 'data-id': pokemon.id,
  });
}

function dexRelatedPokemon(title, pokemon) {
  if (!pokemon.length) return '';
  const sorted = [...pokemon].sort((a,b) => pkName(a).localeCompare(pkName(b), 'ko'));
  return dexDetailSection(`${title} (${sorted.length})`, `<div class="dex-related-list">${sorted.map(dexPokemonLink).join('')}</div>`);
}

function renderPokemonDetail(p, { fullPage = false, learnsetFilter = {} } = {}) {
  const stats = ['hp','atk','def','spa','spd','spe'];
  const STAT_KO = { hp: 'HP', atk: '공격', def: '방어', spa: '특공', spd: '특방', spe: '속도' };
  const maxStat = Math.max(...stats.map(s => p.bs[s]));
  const statRows = stats.map(s => {
    const v = p.bs[s];
    const pct = Math.round(v / Math.max(maxStat, 200) * 100);
    return `<div class="stat-name">${STAT_KO[s]}</div><div class="stat-bar"><div class="stat-bar-fill" data-stat-percent="${pct}"></div></div><div class="stat-val">${v}</div>`;
  }).join('');
  const totalRow = `<div class="total"><div class="stat-name">합계</div></div><div></div><div class="total"><div class="stat-val">${p.bst}</div></div>`;

  // 특성 표시 (모든 슬롯을 동일하게 표기 — 0/1/H 구분 없음)
  const abEntries = Object.entries(p.ab || {}).map(([slot, abN]) => {
    const id = toId(abN);
    const data = AbilityById[id];
    const label = data ? escapeHTML(abName(data)) : escapeHTML(abN);
    return uiButton(label, { class: 'ui-label-action dex-link', 'data-dex-link': 'ability', 'data-id': id });
  }).join('');

  // 방어 타입 매치업 (각 공격 타입에 대한 효과 배율)
  const matchupHtml = renderDefensiveMatchup(p.types);

  // 학습 가능 기술 — 타입별 그룹화
  const learnable = (p.ls || []).map(mid => MoveById[mid]).filter(Boolean);
  const learnsetHtml = renderLearnsetByType(learnable, learnsetFilter);

  const relatedForms = relatedPokemonForms(p);
  const relatedFormsHtml = relatedForms.length > 0 ? `
    <section class="dex-modal-section dex-detail-fact dex-detail-forms">
      <h3 class="dex-modal-section-title">다른 폼</h3>
      <div class="dex-link-list">
        ${relatedForms.map(form => uiButton(pokemonListName(form), { class: 'ui-label-action dex-link', 'data-dex-link': 'pokemon', 'data-id': form.id })).join('')}
      </div>
    </section>
  ` : '';

  const flags = [];
  if (p.mega) flags.push('<span class="dex-detail-token dex-detail-token-mega">메가진화</span>');
  if (p.primal) flags.push('<span class="dex-detail-token dex-detail-token-primal">원시회귀</span>');
  if (p.forme && !p.mega && !p.primal) flags.push(`폼: <b>${escapeHTML(pokemonFormLabel(p))}</b>`);
  const weightHtml = p.weightkg ? `<span class="dex-detail-weight">무게: <b>${p.weightkg}</b>kg</span>` : '';
  const meta = `<span class="dex-detail-types">${p.types.map(t => dexTypePill(t)).join('')}</span>${weightHtml}${flags.length ? `<span class="dex-detail-sub">${flags.join(' · ')}</span>` : ''}`;
  const sprite = pokemonSpriteSlot(p, { className: 'dex-detail-sprite', decorative: false });
  const body = `
    ${dexDetailOverview(pkName(p), p.name, meta, { fullPage, sprite })}
    <div class="ui-frame dex-detail-summary">
      <section class="dex-modal-section dex-detail-stats">
        <h3 class="dex-modal-section-title">종족값</h3>
        <div class="dex-modal-stat-grid">${statRows}${totalRow}</div>
      </section>
      <div class="dex-detail-facts">
        <section class="dex-modal-section dex-detail-fact dex-detail-abilities">
          <h3 class="dex-modal-section-title">특성</h3>
          <div class="dex-modal-flag-row">${abEntries || '<span class="dex-empty-inline">없음</span>'}</div>
        </section>
        ${relatedFormsHtml}
        <section class="dex-modal-section dex-detail-matchup">
          <h3 class="dex-modal-section-title">방어 상성 (타입 기준)</h3>
          ${matchupHtml}
        </section>
      </div>
    </div>
    <div class="ui-frame dex-modal-section dex-learnset-section">
      <h3 class="dex-modal-section-title">학습 가능 기술 (${learnable.length})</h3>
      <div data-learnset-wrap>${learnsetHtml}</div>
    </div>
  `;

  const actions = `
    <button type="button" class="ui-label-action dex-modal-btn atk ui-action--attack" data-dex-apply="pokemon-atk">공격측</button>
    <button type="button" class="ui-label-action dex-modal-btn def ui-action--defense" data-dex-apply="pokemon-def">방어측</button>
  `;
  return [body, actions];
}

// 방어 타입 매치업 (18 타입 각각의 공격이 들어왔을 때 받는 배율)
function renderDefensiveMatchup(defTypes) {
  const buckets = { x4: [], x2: [], x1: [], x05: [], x025: [], x0: [] };
  for (const t of BATTLE_TYPES) {
    const eff = typeEff(t, defTypes);
    if (eff === 4) buckets.x4.push(t);
    else if (eff === 2) buckets.x2.push(t);
    else if (eff === 1) buckets.x1.push(t);
    else if (eff === 0.5) buckets.x05.push(t);
    else if (eff === 0.25) buckets.x025.push(t);
    else if (eff === 0) buckets.x0.push(t);
  }
  const row = (label, key, types) => types.length === 0 ? '' : `
    <div class="dex-matchup-label ${key}">${label}</div>
    <div class="dex-matchup-types">${types.map(t => dexTypePill(t)).join('')}</div>
  `;
  const html = `
    ${row('4배', 'x4', buckets.x4)}
    ${row('2배', 'x2', buckets.x2)}
    ${row('1배', 'x1', buckets.x1)}
    ${row('1/2배', 'x05', buckets.x05)}
    ${row('1/4배', 'x025', buckets.x025)}
    ${row('무효', 'x0', buckets.x0)}
  `;
  return `<div class="dex-matchup-grid">${html}</div>`;
}

// 학습 기술을 타입별로 그룹화 + 모달 내 타입 필터
function renderLearnsetByType(learnable, filters = {}) {
  if (learnable.length === 0) {
    return dexEmptyText('학습 정보 없음');
  }
  // 타입별 분류
  const byType = {};
  const filtered = learnable.filter(m => (!filters.type || m.type === filters.type) && (!filters.category || m.cat === filters.category));
  for (const m of filtered) {
    (byType[m.type] = byType[m.type] || []).push(m);
  }
  // 각 타입 내부 한글 가나다순
  for (const t of Object.keys(byType)) {
    byType[t].sort((a,b) => (a.koName||a.name).localeCompare(b.koName||b.name, 'ko'));
  }
  // 표시용 타입 순서 (배틀 타입 순)
  const presentTypes = BATTLE_TYPES.filter(t => learnable.some(m => m.type === t));

  // 필터 버튼 (이 포켓몬이 학습 가능한 타입만 표시)
  const filterButtons = `
    <div class="dex-learnset-filter-row" role="group" aria-label="학습 기술 분류">
      ${[['', '전체'], ...Object.entries(MOVE_CATEGORY_LABEL)].map(([category, label]) => uiButton(`<span>${escapeHTML(label)}</span>`, {
        class: `ui-button ui-button--filter ui-check-filter type-filter-btn ${(filters.category || '') === category ? 'active' : ''}`,
        'data-learnset-category': category, 'aria-pressed': String((filters.category || '') === category),
      })).join('')}
    </div>
    <div class="dex-learnset-filter-row" role="group" aria-label="학습 기술 타입">
      ${uiButton('<span>전체 타입</span>', { class: `ui-button ui-button--filter ui-check-filter type-filter-btn ${!filters.type ? 'active' : ''}`, 'data-learnset-filter': '', 'aria-pressed': String(!filters.type) })}
      ${presentTypes.map(t => {
        const active = filters.type === t;
        return uiButton(`<span>${escapeHTML(TYPE_KO[t])}</span>`, {
          class: `ui-button ui-button--filter ui-check-filter type-filter-btn type-pill-mini ${active ? 'active' : ''}`,
          'data-learnset-filter': t,
          'aria-pressed': String(active),
          title: TYPE_KO[t],
        });
      }).join('')}
    </div>
    <div class="dex-learnset-count" role="status">${filters.type || filters.category ? filtered.length + ' / ' + learnable.length + '개' : ''}</div>
  `;

  // 그룹 렌더 — 필터 적용
  const showTypes = presentTypes.filter(t => byType[t]?.length);
  const groups = showTypes.map(t => {
    const moves = byType[t];
    return `
      <div class="dex-learnset-type-header">
        ${dexTypePill(t)}
      </div>
      <div class="dex-learnset-list">
        ${moves.map(m => {
          const tooltip = `${moveCategoryLabel(m.cat)} | 위력 ${movePowerLabel(m)} | 명중 ${moveAccuracyLabel(m)}`;
          return uiButton(`<strong class="dex-link-text">${escapeHTML(mvName(m))}</strong><span class="picker-detail picker-move-detail"><b class="picker-move-power">${movePowerLabel(m)}</b><span class="picker-move-category">${moveCategoryLabel(m.cat)}</span><span class="picker-description">${escapeHTML(m.desc || '')}</span></span>`, {
            class: 'ui-button ui-button--option ui-option-row dex-link dex-learnset-move-link',
            'data-dex-link': 'move',
            'data-id': m.id,
            'title': [mvName(m),tooltip,m.desc || ''].filter(Boolean).join(' · '),
          });
        }).join('')}
      </div>
    `;
  }).join('');

  return filterButtons + (groups || dexEmptyText('선택한 타입·분류에 해당하는 기술이 없습니다.'));
}

function dexMoveTraits(move) {
  const labels = {
    contact: '접촉', sound: '소리', punch: '펀치', bite: '물기', pulse: '파동', slicing: '베기',
    bullet: '탄환', powder: '가루', dance: '춤', wind: '바람', protect: '방어에 막힘',
    heal: '회복', defrost: '자신의 얼음 상태 해제', gravity: '중력 상태에서 사용 불가',
    authentic: '대타출동 무시', bypasssub: '대타출동 무시', snatch: '가로채기 대상',
  };
  return [...new Set(Object.entries(labels).filter(([key]) => move.flags?.[key]).map(([, label]) => label))];
}

// 기술 상세
function renderMoveDetail(m, options = {}) {
  const flagsHtml = dexMoveTraits(m).map(label => `<span class="dex-modal-flag">${label}</span>`).join(' ');
  // 다단히트
  let multihit = '';
  if (m.mh) multihit = Array.isArray(m.mh) ? `${m.mh[0]}~${m.mh[1]}타` : `${m.mh}타`;
  const variableNote = movePowerNote(m);
  const generated = m.descSource === '기술 데이터 요약';
  const description = generated ? m.desc.split(' · ').filter(part => !/^(물리 공격|특수 공격|기본 위력 \d+|명중 (필중|\d+%)|우선도 [+-]?\d+)$/.test(part)).join(' · ') : m.desc;
  const descriptionBlock = description || !generated ? dexDescriptionBlock(description, m.descLong, m.descSource)
    : m.descLong ? `<details class="dex-desc-long"><summary class="ui-disclosure">영문 참고 ${RotomUI.icon('chevron')}</summary><small>Showdown · 다른 룰의 조건 포함 가능</small><p>${escapeHTML(m.descLong)}</p></details>` : '';

  const meta = dexTypePill(m.type) + dexMoveCategoryBadge(m.cat)
    + (m.pri ? `<span class="dex-priority">우선도 ${m.pri > 0 ? '+' : ''}${m.pri}</span>` : '');
  const values = [
    ['위력', movePowerLabel(m)], ['명중', moveAccuracyLabel(m)], ['PP', m.pp ?? '—'],
    ...(multihit ? [['다단히트', multihit]] : []),
  ];
  const stats = `<dl class="dex-move-stats">${values.map(([label, value]) =>
    `<div><dt>${label}</dt><dd><b>${value}</b></dd></div>`).join('')}</dl>`;
  const note = m.cat === 'Status' ? '변화기는 피해를 계산하지 않습니다.' : variableNote;
  const facts = stats + (note ? `<p class="dex-detail-note">${escapeHTML(note)}</p>` : '');
  const effects = (m.desc || m.descLong) ? descriptionBlock : '';
  const traits = flagsHtml ? `<div class="dex-modal-flag-row" aria-label="기술 특징" role="group">${flagsHtml}</div>` : '';
  const users = PokemonByMove[m.id] || [];
  const related = users.length ? dexRelatedPokemon('학습 포켓몬', users)
    : m.id === 'struggle' ? dexDetailSection('사용 조건', dexEmptyText('사용 가능한 기술이 없을 때 사용')) : '';
  return [dexDetailOverview(mvName(m), m.name, meta, options)
    + dexDetailSection('기술 정보', facts)
    + dexDetailSection('효과', effects + traits)
    + related, ''];
}

// 특성 상세
function renderAbilityDetail(a, options = {}) {
  const stage = abilityStatStageText(a);
  const desc = dexDescriptionBlock(a.desc, a.descLong, a.descSource)
    + (stage ? `<p class="dex-detail-note">${escapeHTML(stage)}</p>` : '');
  return [dexDetailOverview(abName(a), a.name, '', options)
    + dexDetailSection('효과', desc)
    + dexRelatedPokemon('보유 포켓몬', PokemonByAbility[a.id] || []), ''];
}

// 도구 상세
function renderItemDetail(it, options = {}) {
  // 카테고리 / 서브타입 배지
  const cat = itemCategoryOf(it);
  const subTags = [];
  if (cat === 'mega') subTags.push('<span class="dex-modal-flag dex-modal-flag-mega">메가스톤</span>');
  if (cat === 'berry') subTags.push('<span class="dex-modal-flag dex-modal-flag-berry">열매</span>');
  if (it.isChoice) subTags.push('<span class="dex-modal-flag dex-modal-flag-choice">구애 도구</span>');
  if (it.isGem) subTags.push('<span class="dex-modal-flag dex-modal-flag-gem">젬</span>');
  if (it.isPrimalOrb) subTags.push('<span class="dex-modal-flag dex-modal-flag-primal">원시구슬</span>');
  if (cat === 'equip' && subTags.length === 0) subTags.push('<span class="dex-modal-flag">장착형</span>');

  const desc = dexDescriptionBlock(it.desc, it.descLong, it.descSource);
  const attributes = [];
  if (it.isBerry && it.naturalGift) {
    attributes.push(`<div><dt>자연의은혜</dt><dd>${dexTypePill(it.naturalGift.type)} <b>${it.naturalGift.basePower ?? '—'}</b></dd></div>`);
  }
  if (it.flingBp) attributes.push(`<div><dt>던지기 위력</dt><dd><b>${it.flingBp}</b></dd></div>`);
  const facts = attributes.length ? `<dl class="dex-move-stats">${attributes.join('')}</dl>` : '';

  const transformations = Object.entries(it.ms || {});
  const relatedLink = name => {
    const pokemon = dexPokemonByLooseName(name);
    return pokemon ? dexPokemonLink(pokemon) : `<span>${escapeHTML(name)}</span>`;
  };
  const megaInfo = transformations.map(([from, to]) =>
    `<div class="dex-evolution-pair">${relatedLink(from)}<span aria-hidden="true">→</span>${relatedLink(to)}</div>`).join('');
  const represented = new Set(transformations.flat().map(toId));
  const owners = (it.itemUser || []).filter(name => !represented.has(toId(name)));
  const dedicated = owners.length ? `<div class="dex-related-list">${owners.map(relatedLink).join('')}</div>` : '';

  return [dexDetailOverview(itName(it), it.name, subTags.join(' '), options)
    + dexDetailSection('효과', desc + facts)
    + dexDetailSection('메가진화 대상', megaInfo)
    + dexDetailSection('전용 포켓몬', dedicated), ''];
}

// 도감에서 계산기 사이드로 포켓몬 적용. 실제 상태 변경 규칙은 calc state helper에 위임한다.
function applyPokemonToSide(pokemonId, sideKey) {
  return !!applyPokemonToCalcSide(sideKey, pokemonId).applied;
}

function applyDexAction(action, ctx) {
  const { type, id, parent } = ctx || {};
  if (type !== 'pokemon' || (action !== 'pokemon-atk' && action !== 'pokemon-def')) return;
  const side = action === 'pokemon-atk' ? 'atk' : 'def';
  if (!applyPokemonToSide(id, side)) return;
  if (side === 'atk' && parent?.type === 'move') applyMoveToCalcSlot(side, 0, parent.id);
  renderSide(side);
  triggerCalc();
  closeDexDetail();
  switchToCalcTab();
}

function closeDexDetail() {
  const modal = document.getElementById('dexDetailModal');
  if (modal && modal.open) modal.close();
  dexModalCtx = { type: null, id: null, parent: null };
}

function switchToCalcTab() {
  const calcTab = document.querySelector('.nav-tab[data-page="calc"]');
  if (calcTab) calcTab.click();
}

// 학습기 타입 필터 — 풀페이지/모달 어느 쪽이든 처리 (학습기 영역만 다시 그림)
function handleLearnsetFilterClick(e, scopeRoot, ctx) {
  const filterBtn = e.target.closest('[data-learnset-filter], [data-learnset-category]');
  if (!filterBtn) return false;
  if (ctx.type !== 'pokemon') return false;
  const filters = ctx.learnsetFilter ||= { type: null, category: null };
  const category = filterBtn.dataset.learnsetCategory;
  const key = category === undefined ? 'type' : 'category';
  const value = category ?? filterBtn.dataset.learnsetFilter;
  if (value && !(key === 'type' ? BATTLE_TYPES.includes(value) : Object.hasOwn(MOVE_CATEGORY_LABEL, value))) return false;
  filters[key] = value || null;
  const p = PokemonById[ctx.id];
  if (p) {
    const learnable = (p.ls || []).map(mid => MoveById[mid]).filter(Boolean);
    const wrap = scopeRoot.querySelector('[data-learnset-wrap]');
    if (wrap) {
      renderTrustedHTML(wrap, renderLearnsetByType(learnable, filters));
      wrap.querySelector(`[data-learnset-${key === 'type' ? 'filter' : 'category'}="${value}"]`)?.focus();
    }
  }
  return true;
}

let bind0411DexDetailBound = false;
function bind0411DexDetail() {
  if (bind0411DexDetailBound) return;
  bind0411DexDetailBound = true;
  document.querySelectorAll('.dex-content tbody').forEach(tbody => {
    tbody.addEventListener('click', e => {
      const tr = e.target.closest('tr[data-dex-id]');
      if (!tr) return;
      const id = tr.dataset.dexId;
      const typeMap = { pokemon: 'pokemon', moves: 'move', abilities: 'ability', items: 'item' };
      openDexDetailPage(typeMap[currentDex], id);
    });
  });
  document.getElementById('dexDetailBody')?.addEventListener('click', e => {
    if (handleLearnsetFilterClick(e, document.getElementById('dexDetailBody'), dexModalCtx)) return;
    const link = e.target.closest('[data-dex-link]');
    if (!link) return;
    // 모달의 cross-reference 클릭 → 모달을 닫고 풀페이지 상세로 이동
    // (사용자 요청: 모달→모달이 아닌 모달→풀페이지)
    navigateToDexDetailPage(link.dataset.dexLink, link.dataset.id);
  });
  document.getElementById('dexDetailActions')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-dex-apply]');
    if (!btn || btn.disabled) return;
    applyDexAction(btn.dataset.dexApply, dexModalCtx);
  });
  document.getElementById('dexDetailClose')?.addEventListener('click', closeDexDetail);
  document.getElementById('dexDetailModal')?.addEventListener('click', e => {
    if (e.target.id === 'dexDetailModal') closeDexDetail();
  });
  document.getElementById('dexFullPageDetail')?.addEventListener('click', e => {
    if (e.target.closest('#dexFullPageBack')) { closeDexFullPage({ restoreFocus: true }); return; }
    if (handleLearnsetFilterClick(e, document.getElementById('dexFullPageDetail'), dexFullPageCtx)) return;
    const link = e.target.closest('[data-dex-link]');
    if (link) {
      // 풀페이지 내부 cross-reference 는 모달로 띄움 + 부모(풀페이지) 컨텍스트 전달
      openDexDetail(link.dataset.dexLink, link.dataset.id, { ...dexFullPageCtx });
      return;
    }
    const btn = e.target.closest('[data-dex-apply]');
    if (btn && !btn.disabled) {
      applyDexAction(btn.dataset.dexApply, dexFullPageCtx);
    }
  });
}

export { PokemonByAbility, PokemonByMove, PokemonFormsByBase, relatedPokemonForms, dexFullPageCtx, dexModalCtx, buildDexContent, openDexDetail, openDexDetailPage, closeDexFullPage, navigateToDexDetailPage, applyDexDynamicStyles, renderPokemonDetail, renderDefensiveMatchup, renderLearnsetByType, dexMoveTraits, renderMoveDetail, renderAbilityDetail, renderItemDetail, applyPokemonToSide, applyDexAction, closeDexDetail, switchToCalcTab, handleLearnsetFilterClick, bind0411DexDetailBound, bind0411DexDetail };
