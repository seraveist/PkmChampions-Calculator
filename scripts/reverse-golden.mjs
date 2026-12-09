import { readSourceFileSync as readFileSync } from './source-utils.mjs';
import {  readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsGroup, readCalcUiSource, readViewSource } from './source-utils.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const HTML_PATH = path.join(ROOT, 'pokemon-champions-calculator-v3.html');

function readJsonScript(html, id) {
  const re = new RegExp(`<script id="${id}" type="application/json">([\\s\\S]*?)<\\/script>`);
  const match = html.match(re);
  if (!match) throw new Error(`Missing JSON script: ${id}`);
  return JSON.parse(match[1]);
}

function fakeElement(id = '') {
  return {
    id,
    textContent: '',
    innerHTML: '',
    value: '',
    checked: false,
    type: '',
    dataset: {},
    style: {},
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {},
    querySelectorAll() { return []; },
    querySelector() { return fakeElement(); },
    closest() { return null; },
    appendChild() {},
    removeChild() {},
    remove() {},
    setAttribute() {},
    getAttribute() { return null; },
  };
}

function loadReverseApi() {
  const html = readFileSync(HTML_PATH, 'utf8');
  const data = Object.fromEntries([
    'data-pokemon',
    'data-moves',
    'data-abilities',
    'data-items',
    'data-natures',
    'data-typechart',
    'data-rules',
  ].map(id => [id, JSON.stringify(readJsonScript(html, id))]));

  const elements = new Map();
  function elementFor(id) {
    if (data[id]) return { textContent: data[id] };
    if (!elements.has(id)) elements.set(id, fakeElement(id));
    return elements.get(id);
  }

  const windowObject = { innerWidth: 1280 };
  const documentObject = {
    getElementById: elementFor,
    querySelectorAll() { return []; },
    querySelector() { return fakeElement(); },
    createElement() { return fakeElement(); },
    addEventListener() {},
  };

  const context = {
    console,
    setTimeout,
    clearTimeout,
    window: windowObject,
    document: documentObject,
    __elements: elements,
  };

  windowObject.window = windowObject;
  windowObject.document = documentObject;

  const source = [
    readFileSync(path.join(ROOT, 'src', 'js', '01-core.js'), 'utf8'),
    readFileSync(path.join(ROOT, 'src', 'js', '01-05-roster.js'), 'utf8'),
    readFileSync(path.join(ROOT, 'src', 'js', '01-10-rotom-ui.js'), 'utf8'),
    readFileSync(path.join(ROOT, 'src', 'js', '01-20-html-structure.js'), 'utf8'),
    readJsGroup(ROOT, '02-'),
    readCalcUiSource(ROOT),
    readViewSource(ROOT),
    `
      globalThis.__reverseApi = {
        PokemonById, MoveById, revCalcState, makeSideState,
        rcAnalysisField, rcAnalyze, rcComputeExchangeForecast, rcStage1Defense, rcStage3OffenseRefine,
        rcApplyMyPokemonSelection, renderRevCalcAll, renderRevCalcResults, calcStats, rcCandidateEvParts, rcRoleCompletionInfo,
        rcMovePoolForPicker, rcFilterMovePool, rcBestMoveForTypedName,
        __elements
      };
    `,
  ].join('\n');

  // Keep the fake DOM isolated in function scope without a VM global proxy on the hot path.
  // The test still executes the same checked-in production sources and assertions.
  new Function('globalThis', ...Object.keys(context), source)(context, ...Object.values(context));
  return context.__reverseApi;
}

function assertOk(condition, label, detail = '') {
  if (!condition) {
    console.error(`[FAIL] ${label}`);
    if (detail) console.error(detail);
    process.exitCode = 1;
    return;
  }
  console.log(`[PASS] ${label}`);
}

const DEFAULT_RC_ITEM_CANDIDATES = ['', 'choicescarf', 'silkscarf', 'charcoal', 'mysticwater', 'magnet', 'miracleseed',
  'nevermeltice', 'blackbelt', 'poisonbarb', 'softsand', 'sharpbeak',
  'twistedspoon', 'silverpowder', 'hardstone', 'spelltag', 'dragonfang',
  'blackglasses', 'metalcoat', 'fairyfeather'];

