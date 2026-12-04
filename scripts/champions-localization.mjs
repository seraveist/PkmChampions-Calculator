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
export function moveDescription(game, move, fallback) {
  if (move.num === 174) {
    const ghost = game.moveDescriptions['174_0'], other = game.moveDescriptions['174_1'];
    if (ghost && other) return '고스트타입 사용 시 ' + ghost + ' 그 외에는 ' + other;
  }
  if (game.moveDescriptions[move.num]) return game.moveDescriptions[move.num];
  if (move.category !== 'Status' && move.basePower > 0 && !move.isNonstandard) {
    const labels = [move.category === 'Physical' ? '물리 공격' : '특수 공격', '기본 위력 ' + move.basePower,
      '명중 ' + (move.accuracy === true ? '필중' : move.accuracy + '%')];
    if (move.priority) labels.push('우선도 ' + (move.priority > 0 ? '+' : '') + move.priority);
    if (move.flags?.sound) labels.push('소리 기술');
    if (['allAdjacent','allAdjacentFoes'].includes(move.target)) labels.push(move.target === 'allAdjacent' ? '인접한 모든 포켓몬 대상' : '인접한 모든 상대 대상');
    return labels.join(' · ');
  }
  return fallback;
}
