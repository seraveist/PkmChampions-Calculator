import { PKM_DATA } from '../runtime/game-data.js';

/* ════════════════════════════════════════════════════════════
 * 01-core.js — 데이터 로드, helper, 타입 상성, 스탯, effective-*, STAB, 타입 효과
 * ES module; build entrypoints own composition and initialization.
 * ════════════════════════════════════════════════════════════ */

// Public builds and workers supply the same plain object. Only the offline
// standalone adapter reads JSON script elements; the engine never needs a DOM.
function readEmbeddedGameData() {
  const read = (id, fallback) => {
    const raw = document.getElementById(`data-${id}`)?.textContent;
    if (raw) return JSON.parse(raw);
    if (fallback !== undefined) return fallback;
    throw new Error(`Missing game data: ${id}`);
  };
  return {
    pokemon: read('pokemon'), moves: read('moves'),
    abilities: read('abilities'), items: read('items'),
    natures: read('natures', []), typechart: read('typechart', {}),
    rules: read('rules', {}),
  };
}
const GAME_DATA = typeof PKM_DATA !== 'undefined' ? PKM_DATA : readEmbeddedGameData();
const POKEMON = GAME_DATA.pokemon.filter(p => !p.displaySpecies);
const MOVES = GAME_DATA.moves;
const ABILITIES = GAME_DATA.abilities;
const ITEMS = GAME_DATA.items;
const NATURE_DATA = GAME_DATA.natures;
const TYPE_CHART_DATA = GAME_DATA.typechart;
const RULES = GAME_DATA.rules;

const PokemonById   = Object.fromEntries(GAME_DATA.pokemon.map(p => [p.id, p]));
const MoveById      = Object.fromEntries(MOVES.map(m => [m.id, m]));
const AbilityById   = Object.fromEntries(ABILITIES.map(a => [a.id, a]));
const ItemById      = Object.fromEntries(ITEMS.map(i => [i.id, i]));

// XSS 및 특수문자 방지 헬퍼
function escapeHTML(str) {
  if (!str) return '';
  return str.toString()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Central HTML rendering boundary. Markup passed here is application-owned;
// every interpolated data or user string must be escaped with escapeHTML first.
function renderTrustedHTML(target, markup) {
  if (!target) return;
  target.innerHTML = String(markup ?? '');
}


// 렌더링 부하 최소화 디바운싱
function debounce(func, delay = 200) {
  let timeoutId;
  return function (...args) {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => func.apply(this, args), delay);
  };
}

// Game Freak rounds DOWN on .5
function pokeRound(n) {
  return n % 1 > 0.5 ? Math.ceil(n) : Math.floor(n);
}

// Q12.12 고정소수점 modifier 상수 (4096 = ×1.0).
// 게임 내 거의 모든 곱셈 보정은 이 단위를 거친다.
const MOD = {
  x0_1: 410,        // ×0.1   (총대장 한 단계)
  x0_25: 1024,      // ×0.25  (방어 관통 + 연격의태세 / 부자유친 보조타)
  x0_5: 2048,       // ×0.5   (반감, 화상)
  x0_67: 2732,      // ×2/3   (더블 배틀 스크린)
  x0_75: 3072,      // ×0.75  (재앙)
  x0_8: 3277,       // ×0.8   (Solid Rock / Filter / Prism Armor)
  x1_1: 4505,       // ×1.1   (근육띠, 박식안경)
  x1_1g: 4506,      // ×1.1015625 (펀치글러브 정확값)
  x1_2: 4915,       // ×1.2   (Aerilate-family, 플레이트, 1.2x 도구)
  x1_3: 5325,       // ×1.3   (Tough Claws, Life Orb, terrain 부스트)
  x1_5: 6144,       // ×1.5   (테크니션, STAB, 강한턱 등)
  x2_0: 8192,       // ×2.0   (Tera STAB, Adaptability)
  x2_25: 9216,      // ×2.25  (Tera + Adaptability)
};

// Modifier 체이닝 (Q12.12 fixed-point)
function chainMods(mods, lo = 410, hi = 131172) {
  let M = 4096;
  for (const mod of mods) {
    if (mod !== 4096) {
      M = (M * mod + 2048) >> 12;
    }
  }
  return Math.max(Math.min(M, hi), lo);
}

