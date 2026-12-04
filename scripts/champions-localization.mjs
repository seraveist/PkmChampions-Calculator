import { showdownId } from './champions-roster.mjs';

const cosmeticPairs = {
  vivillonfancy: 'vivillon', vivillonpokeball: 'vivillon',
  polteageistantique: 'polteageist', sinistchamasterpiece: 'sinistcha',
  squawkabillyblue: 'squawkabilly', squawkabillywhite: 'squawkabillyyellow',
};
const simpleNames = new Set(['vivillon','alcremie','florges','furfrou','polteageist','sinistcha']);
export function gameFormIndex(row, base) {
  return (base.formeOrder || [base.name, ...(base.otherFormes || [])]).findIndex(name => showdownId(name) === row.id);
}
function formName(game, base, index) {
  const name = game.species[base.num];
  const form = game.forms[base.num + '_' + index];
  return form ? (form.startsWith('메가') ? form : name + ' (' + form + ')') : name;
}
export function localizeForms(rows, pokedex, game) {
  const byId = new Map(rows.map(row => [row.id, row]));
  for (const row of rows) {
    const base = pokedex[showdownId(row.base || row.name)];
    const order = base.formeOrder || [base.name, ...(base.otherFormes || [])];
    const index = gameFormIndex(row, base);
    const old = row.koName;
    const name = game.species[row.num];
    let display = index < 0 || !name ? old : formName(game, base, index);
    if (row.mega && !display.startsWith('메가')) display = old;
    if (['meowsticmmega','meowsticfmega'].includes(row.id)) {
      display = formName(game, base, 2) + (row.id === 'meowsticfmega' ? ' (암컷)' : ' (수컷)');
    }
    if (row.mega && row.num === 978) display += ' (' + game.forms['978_' + (index - 3)] + ')';
    const aliases = new Set([old, display]);
    if (simpleNames.has(row.id)) {
      display = name;
      for (const cosmetic of base.cosmeticFormes || []) {
        const slot = order.indexOf(cosmetic);
        if (slot >= 0 && !byId.has(showdownId(cosmetic))) {
          aliases.add(cosmetic);
          aliases.add(formName(game, base, slot));
        }
      }
    }
    if (row.id === 'polteageistantique') aliases.add('포트데스 진품');
    if (row.id === 'polteageist') aliases.add('포트데스 가품');
    aliases.delete(display);
    row.koName = display;
    const label = game.forms[row.num + '_' + index];
    if (label && !row.mega && !row.primal) row.koForm = label;
    if (aliases.size) row.aliases = [...aliases];
    const cosmeticBase = base.cosmeticFormes?.some(n => showdownId(n) === row.id) ? showdownId(base.name) : null;
    const representative = byId.get(cosmeticPairs[row.id] || cosmeticBase);
    if (representative && representative !== row && sameBattleData(row, representative)) row.displaySpecies = representative.id;
  }
  for (const row of rows.filter(p => p.displaySpecies)) {
    const base = byId.get(row.displaySpecies);
    base.aliases = [...new Set([...(base.aliases || []), row.id, row.name, row.koName, ...(row.aliases || [])])];
  }
}
function sameBattleData(a, b) {
  return ['types','bs','ab','weightkg','battleOnly','requiredAbility','requiredItem','requiredMove','mega','primal']
    .every(k => JSON.stringify(a[k]) === JSON.stringify(b[k]))
    && JSON.stringify([...(a.ls || [])].sort()) === JSON.stringify([...(b.ls || [])].sort());
}

// Generic attacks without a dedicated in-game description still expose their actual properties.
export function moveDescription(game, move, fallback, id) {
  if (move.num === 174) {
    const ghost = game.moveDescriptions['174_0'], other = game.moveDescriptions['174_1'];
    if (ghost && other) return { desc: '고스트타입 사용 시 ' + ghost + ' 그 외에는 ' + other, descSource: '게임 원문' };
  }
  if (game.moveDescriptions[move.num]) return { desc: game.moveDescriptions[move.num], descSource: '게임 원문' };
  const effect = {
    struggle: '무속성으로 피해를 주고 사용자 최대 HP의 1/4만큼 반동 피해를 받습니다.',
    geargrind: '상대를 2회 연속 공격합니다.',
    shelltrap: '함정을 준비한 뒤 이번 턴에 물리 공격에 맞으면 공격합니다.',
    boltbeak: '상대가 행동하기 전에 적중하면 위력이 2배가 됩니다.',
    fishiousrend: '상대가 행동하기 전에 적중하면 위력이 2배가 됩니다.',
    anchorshot: '공격에 맞은 상대의 교체를 제한합니다.',
  }[id];
  if (effect) return { desc: effect, descSource: '효과 보충 설명' };
  if (move.category !== 'Status' && move.basePower > 0 && !move.isNonstandard) {
    const labels = [move.category === 'Physical' ? '물리 공격' : '특수 공격', '기본 위력 ' + move.basePower,
      '명중 ' + (move.accuracy === true ? '필중' : move.accuracy + '%')];
    if (move.priority) labels.push('우선도 ' + (move.priority > 0 ? '+' : '') + move.priority);
    if (move.flags?.sound) labels.push('소리 기술');
    if (['allAdjacent','allAdjacentFoes'].includes(move.target)) labels.push(move.target === 'allAdjacent' ? '인접한 모든 포켓몬 대상' : '인접한 모든 상대 대상');
    return { desc: labels.join(' · '), descSource: '기술 데이터 요약' };
  }
  return { desc: fallback, descSource: '참고 번역' };
}