function configurePrimarinaArchaludon(api, observedMyHp, options = {}) {
  api.revCalcState.my = api.makeSideState('incineroar');
  api.rcApplyMyPokemonSelection('primarina');
  const my = api.revCalcState.my;
  my.evs = { hp: 32, atk: 0, def: 16, spa: 14, spd: 0, spe: 4 };
  my.nature = 'bold';
  my.ability = 'torrent';
  my.item = '';

  api.revCalcState.opp = {
    pokemonIdx: 'archaludon',
    ranks: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    status: 'none',
  };
  api.revCalcState.myMove = 'moonblast';
  api.revCalcState.myMoveSet = ['moonblast', '', '', ''];
  api.revCalcState.myMoveBp = '';
  api.revCalcState.observedTheirPct = '35';
  api.revCalcState.oppMove = 'thunderbolt';
  api.revCalcState.predictedOppMove = 'thunderbolt';
  api.revCalcState.oppMoveBp = '';
  api.revCalcState.observedMyHp = String(observedMyHp);
  api.revCalcState.turnOrder = options.turnOrder || 'unknown';
  api.revCalcState.mySpeedOverride = '';
  api.revCalcState.field = {
    weather: 'none',
    terrain: 'none',
    isCritical: false,
    defReflect: false,
    defLightScreen: false,
    gameType: 'Singles',
    isGravity: false,
    ruinSword: false,
    ruinTablet: false,
    ruinBeads: false,
    ruinVessel: false,
    defStealthRock: false,
    defSpikesLayers: 0,
    atkHelpingHand: false,
  };
  api.revCalcState.itemCandidates = options.itemCandidates || [''];
  api.revCalcState.results = null;
}

function configureArchaludonPrimarina(api, observedMyHp, options = {}) {
  api.revCalcState.my = api.makeSideState('archaludon');
  api.rcApplyMyPokemonSelection('archaludon');
  const my = api.revCalcState.my;
  my.evs = { hp: 2, atk: 0, def: 0, spa: 32, spd: 0, spe: 32 };
  my.nature = 'modest';
  my.ability = 'stamina';
  my.item = '';

  api.revCalcState.opp = {
    pokemonIdx: 'primarina',
    ranks: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    status: 'none',
  };
  api.revCalcState.myMove = 'thunderbolt';
  api.revCalcState.myMoveSet = ['thunderbolt', '', '', ''];
  api.revCalcState.myMoveBp = '';
  api.revCalcState.observedTheirPct = '43';
  api.revCalcState.oppMove = 'moonblast';
  api.revCalcState.predictedOppMove = 'moonblast';
  api.revCalcState.oppMoveBp = '';
  api.revCalcState.observedMyHp = String(observedMyHp);
  api.revCalcState.turnOrder = options.turnOrder || 'my-first';
  api.revCalcState.mySpeedOverride = '';
  api.revCalcState.field = {
    weather: 'none',
    terrain: 'none',
    isCritical: false,
    defReflect: false,
    defLightScreen: false,
    gameType: 'Singles',
    isGravity: false,
    ruinSword: false,
    ruinTablet: false,
    ruinBeads: false,
    ruinVessel: false,
    defStealthRock: false,
    defSpikesLayers: 0,
    atkHelpingHand: false,
  };
  api.revCalcState.itemCandidates = options.itemCandidates || DEFAULT_RC_ITEM_CANDIDATES;
  api.revCalcState.results = null;
}