function OF16(n) { return n > 65535 ? n % 65536 : n; }
function OF32(n) { return n > 4294967295 ? n % 4294967296 : n; }

/* ════════════════════════════════════════════════════════════
   타입 상성표 (Gen 9 기준)
   ════════════════════════════════════════════════════════════ */
const FALLBACK_TYPE_CHART = {
  "Normal":   { "Rock": 0.5, "Ghost": 0, "Steel": 0.5 },
  "Fire":     { "Fire": 0.5, "Water": 0.5, "Grass": 2, "Ice": 2, "Bug": 2, "Rock": 0.5, "Dragon": 0.5, "Steel": 2 },
  "Water":    { "Fire": 2, "Water": 0.5, "Grass": 0.5, "Ground": 2, "Rock": 2, "Dragon": 0.5 },
  "Grass":    { "Fire": 0.5, "Water": 2, "Grass": 0.5, "Poison": 0.5, "Ground": 2, "Flying": 0.5, "Bug": 0.5, "Rock": 2, "Dragon": 0.5, "Steel": 0.5 },
  "Electric": { "Water": 2, "Grass": 0.5, "Electric": 0.5, "Ground": 0, "Flying": 2, "Dragon": 0.5 },
  "Ice":      { "Fire": 0.5, "Water": 0.5, "Grass": 2, "Ice": 0.5, "Ground": 2, "Flying": 2, "Dragon": 2, "Steel": 0.5 },
  "Fighting": { "Normal": 2, "Ice": 2, "Poison": 0.5, "Flying": 0.5, "Psychic": 0.5, "Bug": 0.5, "Rock": 2, "Ghost": 0, "Dark": 2, "Steel": 2, "Fairy": 0.5 },
  "Poison":   { "Grass": 2, "Poison": 0.5, "Ground": 0.5, "Rock": 0.5, "Ghost": 0.5, "Steel": 0, "Fairy": 2 },
  "Ground":   { "Fire": 2, "Grass": 0.5, "Electric": 2, "Poison": 2, "Flying": 0, "Bug": 0.5, "Rock": 2, "Steel": 2 },
  "Flying":   { "Grass": 2, "Electric": 0.5, "Fighting": 2, "Bug": 2, "Rock": 0.5, "Steel": 0.5 },
  "Psychic":  { "Fighting": 2, "Poison": 2, "Psychic": 0.5, "Dark": 0, "Steel": 0.5 },
  "Bug":      { "Fire": 0.5, "Grass": 2, "Fighting": 0.5, "Poison": 0.5, "Flying": 0.5, "Psychic": 2, "Ghost": 0.5, "Dark": 2, "Steel": 0.5, "Fairy": 0.5 },
  "Rock":     { "Fire": 2, "Ice": 2, "Fighting": 0.5, "Ground": 0.5, "Flying": 2, "Bug": 2, "Steel": 0.5 },
  "Ghost":    { "Normal": 0, "Psychic": 2, "Ghost": 2, "Dark": 0.5 },
  "Dragon":   { "Dragon": 2, "Steel": 0.5, "Fairy": 0 },
  "Dark":     { "Fighting": 0.5, "Psychic": 2, "Ghost": 2, "Dark": 0.5, "Fairy": 0.5 },
  "Steel":    { "Fire": 0.5, "Water": 0.5, "Electric": 0.5, "Ice": 2, "Rock": 2, "Steel": 0.5, "Fairy": 2 },
  "Fairy":    { "Fire": 0.5, "Fighting": 2, "Poison": 0.5, "Dragon": 2, "Dark": 2, "Steel": 0.5 },
  "Stellar":  {}  // 테라 스텔라는 기본 1배 (테라 스텔라 전용 처리)
};
const TYPE_CHART = Object.keys(TYPE_CHART_DATA).length ? TYPE_CHART_DATA : FALLBACK_TYPE_CHART;

function typeEff(atkType, defTypes) {
  let eff = 1;
  for (const t of defTypes) {
    if (!t) continue;
    const m = TYPE_CHART[atkType]?.[t];
    if (m !== undefined) eff *= m;
  }
  return eff;
}

