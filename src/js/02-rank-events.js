import { AbilityById, abName, mvName } from './01-core.js';

function recordHitEvent(side, text) {
  side.stateEvents = [...(side.stateEvents || []), text];
}

function applyHitRank(side, stat, amount, source, ability = side.ability) {
  const multiplier = ability === 'contrary' ? -1 : ability === 'simple' ? 2 : 1;
  const before = side.ranks[stat] || 0;
  side.ranks[stat] = Math.max(-6, Math.min(6, before + amount * multiplier));
  const delta = side.ranks[stat] - before;
  if (delta < 0) side.statsLoweredThisTurn = true;
  if (delta) recordHitEvent(side, `${source} · ${{atk:'공격',def:'방어',spa:'특공',spd:'특방',spe:'스피드'}[stat]} ${delta > 0 ? '+' : ''}${delta}`);
}

function suppressedSecondary(move, hit) {
  return !!(move?.sec && hit.atkAbility === 'sheerforce');
}

function targetSecondaryAllowed(move, hit) {
  return !suppressedSecondary(move, hit) && hit.defAbility !== 'shielddust' && hit.defItem !== 'covertcloak';
}

function applyTargetDrop(side, stat, amount, name, ability, item) {
  if (amount < 0 && (['clearbody','whitesmoke','fullmetalbody'].includes(ability) || item === 'clearamulet' ||
      (stat === 'atk' && ability === 'hypercutter') || (stat === 'def' && ability === 'bigpecks'))) return;
  const previous = side.ranks[stat] || 0;
  applyHitRank(side,stat,amount,name,ability);
  if (side.ranks[stat] < previous && ['competitive','defiant'].includes(ability))
    applyHitRank(side,ability === 'competitive' ? 'spa' : 'atk',2,abName(AbilityById[ability]),ability);
}

function restoreWhiteHerb(side, item) {
  if (item !== 'whiteherb' || side.item !== 'whiteherb' || !Object.values(side.ranks).some(rank => rank < 0)) return;
  for (const stat of Object.keys(side.ranks)) side.ranks[stat] = Math.max(0, side.ranks[stat]);
  side.item = '';
}

function applyGuaranteedTargetDrops(attacker, defender, move, hit, count) {
  if (!move?.targetHitBoosts || !targetSecondaryAllowed(move, hit) || hit.defItem === 'clearamulet') return;
  for (let i = 0; i < count; i++) {
    for (const [stat, amount] of Object.entries(move.targetHitBoosts)) {
      if (hit.defAbility === 'mirrorarmor' && amount < 0 && (defender.ranks[stat] || 0) > -6) {
        applyTargetDrop(attacker, stat, amount, abName(AbilityById.mirrorarmor), hit.atkAbility, hit.atkItem);
      } else {
        applyTargetDrop(defender, stat, amount, mvName(move), hit.defAbility, hit.defItem);
      }
    }
  }
}

export { recordHitEvent, applyHitRank, suppressedSecondary, targetSecondaryAllowed, applyTargetDrop, restoreWhiteHerb, applyGuaranteedTargetDrops };