function configureMegaKangaskhanAzumarill(api) {
  api.revCalcState.my = api.makeSideState('kangaskhanmega');
  const my = api.revCalcState.my;
  my.nature = 'adamant';
  my.evs = { hp: 32, atk: 32, def: 0, spa: 0, spd: 0, spe: 2 };
  my.ability = 'parentalbond';
  my.item = '';
  my.moves = ['thunderpunch', 'icepunch', 'earthquake', 'doubleedge'];
  api.revCalcState.myMoveSet = ['thunderpunch', 'icepunch', 'earthquake', 'doubleedge'];
  api.revCalcState.myMove = 'icepunch';
  api.revCalcState.myMoveBp = '';
  api.revCalcState.observedTheirPct = '83';
  api.revCalcState.opp = {
    pokemonIdx: 'azumarill',
    ranks: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    status: 'none',
  };
  api.revCalcState.oppMove = 'playrough';
  api.revCalcState.predictedOppMove = 'playrough';
  api.revCalcState.oppMoveBp = '';
  api.revCalcState.observedMyHp = '109';
  api.revCalcState.turnOrder = 'unknown';
  api.revCalcState.mySpeedOverride = '';
  api.revCalcState.field = {
    weather: 'none', terrain: 'none', isCritical: false,
    defReflect: false, defLightScreen: false, gameType: 'Singles',
    isGravity: false,
    ruinSword: false, ruinTablet: false, ruinBeads: false, ruinVessel: false,
    defStealthRock: false, defSpikesLayers: 0,
    atkHelpingHand: false,
  };
  api.revCalcState.observedFields = {
    dealt: { defReflect: false, defLightScreen: false, isCritical: false },
    received: { defReflect: false, defLightScreen: false, isCritical: false },
  };
  api.revCalcState.oppItemKnown = 'unknown';
  api.revCalcState.itemCandidates = ['', 'choicescarf'];
  api.revCalcState.nextOppRanks = { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
  api.revCalcState.results = null;
}

const api = loadReverseApi();

function assertIncludes(text, needle, label) {
  assertOk(text.includes(needle), label, `missing: ${needle}`);
}

function assertNotIncludes(text, needle, label) {
  assertOk(!text.includes(needle), label, `unexpected: ${needle}`);
}

function reverseRenderedHtml() {
  api.renderRevCalcAll();
  return ['rc-my-body', 'rc-opp-body', 'rc-input-body', 'rc-results-body']
    .map(id => api.__elements.get(id)?.innerHTML || '')
    .join('\n');
}

const template = readFileSync(path.join(ROOT, 'src', 'calc-template.html'), 'utf8');
for (const id of ['page-revcalc', 'rc-my-body', 'rc-opp-body', 'rc-input-body', 'rc-results-body', 'rcAnalyze']) {
  assertIncludes(template, id, `Reverse template includes #${id}`);
}

function listCssFiles(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter(entry => !entry.name.startsWith('.'))
    .flatMap(entry => entry.isDirectory()
      ? listCssFiles(path.join(dir, entry.name))
      : (entry.isFile() && entry.name.endsWith('.css') ? [path.join(dir, entry.name)] : []))
    .sort((a, b) => a.localeCompare(b));
}
const reverseCss = listCssFiles(path.join(ROOT, 'src', 'styles'))
  .map(file => readFileSync(file, 'utf8'))
  .join('\n');
for (const className of [
  '.rc-grid',
  '.rc-input-grid',
  '.rc-action-block',
  '.rc-facts-grid',
  '.ui-btn-primary',
  '.rc-result-row',
  '.rc-briefing',
  '.rc-followup-grid',
  '.rc-followup-chip',
  '.rc-result-title',
  '.rc-duel-side',
]) {
  assertIncludes(reverseCss, className, `Reverse CSS defines ${className}`);
}

const reverseSource = readViewSource(ROOT);
const reverseWithSharedUiSource = `${reverseSource}\n${readCalcUiSource(ROOT)}`;
assertNotIncludes(reverseSource, 'observedMyPct', 'Reverse source no longer uses percent name for my raw HP input');
assertNotIncludes(reverseSource, 'RC_DEF_NATURES', 'Reverse source removed stale defensive-only nature list');
assertNotIncludes(reverseSource, 'RC_ATK_NATURES', 'Reverse source removed stale offensive-only nature list');
assertIncludes(reverseSource, 'myMoveSet', 'Reverse source retains imported moves for follow-up damage');
assertIncludes(reverseSource, 'rcAnalyzeMyFollowupMove', 'Reverse source calculates my follow-up move damage');
assertIncludes(reverseSource, 'rcAnalyzeOpponentFollowupMove', 'Reverse source calculates selected opponent follow-up damage');
assertIncludes(reverseSource, 'statusMove', 'Reverse source represents predicted status moves as no-damage cases');
assertIncludes(reverseSource, 'data-rc-move-picker', 'Reverse source renders move inputs as searchable comboboxes');
assertIncludes(reverseWithSharedUiSource, 'ArrowDown', 'Reverse custom comboboxes support keyboard navigation');
assertIncludes(reverseWithSharedUiSource, 'aria-activedescendant', 'Reverse custom comboboxes expose active option state');
assertIncludes(reverseSource, 'rcFilterMovePool', 'Reverse move combobox filters options from the typed query');
assertIncludes(reverseSource, 'rcBestMoveForTypedName', 'Reverse move combobox resolves typed move names before falling back to the first option');
assertIncludes(reverseWithSharedUiSource, 'event.stopImmediatePropagation(); select(option)', 'Reverse option clicks use a single shared selection handler');
assertNotIncludes(reverseSource, 'data-rc-move-slot=', 'Reverse has no numbered move-entry controls');
assertIncludes(reverseSource, 'openResultIndexes', 'Reverse source tracks individually expanded result cards');
assertIncludes(reverseSource, 'data-rc-toggle-result', 'Reverse result cards toggle open state on click');
assertIncludes(reverseSource, 'rc-duel-grid', 'Reverse expanded cards group each participant state and moves in one frame');
assertIncludes(reverseSource, '상대 기준 기술', 'Reverse expanded cards label the next-turn opponent move');
assertIncludes(reverseSource, 'nextMyRanks', 'Reverse source stores next-action own rank controls');
assertIncludes(reverseSource, 'nextOppRanks', 'Reverse source stores next-action opponent rank controls');
assertIncludes(reverseSource, 'abilityIds', 'Reverse source groups all possible damage-relevant abilities for display');
assertIncludes(reverseSource, 'abilityImpact', 'Reverse source tracks damage-relevant opponent ability candidates');
assertIncludes(reverseSource, '공격축 미확인', 'Reverse source marks unobserved offensive axis');
assertIncludes(reverseSource, '내구 미확인', 'Reverse source marks unobserved defensive axis');
assertIncludes(reverseSource, '속도 미확인', 'Reverse source marks priority-distorted speed observations');

const initialHtml = reverseRenderedHtml();
assertIncludes(initialHtml, 'data-rc-pick="my"', 'Reverse initial render exposes blank Pokemon selection');
assertIncludes(initialHtml, '양쪽 포켓몬을 선택하세요.', 'Reverse initial render gates observation inputs');
assertNotIncludes(initialHtml, 'data-rc-action="observedMyHp"', 'Reverse initial render omits premature observation inputs');
assertNotIncludes(initialHtml, '기술 1', 'Reverse move slots omit numbered move labels');
for (const stale of ['undefined', 'NaN']) {
  assertNotIncludes(initialHtml, stale, `Reverse initial render does not leak ${stale}`);
}

configurePrimarinaArchaludon(api, 81);
const configuredHtml = reverseRenderedHtml();
assertIncludes(configuredHtml, 'data-rc-action="observedMyHp"', 'Reverse participant selection reveals raw HP observation input');
assertNotIncludes(configuredHtml, '내 기술배치', 'Reverse participant card omits the moveset editor');
assertIncludes(configuredHtml, 'data-rc-move-picker="myMove"', 'Reverse records my attack directly after Pokemon selection');

const myMove = api.MoveById.moonblast;
assertOk(
  JSON.stringify(api.revCalcState.my.types) === JSON.stringify(['Water', 'Fairy']),
  'Reverse Pokemon selection refreshes source typing for STAB',
  JSON.stringify(api.revCalcState.my.types),
);

const stage1 = api.rcStage1Defense(
  api.revCalcState.my,
  api.PokemonById.archaludon,
  myMove,
  35,
  api.rcAnalysisField(),
  'spd',
);

assertOk(stage1.length > 0, 'Primarina Moonblast remaining 35% produces defensive candidates', `stage1=${stage1.length}`);
assertOk(
  stage1.some(c => c.nature === 'modest' && c.hpEv === 2 && c.defEv === 0),
  'Defensive stage keeps Modest H2 D0 Archaludon as a legal candidate',
);

const result81 = api.rcAnalyze();
assertOk(result81.debug.stage1 > 0, 'Full reverse keeps nonzero stage1 count for remaining HP 81', JSON.stringify(result81.debug));
assertOk(result81.debug.refined > 0, 'Full reverse finds candidates when my remaining HP is a real roll value', JSON.stringify(result81.debug));

configurePrimarinaArchaludon(api, 81, { itemCandidates: DEFAULT_RC_ITEM_CANDIDATES, turnOrder: 'opp-first' });
const rankedResult = api.rcAnalyze();
api.rcComputeExchangeForecast(rankedResult);
api.revCalcState.results = rankedResult;
const top = rankedResult.results[0];
assertOk(top.hpEv === 32 && top.defEv === 0, 'H32 with no extra defense outranks a lower-HP preferred nature', JSON.stringify(top, (key,value) => ['paths','members'].includes(key) ? undefined : value));
const highestGroupAttack = Math.max(...top.members.map(c => c.atkEv || 0));
assertOk((top.atkEvMax ?? top.atkEv) === highestGroupAttack && top.atkEv === highestGroupAttack, 'Ranking keeps the highest matching offensive investment in grouped ranges', JSON.stringify(top, (key,value) => ['paths','members'].includes(key) ? undefined : value));
assertOk((top.speEvMin ?? top.speEv) === 0 && (top.speEvMax ?? top.speEv) > 0, 'Speed observation is rendered as a possible range, not exact S0', JSON.stringify(top, (key,value) => ['paths','members'].includes(key) ? undefined : value));
assertOk(top.groupCount > 1, 'Reverse results compress near-identical random-roll candidates into one group', JSON.stringify(top, (key,value) => ['paths','members'].includes(key) ? undefined : value));
assertOk(top.completionMinTotal <= 66 && top.completionMaxTotal >= 66, 'Top reverse group can be completed to the full 66 point budget', JSON.stringify(top, (key,value) => ['paths','members'].includes(key) ? undefined : value));
assertOk(rankedResult.results.length <= 5, 'Reverse results are limited to five visible candidate groups', JSON.stringify(rankedResult.results.length));

const rankedHtml = reverseRenderedHtml();
assertOk(!/H32 우선|개 후보|rc-candidate-count/.test(rankedHtml), 'Reverse briefing omits candidate and group bookkeeping');
assertNotIncludes(rankedHtml, '완성 66', 'Reverse rows omit allocation bookkeeping');
assertIncludes(rankedHtml, 'rc-result-example', 'Reverse rows retain a compact example allocation');
assertNotIncludes(rankedHtml, 'aria-label="내 기술"', 'Reverse rows start collapsed without follow-up damage section');
assertIncludes(rankedHtml, 'data-rc-move-picker="predictedOppMove"', 'Reverse exposes the shared observed-move comparison selector');
assertNotIncludes(rankedHtml, 'rc-next-rank-panel', 'Reverse does not require manual re-entry of automatic rank changes');
assertIncludes(rankedHtml, 'rc-result-nature-badge', 'Reverse rows render nature as a badge');
api.revCalcState.openResultIndexes = [0, 1];
const expandedHtml = reverseRenderedHtml();
assertIncludes(expandedHtml, 'aria-label="내 기술"', 'Reverse expanded rows show follow-up damage section');
assertIncludes(expandedHtml, 'rc-followup-chip', 'Reverse expanded rows render follow-up damage chips');
assertIncludes(expandedHtml, 'rc-followup-damage', 'Reverse expanded rows color follow-up damage predictions');
assertIncludes(expandedHtml, 'data-rc-move-picker="predictedOppMove"', 'Reverse expanded row renders predicted move as a compact combobox');
assertNotIncludes(expandedHtml, '랭크 변화 없음', 'Reverse expanded row omits unchanged ranks');
assertIncludes(expandedHtml, 'rc-state-hp', 'Reverse expanded row highlights next-turn HP');
assertIncludes(expandedHtml, '상대 기준 기술', 'Reverse expanded row labels the next-turn opponent move');
assertNotIncludes(expandedHtml, 'data-rc-applyresult', 'Reverse candidates are read-only forecasts');
assertIncludes(expandedHtml, 'rc-form-result open', 'Reverse can keep multiple result cards open');
assertNotIncludes(rankedHtml, 'class="rc-results-summary"', 'Reverse rendered results omit the old mode summary panel');
assertNotIncludes(rankedHtml, 'rc-result-stars', 'Reverse rendered results omit internal match score column');
assertIncludes(expandedHtml, '>다음 턴</h4>', 'Reverse expanded row shows the final state used by the card');
assertNotIncludes(rankedHtml, '추천 기술', 'Reverse provides comparison data without a recommended action');
assertNotIncludes(rankedHtml, '남은 포인트는 미관측 스탯으로 66까지 배분됩니다', 'Reverse briefing omits the old leftover-budget sentence');

const stage1ForExpected = api.rcStage1Defense(
  api.revCalcState.my,
  api.PokemonById.archaludon,
  api.MoveById.moonblast,
  35,
  api.rcAnalysisField(),
  'spd',
);
const refinedForExpected = api.rcStage3OffenseRefine(
  stage1ForExpected,
  api.revCalcState.my,
  api.PokemonById.archaludon,
  api.MoveById.thunderbolt,
  81,
  api.rcAnalysisField(),
  'spa',
);
assertOk(
  refinedForExpected.some(c => c.nature === 'modest' && c.hpEv === 2 && c.defEv === 0 && c.atkEv === 32 && c.item === ''),
  'Expected Modest H2 C32 no-item Archaludon remains in the legal candidate set',
);

configureMegaKangaskhanAzumarill(api);
const coldMoveMatches = api.rcFilterMovePool(api.rcMovePoolForPicker('myMove'), '냉');
assertOk(
  coldMoveMatches.length > 0 && coldMoveMatches.every(m => (m.koName || m.name || '').startsWith('냉')),
  'Reverse move combobox prioritizes prefix matches for Korean typing',
  JSON.stringify(coldMoveMatches.slice(0, 5).map(m => m.koName || m.name || m.id)),
);
assertOk(
  api.rcBestMoveForTypedName('냉동펀치', api.rcMovePoolForPicker('myMove')) === 'icepunch',
  'Reverse move combobox resolves exact typed Korean move names instead of stale first option',
);
const hugePowerResult = api.rcAnalyze();
assertOk(
  hugePowerResult.results.length > 0,
  'Mega Kangaskhan Ice Punch + Azumarill Play Rough scenario produces candidates',
  JSON.stringify(hugePowerResult.debug),
);
assertOk(
  hugePowerResult.results.some(c => (c.abilityIds || [c.ability]).includes('hugepower') && c.abilityImpact),
  'Reverse keeps Huge Power as a damage-relevant Azumarill ability candidate',
  JSON.stringify(hugePowerResult.results.slice(0, 5), (key,value) => ['paths','members'].includes(key) ? undefined : value),
);

configurePrimarinaArchaludon(api, 80);
api.revCalcState.oppItemKnown = '';
const result80 = api.rcAnalyze();
assertOk(result80.debug.stage1 > 0, 'Impossible received HP still reports defensive candidates', JSON.stringify(result80.debug));
assertOk(result80.debug.refined === 0, 'My remaining HP 80 is rejected because no Thunderbolt roll leaves exactly 80 HP', JSON.stringify(result80.debug));

configureArchaludonPrimarina(api, 55, { itemCandidates: DEFAULT_RC_ITEM_CANDIDATES, turnOrder: 'my-first' });
api.revCalcState.oppItemKnown = 'unknown';
const hpPriorityResult = api.rcAnalyze();
assertOk(
  hpPriorityResult.debug.stage1Trimmed === hpPriorityResult.debug.stage1,
  'Reverse analysis no longer truncates defensive candidates through the old Stage 1 slice',
  JSON.stringify(hpPriorityResult.debug),
);
const hpPriorityRows = hpPriorityResult.results.map(c => api.rcCandidateEvParts(c, hpPriorityResult.speedActive));
assertOk(hpPriorityResult.results.some(c => c.hpEv === 32), 'Reverse ranking includes H32 preferred bulk candidates', JSON.stringify(hpPriorityRows));

configureArchaludonPrimarina(api, 59, { itemCandidates: DEFAULT_RC_ITEM_CANDIDATES, turnOrder: 'my-first' });
const roleScoredResult = api.rcAnalyze();
assertOk(
  roleScoredResult.results[0]?.item !== 'choicescarf',
  'Reverse practical role scoring demotes awkward low-speed scarf candidates',
  JSON.stringify(roleScoredResult.results[0], (key,value) => ['paths','members'].includes(key) ? undefined : value),
);
const topRoleCompletion = api.rcRoleCompletionInfo(roleScoredResult.results[0], roleScoredResult.speedActive);
assertOk(
  topRoleCompletion.label.includes('막이') && topRoleCompletion.parts.some(part => /^B[1-9]/.test(part)),
  'Reverse role completion projects defensive natures into bulk-first spreads',
  JSON.stringify(topRoleCompletion),
);
assertOk(
  roleScoredResult.results[0]?.groupCount > 1,
  'Reverse practical role scoring keeps compressed result groups',
  JSON.stringify(roleScoredResult.results[0], (key,value) => ['paths','members'].includes(key) ? undefined : value),
);

if (process.exitCode) process.exit(process.exitCode);