function toId(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

const POKEMON_SPRITE_BASE_URL = 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon';

function pokemonSpriteUrlById(spriteId) {
  const id = Number(spriteId || 0);
  return id > 0 ? `${POKEMON_SPRITE_BASE_URL}/${id}.png` : '';
}

function pokemonSpriteUrl(pokemon) {
  return pokemonSpriteUrlById(pokemon?.spriteId || pokemon?.num);
}

function pokemonSpriteFallbackUrl(pokemon) {
  const fallbackId = pokemon?.spriteFallbackId;
  if (!fallbackId || Number(fallbackId) === Number(pokemon?.spriteId)) return '';
  return pokemonSpriteUrlById(fallbackId);
}

function handlePokemonSpriteError(img) {
  if (!img) return;
  const fallback = img.dataset?.fallbackSrc || '';
  if (fallback && img.dataset.fallbackUsed !== '1') {
    img.dataset.fallbackUsed = '1';
    img.src = fallback;
    return;
  }
  img.removeAttribute('src');
  img.closest?.('.pokemon-sprite-slot')?.classList.add('is-empty');
}



function pokemonSpriteSlot(pokemon, { size = 'lg', className = '', alt = '', decorative = true } = {}) {
  const p = typeof pokemon === 'string' ? PokemonById[pokemon] : pokemon;
  const sizeClass = size === 'sm' ? 'is-sm' : size === 'md' ? 'is-md' : '';
  const classes = ['pokemon-sprite-slot', sizeClass, className, p ? '' : 'is-empty'].filter(Boolean).join(' ');
  if (!p) return `<span class="${classes}" aria-hidden="true"></span>`;

  const src = pokemonSpriteUrl(p);
  const fallback = pokemonSpriteFallbackUrl(p);
  if (!src) return `<span class="${classes} is-empty" aria-hidden="true"></span>`;

  const altText = decorative ? '' : (alt || pkName(p));
  const ariaHidden = decorative ? ' aria-hidden="true"' : '';
  const fallbackLabel = String(pkName(p) || p.name || '?').trim().slice(0, 1).toUpperCase();
  const fallbackAttr = fallback ? ` data-fallback-src="${escapeHTML(fallback)}"` : '';
  return `
    <span class="${classes}" data-fallback-label="${escapeHTML(fallbackLabel)}">
      <img ${'src'}="${escapeHTML(src)}" alt="${escapeHTML(altText)}"${ariaHidden} loading="lazy" decoding="async"${fallbackAttr}>
    </span>
  `;
}

// 타입 한국어
const TYPE_KO = {
  Normal: '노말', Fire: '불꽃', Water: '물', Grass: '풀', Electric: '전기', Ice: '얼음',
  Fighting: '격투', Poison: '독', Ground: '땅', Flying: '비행', Psychic: '에스퍼', Bug: '벌레',
  Rock: '바위', Ghost: '고스트', Dragon: '드래곤', Dark: '악', Steel: '강철', Fairy: '페어리',
  Stellar: '스텔라'
};
const BATTLE_TYPES = ['Normal','Fire','Water','Electric','Grass','Ice','Fighting','Poison','Ground','Flying','Psychic','Bug','Rock','Ghost','Dragon','Dark','Steel','Fairy'];

/* ════════════════════════════════════════════════════════════
   스탯 계산 (챔피언스 룰)
   챔피언스: Lv 50, IV 없음, 능력 포인트 0~32/stat, 총 66점
   ════════════════════════════════════════════════════════════ */
const STATS = ["hp", "atk", "def", "spa", "spd", "spe"];
const STAT_LABEL = { hp: "HP", atk: "공격", def: "방어", spa: "특공", spd: "특방", spe: "속도" };
const RANK_STATS = ["atk", "def", "spa", "spd", "spe"];

// 25성격 데이터 (id, 한국어명, 상승 스탯, 하락 스탯)
// id 'hardy' 같은 중성 성격은 up/down null
const FALLBACK_NATURES = [
  { id: 'hardy',   ko: '노력',     up: null,  down: null  },
  { id: 'lonely',  ko: '외로움',   up: 'atk', down: 'def' },
  { id: 'brave',   ko: '용감',     up: 'atk', down: 'spe' },
  { id: 'adamant', ko: '고집',     up: 'atk', down: 'spa' },
  { id: 'naughty', ko: '개구쟁이', up: 'atk', down: 'spd' },
  { id: 'bold',    ko: '대담',     up: 'def', down: 'atk' },
  { id: 'docile',  ko: '온순',     up: null,  down: null  },
  { id: 'relaxed', ko: '무사태평', up: 'def', down: 'spe' },
  { id: 'impish',  ko: '장난꾸러기', up: 'def', down: 'spa' },
  { id: 'lax',     ko: '촐랑',     up: 'def', down: 'spd' },
  { id: 'timid',   ko: '겁쟁이',   up: 'spe', down: 'atk' },
  { id: 'hasty',   ko: '성급',     up: 'spe', down: 'def' },
  { id: 'serious', ko: '성실',     up: null,  down: null  },
  { id: 'jolly',   ko: '명랑',     up: 'spe', down: 'spa' },
  { id: 'naive',   ko: '천진난만', up: 'spe', down: 'spd' },
  { id: 'modest',  ko: '조심',     up: 'spa', down: 'atk' },
  { id: 'mild',    ko: '의젓',     up: 'spa', down: 'def' },
  { id: 'quiet',   ko: '냉정',     up: 'spa', down: 'spe' },
  { id: 'bashful', ko: '수줍음',   up: null,  down: null  },
  { id: 'rash',    ko: '덜렁',     up: 'spa', down: 'spd' },
  { id: 'calm',    ko: '차분',     up: 'spd', down: 'atk' },
  { id: 'gentle',  ko: '얌전',     up: 'spd', down: 'def' },
  { id: 'sassy',   ko: '건방',     up: 'spd', down: 'spe' },
  { id: 'careful', ko: '신중',     up: 'spd', down: 'spa' },
  { id: 'quirky',  ko: '변덕',     up: null,  down: null  },
];
const NATURE_KO = Object.fromEntries(FALLBACK_NATURES.map(n => [n.id, n.ko]));
const NATURES = Array.isArray(NATURE_DATA) && NATURE_DATA.length
  ? NATURE_DATA.map(n => ({
      id: n.id,
      ko: NATURE_KO[n.id] || n.name,
      up: n.plus || n.up || null,
      down: n.minus || n.down || null,
    }))
  : FALLBACK_NATURES;
const NATURE_BY_ID = Object.fromEntries(NATURES.map(n => [n.id, n]));

function calcMaxHp(side) {
  const p = PokemonById[side.pokemonIdx];
  return p ? Math.floor((2 * p.bs.hp + 31 + (side.evs.hp || 0) * 2) * .5) + 60 : 0;
}

function calcStats(side) {
  const p = PokemonById[side.pokemonIdx];
  if (!p) return { hp:0, atk:0, def:0, spa:0, spd:0, spe:0 };
  const bs = p.bs;
  const out = {};
  // 성격 → up/down 추출
  const nature = side.nature ? NATURE_BY_ID[side.nature] : null;
  const natureUp = nature?.up || null;
  const natureDown = nature?.down || null;

  // 챔피언스 능력 포인트 시스템:
  //   본가 IV 31 고정 + 챔피언스 1pt = 본가 EV 8 (4가 아니라 8)
  //   따라서 본가 공식 적용 시 EV 부분에 (pt * 8) 대입
  //
  // HP: floor((2*base + 31 + floor(EV/4)) * Lv/100) + Lv + 10
  //   Lv 50, EV = pt * 8 → floor(EV/4) = pt * 2
  //   = floor((2*base + 31 + pt*2) * 0.5) + 60
  //
  // 다른 스탯: floor((2*base + 31 + floor(EV/4)) * Lv/100) + 5, ±10% 성격 보정
  //   = floor((2*base + 31 + pt*2) * 0.5) + 5

  out.hp = calcMaxHp(side);

  for (const s of RANK_STATS) {
    const ev = side.evs[s] || 0;
    let raw = Math.floor((2 * bs[s] + 31 + ev * 2) * 0.5) + 5;
    if (natureUp === s && natureDown !== s) raw = Math.floor(raw * 1.1);
    else if (natureDown === s && natureUp !== s) raw = Math.floor(raw * 0.9);
    out[s] = raw;
  }
  return out;
}

// 랭크 보정 (Gen 5+)
function applyBoost(stat, boost) {
  if (boost === 0) return stat;
  if (boost > 0) return Math.floor(stat * (2 + boost) / 2);
  return Math.floor(stat * 2 / (2 - boost));
}

/* ════════════════════════════════════════════════════════════
   실효 포켓몬 / 특성 / 타입 (메가진화 및 테라스탈 반영)
   ════════════════════════════════════════════════════════════ */
function isTeraEnabled() {
  return !RULES.teraDisabled;
}

function isTeraActive(side) {
  return isTeraEnabled() && !!side.tera;
}

function selectedTypes(side) {
  const p = PokemonById[side?.pokemonIdx];
  const source = Array.isArray(side?.types) && side.types.length ? side.types : p?.types;
  const types = [];
  for (const type of source || []) {
    if (BATTLE_TYPES.includes(type) && !types.includes(type)) types.push(type);
  }
  return types.length ? types.slice(0, 2) : (p?.types || []);
}

function weatherForHolder(weather, item) {
  return item === 'utilityumbrella' && ['Sun','Rain','Harsh Sunshine','Heavy Rain'].includes(weather) ? 'none' : weather;
}

function fieldTypes(side, field, ab, otherAb) {
  if (field && ab === 'forecast' && side.pokemonIdx.startsWith('castform')) {
    const weather = weatherForHolder(effectiveWeather(field, ab, otherAb), effectiveBattleItem(side, ab));
    if (['Sun', 'Harsh Sunshine'].includes(weather)) return ['Fire'];
    if (['Rain', 'Heavy Rain'].includes(weather)) return ['Water'];
    return [weather === 'Snow' ? 'Ice' : 'Normal'];
  }
  if (field && ab === 'mimicry') {
    const type = { Electric: 'Electric', Grassy: 'Grass', Misty: 'Fairy', Psychic: 'Psychic' }[field.terrain];
    if (type) return [type];
  }
  return selectedTypes(side);
}

function effectiveTypes(side, field, ab = effectiveAbility(side), otherAb = '') {
  const p = PokemonById[side.pokemonIdx];
  if (!p) return [];
  // 테라스탈 활성 시 타입 변경 (테라 스텔라는 원래 타입 유지)
  if (isTeraActive(side) && side.teraType && side.teraType !== 'Stellar') {
    return [side.teraType];
  }
  return fieldTypes(side, field, ab, otherAb);
}

function originalTypes(side) {
  const p = PokemonById[side.pokemonIdx];
  return p ? selectedTypes(side) : [];
}

function effectiveAbility(side) {
  return side.ability;
}

function effectiveItem(side) {
  return side.item;
}

const NEUTRALIZING_GAS_EXEMPT_ABILITIES = ABILITIES.filter(a => a.gasExempt).map(a => a.id);
const MOLD_BREAKER_IGNORED_ABILITIES = ABILITIES.filter(a => a.moldBreakerIgnored).map(a => a.id);

function abilityData(id) {
  return AbilityById[id] || {};
}

function hasNeutralizingGas(atkSide, defSide) {
  return effectiveAbility(atkSide) === 'neutralizinggas' || effectiveAbility(defSide) === 'neutralizinggas';
}

function suppressAbilityForGas(ability, gasActive) {
  if (!gasActive) return ability;
  return NEUTRALIZING_GAS_EXEMPT_ABILITIES.includes(ability) ? ability : '';
}

function battleAbilityContext(atkSide, defSide) {
  const gasActive = hasNeutralizingGas(atkSide, defSide);
  return {
    gasActive,
    rawAtkAb: effectiveAbility(atkSide),
    rawDefAb: effectiveAbility(defSide),
    atkAb: suppressAbilityForGas(effectiveAbility(atkSide), gasActive),
    defAb: suppressAbilityForGas(effectiveAbility(defSide), gasActive),
  };
}

function effectiveBattleItem(side, ability = effectiveAbility(side)) {
  return abilityData(ability).suppressesItem ? '' : effectiveItem(side);
}

function effectiveWeather(field, atkAb = '', defAb = '') {
  return (abilityData(atkAb).suppressesWeather || abilityData(defAb).suppressesWeather)
    ? 'none'
    : field.weather;
}

function effectiveWeight(side, ability = effectiveAbility(side)) {
  const p = PokemonById[side.pokemonIdx];
  let weight = p?.weightkg || 1;
  const weightModifier = abilityData(ability).weightModifier;
  if (weightModifier === 'double') weight *= 2;
  if (weightModifier === 'half') weight = Math.max(0.1, Math.floor(weight * 5) / 10);
  return weight;
}

/* ════════════════════════════════════════════════════════════
   Grounded (땅에 있는지) 판정
   ════════════════════════════════════════════════════════════ */
function isGrounded(side, field, abilityOverride = null, itemOverride = null) {
  const ab = abilityOverride ?? effectiveAbility(side);
  const types = effectiveTypes(side, field, ab);
  const item = itemOverride ?? effectiveBattleItem(side, ab);
  // 강제 Grounded 조건
  if (field.isGravity || side.forcedGrounded) return true;
  const itemData = ItemById[item] || {};
  if (itemData.grounded === true) return true;
  // Ungrounded
  if (types.includes('Flying')) return false;
  if (abilityData(ab).grounded === false) return false;
  if (itemData.grounded === false) return false;
  return true;
}

/* ════════════════════════════════════════════════════════════
   STAB Modifier (테라스탈 반영)
   ════════════════════════════════════════════════════════════ */
function proteanCanActivate(side, ab, move) {
  return !!abilityData(ab).volatileStab && !side.proteanUsed && !isTeraActive(side)
    && move?.id !== 'struggle' && !move?.flags?.futuremove && !move?.callsMove;
}

function getStabMod(side, moveType, ab = effectiveAbility(side), field, otherAb, move) {
  const abData = abilityData(ab);
  const origTypes = fieldTypes(side, field, ab, otherAb);
  const isOriginal = origTypes.includes(moveType);
  const teraActive = isTeraActive(side);
  const isTera = teraActive && side.teraType === moveType;
  const isTeraStellar = teraActive && side.teraType === 'Stellar';

  const hasVolatileStab = proteanCanActivate(side, ab, move);
  const hasAdaptability = abData.stabBoost === 'adaptability';

  // 테라 스텔라: 원래 타입이면 STAB 2.0×, 아니면 1.5× 부여
  if (isTeraStellar) {
    if (isOriginal) {
      return hasAdaptability ? 9216 : 8192;
    }
    return 6144;  // 1.5× (스텔라는 모든 타입에 STAB)
  }

  // 일반 테라스탈
  if (isTera && isOriginal) {
    // 원래 타입과 테라 타입이 같음 → 2.0× STAB (Adaptability: 2.25×)
    return hasAdaptability ? 9216 : 8192;
  }
  if (isTera || isOriginal || hasVolatileStab) {
    // 테라 타입이거나 원래 타입이면 1.5× (Adaptability: 원래 타입일 때만 2×)
    if (isOriginal && hasAdaptability) return 8192;
    return 6144;
  }
  return 4096;  // STAB 없음
}

/* ════════════════════════════════════════════════════════════
   타입 효과 계산 (특성·도구 포함)
   ════════════════════════════════════════════════════════════ */
function getMoveEffectiveness(move, moveType, atkSide, defSide, field, abilityCtx = null, itemCtx = null, immunityNotes = null) {
  return resolveMoveEffectiveness(move, moveType, atkSide, defSide, field, abilityCtx, itemCtx, immunityNotes).multiplier;
}

function resolveMoveEffectiveness(move, moveType, atkSide, defSide, field, abilityCtx = null, itemCtx = null, immunityNotes = null) {
  let blockingAbility = null;
  const ctx = abilityCtx || battleAbilityContext(atkSide, defSide);
  const defTypes = field.offensivePowerOnly ? field.powerTargetTypes : effectiveTypes(defSide, field, ctx.defAb, ctx.atkAb);
  const atkAb = ctx.atkAb;
  const defAb = ctx.defAb;
  const defItem = itemCtx?.defItem ?? effectiveBattleItem(defSide, defAb);
  
  // Mold Breaker / Teravolt / Turboblaze: 방어측 일부 특성 무시
  const ignoresAbility = !!abilityData(atkAb).ignoresTargetAbility;
  
  const powerMode = Array.isArray(immunityNotes);
  const attackTypes = move.effectivenessKind === 'flyingPress' ? ['Fighting', 'Flying'] : [moveType];
  let eff = 1;
  for (const attackType of attackTypes) {
    for (const type of defTypes) {
      let factor = TYPE_CHART[attackType]?.[type] ?? 1;
      if (move.effectivenessKind === 'freezeDry' && type === 'Water') factor = 2;
      if (type === 'Ghost' && ['Normal', 'Fighting'].includes(attackType) && abilityData(atkAb).ignoreGhostImmunity) factor = 1;
      if (!field.offensivePowerOnly && type === 'Flying' && attackType === 'Ground' && isGrounded(defSide, field, defAb, defItem)) factor = 1;
      if (factor === 0 && powerMode) {
        immunityNotes.push(`${TYPE_KO[type] || type} 타입: ${TYPE_KO[attackType] || attackType} 무효`);
      }
      eff *= factor;
    }
  }
  const block = label => {
    if (powerMode) immunityNotes.push(label);
    else eff = 0;
  };
  if (['explosion', 'mindblown', 'mistyexplosion', 'selfdestruct'].includes(move.id) && (atkAb === 'damp' || (defAb === 'damp' && !ignoresAbility))) {
    block(`${abilityData('damp').koName || '습기'}: 해당 기술 무효`);
  }
  let priority = move.pri || 0;
  if (atkAb === 'galewings' && moveType === 'Flying' && sideIsFullHp(atkSide)) priority++;
  if (atkAb === 'triage' && (move.drain || move.flags?.heal)) priority += 3;
  if (move.id === 'grassyglide' && field.terrain === 'Grassy' && isGrounded(atkSide, field)) priority = 1;
  if (priority > 0 && !ignoresAbility && ['armortail', 'dazzling', 'queenlymajesty'].includes(defAb)) block(`${abilityData(defAb).koName || defAb}: 선제 기술 무효`);
  if (priority > 0 && field.terrain === 'Psychic' && isGrounded(defSide, field, defAb, defItem)) block('사이코필드: 선제 기술 무효');
  
  // 면역 특성 (결정력에서는 안내만, 관측 피해에서는 실제로 무효 처리)
  if (eff > 0 && !(ignoresAbility && MOLD_BREAKER_IGNORED_ABILITIES.includes(defAb))) {
    for (const immunity of abilityData(defAb).immunities || []) {
      if (immunity.types?.includes('Ground') && abilityData(defAb).grounded === false
          && isGrounded(defSide, field, defAb, defItem)) continue;
      if (immunity.types?.includes(moveType) || (immunity.flag && move.flags?.[immunity.flag])) {
        if (!powerMode) blockingAbility = defAb;
        block(`${abilityData(defAb).koName || defAb}: ${immunity.flag ? '해당 기술' : (TYPE_KO[moveType] || moveType)} 무효`);
        break;
      }
    }
    if (abilityData(defAb).superEffectiveOnly && eff <= 1) block(`${abilityData(defAb).koName || defAb}: 효과가 굉장하지 않은 기술 무효`);
  }
  
  // 땅 면역: 비행 타입 / 풍선 / 부유 필드 제외
  if (moveType === 'Ground' && !isGrounded(defSide, field, defAb, defItem)) {
    if (ItemById[defItem]?.groundImmunity) block(`${ItemById[defItem].koName || defItem}: 땅 무효`);
  }

  // 결정력은 공격 측 보정만 적용한다. 타입·특성·도구 무효는 위에서 안내하고
  // 일반 피해량 계산을 계속한다. 관측 피해와 역계산은 실제 무효(eff = 0)를 사용한다.
  // Tera Shell: full HP target turns non-immune hits into not very effective.
  if (!field.offensivePowerOnly && eff > 0 && abilityData(defAb).teraShell && defSide.fullHP) eff = 0.5;
  
  return { multiplier: eff, blockingAbility };
}

// Shared names and HP primitives; kept below the calculation/UI dependency boundary.
let koreanNameCollator;
function compareKoreanNames(left, right) {
  koreanNameCollator ??= new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });
  return koreanNameCollator.compare(left, right);
}
function pkName(p) { return p.koName || p.name; }
function mvName(m) { return m.koName || m.name; }
function abName(a) { return a ? (a.koName || a.name) : '없음'; }
function itName(i) { return i ? (i.koName || i.name) : '없음'; }

function moveHitCountRange(move, field = {}) {
  if (Array.isArray(move?.mh)) return move.mh;
  const max = move?.mh || 1;
  const split = move?.id === 'dragondarts' && field.gameType === 'Doubles';
  return [split || move?.multiaccuracy ? 1 : max, max];
}

function validMoveHitCount(move, value, field) {
  if (!move?.mh) return null;
  const [min, max] = moveHitCountRange(move, field);
  const hits = Number(value);
  return Number.isInteger(hits) && hits >= min && hits <= max ? hits : null;
}

function sideHpPct(side) {
  const n = Number(side?.hpPct);
  if (!Number.isFinite(n)) return 1;
  const raw = n > 1 ? n / 100 : n;
  return Math.max(0, Math.min(1, raw));
}

function sideIsFullHp(side) {
  if (side?.fullHP !== undefined) return !!side.fullHP;
  return sideHpPct(side) >= 1;
}


let bind01CoreBound = false;
function bind01Core() {
  if (bind01CoreBound) return;
  bind01CoreBound = true;
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('error', (event) => {
      const image = event.target;
      if (image instanceof HTMLImageElement && image.closest('.pokemon-sprite-slot')) {
        handlePokemonSpriteError(image);
      }
    }, true);
  }
}

function movePowerLabel(move) {
  if (move.cat === 'Status') return '—';
  if (move.ohko) return '일격';
  if (move.damage || move.fixedDamageKind) return '고정 피해';
  if (move.variableBpKind === 'fickleBeam') return '80/160';
  if ((move.variableBpKind || move.id === 'ragefist') && (!move.bp || move.bp === 1)) return '가변';
  return move.bp || '—';
}

function abilityStatStageText(ability) {
  const stats = new Set((ability?.attackStatBoosts || []).map(rule => rule.category === 'Physical' ? '공격' : rule.category === 'Special' ? '특수공격' : '공격·특수공격'));
  return stats.size ? '계산 적용 단계 · 조건 충족 시 ' + [...stats].join(', ') + ' 보정' : '';
}

function moveSearchTerms(move) {
  return [move.id, move.name, move.koName, ...(move.aliases || []), movePowerLabel(move)];
}

export { abilityStatStageText, movePowerLabel, moveSearchTerms, weatherForHolder, proteanCanActivate, compareKoreanNames, resolveMoveEffectiveness, moveHitCountRange, validMoveHitCount, readEmbeddedGameData, GAME_DATA, POKEMON, MOVES, ABILITIES, ITEMS, NATURE_DATA, TYPE_CHART_DATA, RULES, PokemonById, MoveById, AbilityById, ItemById, escapeHTML, renderTrustedHTML, debounce, pokeRound, MOD, chainMods, OF16, OF32, FALLBACK_TYPE_CHART, TYPE_CHART, typeEff, toId, POKEMON_SPRITE_BASE_URL, pokemonSpriteUrlById, pokemonSpriteUrl, pokemonSpriteFallbackUrl, handlePokemonSpriteError, pokemonSpriteSlot, TYPE_KO, BATTLE_TYPES, STATS, STAT_LABEL, RANK_STATS, FALLBACK_NATURES, NATURE_KO, NATURES, NATURE_BY_ID, calcMaxHp, calcStats, applyBoost, isTeraEnabled, isTeraActive, selectedTypes, effectiveTypes, originalTypes, effectiveAbility, effectiveItem, NEUTRALIZING_GAS_EXEMPT_ABILITIES, MOLD_BREAKER_IGNORED_ABILITIES, abilityData, hasNeutralizingGas, suppressAbilityForGas, battleAbilityContext, effectiveBattleItem, effectiveWeather, effectiveWeight, isGrounded, getStabMod, getMoveEffectiveness, pkName, mvName, abName, itName, sideHpPct, sideIsFullHp, bind01CoreBound, bind01Core };
