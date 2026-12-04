import assert from 'node:assert/strict';
import { buildGameData } from './build-game-data.mjs';

// The pinned Showdown M-D battle engine generated each row with damage rolls 85 through 100.
// d5a4a8f1e89e9a996bf72665daf12dd851b48bda, level 50, noncritical hits.
const data = buildGameData();
globalThis.document = { getElementById(id) { return { textContent: JSON.stringify(data[id.slice(5)]) }; } };
globalThis.window = {};
const { MoveById, effectiveTypes } = await import('../src/js/01-core.js');
const { makeSideState, makeFieldState, state, applyPokemonToCalcSide } = await import('../src/js/03-10-calc-state.js');
const { calculateDamage, effectiveSpeed, powerMoveField } = await import('../src/js/02-engine.js');
const { advanceDamageMove, finishDamageTurn, prepareDamageSide, withBattleHp } = await import('../src/js/02-hit-state.js');
const { makeCalcState } = await import('../src/js/03-40-calc-entry-effects.js');
const { powerUiCalculateSlot } = await import('../src/js/03-32-calc-ui.js');

const fixtures = [
  ["transistor", {"p": "regieleki", "ab": "transistor", "nature": "timid", "evs": {"hp": 22, "def": 1, "spa": 32, "spe": 11}}, {"p": "primarina", "ab": "torrent", "nature": "jolly", "item": "assaultvest", "evs": {"hp": 32, "spd": 5}}, "electroball", {}, "", [86, 90, 90, 90, 92, 92, 92, 96, 96, 96, 98, 98, 98, 102, 102, 104]],
  ["dragonsmaw", {"p": "regidrago", "ab": "dragonsmaw", "evs": {"spa": 0}}, {"p": "milotic", "ab": "marvelscale", "evs": {"hp": 32, "spd": 1}}, "dragonpulse", {}, "", [60, 61, 61, 63, 63, 64, 64, 66, 66, 67, 67, 69, 69, 70, 70, 72]],
  ["hustle", {"p": "flapple", "ab": "hustle", "item": "choiceband", "evs": {"atk": 1}}, {"p": "milotic", "ab": "marvelscale", "evs": {"hp": 32, "def": 2}}, "aerialace", {}, "", [66, 67, 67, 68, 69, 70, 70, 71, 72, 73, 74, 74, 75, 76, 77, 78]],
  ["fairyaura", {"p": "floettemega", "ab": "fairyaura"}, {"p": "floettemega", "ab": "fairyaura"}, "moonblast", {}, "", [75, 75, 76, 76, 78, 79, 79, 81, 81, 82, 84, 84, 85, 85, 87, 88]],
  ["pixilate", {"p": "altariamega", "ab": "pixilate"}, {"p": "milotic", "ab": "marvelscale", "evs": {"hp": 32}}, "weatherball", {}, "", [17, 18, 18, 18, 18, 18, 19, 19, 19, 19, 19, 20, 20, 20, 20, 21]],
  ["refrigerate", {"p": "aurorus", "ab": "refrigerate"}, {"p": "milotic", "ab": "marvelscale", "evs": {"hp": 32}}, "weatherball", {}, "", [17, 17, 17, 17, 17, 18, 18, 18, 18, 18, 19, 19, 19, 19, 19, 20]],
  ["refrigerateMega", {"p": "glaliemega", "ab": "refrigerate"}, {"p": "milotic", "ab": "marvelscale", "evs": {"hp": 32}}, "weatherball", {}, "", [19, 19, 20, 20, 20, 20, 20, 21, 21, 21, 21, 22, 22, 22, 22, 23]],
  ["mimicry", {"p": "regieleki", "ab": "transistor"}, {"p": "stunfiskgalar", "ab": "mimicry"}, "thunderbolt", {"terrain": "Electric"}, "", [50, 50, 51, 51, 52, 53, 53, 54, 54, 55, 56, 56, 57, 57, 58, 59]],
  ["forecast", {"p": "castform", "ab": "forecast"}, {"p": "milotic", "ab": "marvelscale", "evs": {"hp": 32}}, "weatherball", {"weather": "Sun"}, "", [27, 27, 27, 27, 28, 28, 29, 29, 29, 30, 30, 30, 30, 31, 31, 32]],
  ["protean", {"p": "greninja", "ab": "protean"}, {"p": "milotic", "ab": "marvelscale", "evs": {"hp": 32}}, "icebeam", {}, "spikes", [14, 15, 15, 15, 15, 15, 15, 16, 16, 16, 16, 16, 16, 17, 17, 17]],
  ["libero", {"p": "cinderace", "ab": "libero"}, {"p": "milotic", "ab": "marvelscale", "evs": {"hp": 32}}, "pyroball", {}, "agility", [31, 31, 32, 32, 32, 33, 33, 34, 34, 34, 35, 35, 35, 36, 36, 37]],
  ["colorchange1", {"p": "primarina", "ab": "torrent"}, {"p": "kecleon", "ab": "colorchange", "evs": {"hp": 32}}, "surf", {}, "", [54, 54, 55, 55, 57, 57, 58, 58, 58, 60, 60, 61, 61, 63, 63, 64]],
  ["colorchange2", {"p": "primarina", "ab": "torrent"}, {"p": "kecleon", "ab": "colorchange", "evs": {"hp": 32}}, "surf", {}, "surf", [27, 27, 27, 27, 28, 28, 29, 29, 29, 30, 30, 30, 30, 31, 31, 32]],
  ["trace", {"p": "gardevoir", "ab": "trace"}, {"p": "sylveon", "ab": "pixilate"}, "hypervoice", {}, "", [58, 60, 60, 61, 61, 63, 63, 64, 64, 66, 66, 67, 67, 69, 69, 70]],
  ["download-control", {"p": "porygonz", "ab": "download"}, {"p": "garchomp", "ab": "roughskin"}, "triattack", {}, "", [100, 100, 102, 103, 105, 106, 106, 108, 109, 111, 112, 112, 114, 115, 117, 118]],
  ["slowstart-control", {"p": "regigigas", "ab": "slowstart"}, {"p": "milotic", "ab": "marvelscale", "evs": {"hp": 32}}, "bodyslam", {}, "", [45, 45, 46, 46, 48, 48, 48, 49, 49, 49, 51, 51, 51, 52, 52, 54]],
  ["electromorphosis2", {"p": "bellibolt", "ab": "electromorphosis"}, {"p": "snorlax", "ab": "immunity", "evs": {"hp": 32}}, "thunderbolt", {}, "facade", [96, 97, 99, 99, 100, 102, 103, 103, 105, 106, 108, 108, 109, 111, 112, 114]],
  ["flashmega", {"p": "houndoommega", "ab": "solarpower"}, {"p": "snorlax", "ab": "immunity", "evs": {"hp": 32}}, "flamethrower", {}, "flashmega", [94, 96, 97, 99, 99, 100, 102, 103, 103, 105, 106, 108, 108, 109, 111, 112]],
  ["steelyspirit", {"p": "scizor", "ab": "technician"}, {"p": "milotic", "ab": "competitive", "evs": {"hp": 32}}, "ironhead", {"gameType": "Doubles"}, "steelyspirit", [51, 52, 53, 54, 54, 54, 55, 56, 57, 57, 57, 58, 59, 60, 60, 61]],
  ["commander", {"p": "dondozo", "ab": "unaware"}, {"p": "milotic", "ab": "competitive", "evs": {"hp": 32}}, "bodyslam", {"gameType": "Doubles"}, "commander", [78, 79, 80, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92]],
];

function side({ p, ab, item = '', nature = 'hardy', evs }) {
  const result = makeSideState(p);
  return { ...result, ability: ab, nature, item, evs: { ...result.evs, ...evs } };
}

for (const [name, source, target, id, field, setup, rolls] of fixtures) {
  state.atk = side(source);
  state.def = side(target);
  state.field = makeFieldState(field);
  if (setup === 'commander') state.atk.commanderActive = true;
  if (setup === 'steelyspirit') state.field.allySteelySpirit = true;
  if (setup === 'flashmega') {
    state.atk = side({ p: 'houndoom', ab: 'flashfire' });
    state.atk = advanceDamageMove(state.def,state.atk,MoveById.flamethrower,state.field)[0].d;
    applyPokemonToCalcSide('atk', 'houndoommega');
    assert.equal(state.atk.ability, 'solarpower');
  } else if (setup === 'facade') {
    state.atk = advanceDamageMove(state.def,state.atk,MoveById.facade,state.field)[0].d;
  } else if (setup === 'surf') {
    state.def = advanceDamageMove(state.atk,state.def,MoveById.surf,state.field)[0].d;
  } else if (setup === 'spikes' || setup === 'agility') {
    state.atk = advanceDamageMove(state.atk,state.def,MoveById[setup],state.field)[0].a;
    assert.equal(state.atk.proteanUsed,true);
  }
  state.atk.moves = [id];
  const { atk, def, field: battleField } = makeCalcState();
  const move = MoveById[id];
  const result = calculateDamage(atk,def,move,powerMoveField(atk,def,move,battleField));
  assert.deepEqual(result.damages, rolls, name);
  if (name === 'electromorphosis2') {
    const after = advanceDamageMove(atk,def,move,battleField)[0].a;
    assert.equal(after.electricCharged,false);
    assert.equal(calculateDamage(after,def,move,battleField).damages[0],49);
  }
  if (['colorchange1','transistor','dragonsmaw'].includes(name)) {
    const { ko } = powerUiCalculateSlot(0);
    const [turn,pct,guaranteed] = { colorchange1:[5,97.5,6], transistor:[2,69.1,3], dragonsmaw:[3,25.8,4] }[name];
    assert.equal(ko.metric.guaranteedTurn, guaranteed, name);
    assert.equal(+(ko.metric.cumulative[turn-1]*100).toFixed(1), pct, name);
  }
}
// Original screenshot, with no Special Defense investment on Primarina.
state.atk = side(fixtures[0][1]);
state.def = side({ ...fixtures[0][2], evs: { hp: 32 } });
state.field = makeFieldState();
state.atk.moves = ['thundercage', 'electroball', 'thunderbolt'];
for (const [slot, bp, low, high, twoHitChance] of [[0,80,90,108,1],[1,80,90,108,0.890625],[2,90,102,120,1]]) {
  const { result, ko } = powerUiCalculateSlot(slot);
  assert.deepEqual([result.bp,result.damages[0],result.damages.at(-1),ko.metric.cumulative[1]],
    [bp,low,high,twoHitChance], state.atk.moves[slot]);
  if (slot === 0) assert.match(ko.sub,/조이기/);
}

const commander = { ...side({p:'dondozo', ab:'unaware'}), commanderActive:true };
commander.ranks.atk = 5;
const singles = makeFieldState();
const doubles = makeFieldState({gameType:'Doubles'});
const applied = prepareDamageSide(commander,state.def,doubles);
assert.deepEqual([commander.ranks.atk,applied.ranks.atk,applied.ranks.def], [5,6,2]);
assert.equal(prepareDamageSide(applied,state.def,doubles).ranks.def,2);
assert.equal(prepareDamageSide(commander,state.def,singles).ranks.def,0);

const forecast = side({p:'castform',ab:'forecast',item:'utilityumbrella'});
assert.deepEqual(effectiveTypes(forecast,{weather:'Sun'}), ['Normal']);
assert.deepEqual(effectiveTypes(forecast,{weather:'Snow'}), ['Ice']);
assert.equal(calculateDamage(forecast,state.def,MoveById.weatherball,makeFieldState({weather:'Sun'})).bp,50);
assert.deepEqual(effectiveTypes({...forecast,item:''},{weather:'Rain'},'forecast','cloudnine'),['Normal']);

state.atk = side({p:'gardevoir',ab:'trace'});
state.def = side({p:'gardevoir',ab:'trace'});
assert.equal(makeCalcState().atk.ability,'trace');
state.def = side({p:'weezing',ab:'neutralizinggas'});
assert.equal(makeCalcState().atk.ability,'trace');

const fresh = side({p:'cinderace',ab:'libero'});
const unchanged = advanceDamageMove(fresh,state.atk,MoveById.pyroball,singles)[0].a;
assert.equal(unchanged.proteanUsed,false);
const spent = advanceDamageMove(unchanged,state.atk,MoveById.agility,singles)[0].a;
assert.equal(spent.proteanUsed,true);
assert.deepEqual(spent.types,['Psychic']);
assert.deepEqual(advanceDamageMove(spent,state.atk,MoveById.pyroball,singles)[0].a.types,['Psychic']);

const { normalizePartyPresetMember } = await import('../src/js/04-00-party-presets-state.js');
const target = side({p:'snorlax',ab:'immunity'});
state.def = target;
state.field = singles;
for (const p of ['tatsugiricurlymega','tatsugiridroopymega','tatsugiristretchymega']) {
  const saved = normalizePartyPresetMember({pokemon:p,ability:'commander'});
  assert.equal(saved.ability,'specialorder',p);
  state.atk = side({p,ab:saved.ability});
  state.atk.moves = ['dragonpulse'];
  assert.equal(makeCalcState().atk.ranks.spa,1,p);
  const { result } = powerUiCalculateSlot(0);
  assert.deepEqual([result.damages[0],result.damages.at(-1)], [85,102],p);
  assert.equal(state.atk.ranks.spa,0,p);
}
for (const [pokemon,ability,expected] of [['heatranmega','flashfire','watercompaction'],
  ['heatran','flamebody','flamebody'],['heatran','','']]) {
  assert.equal(normalizePartyPresetMember({pokemon,ability}).ability,expected,pokemon);
}
for (const [form,stat] of [['curly','atk'],['droopy','def'],['stretchy','spe'],['fainted',null]]) {
  const host = prepareDamageSide({...side({p:'dondozo',ab:'unaware'}),commanderActive:true,commanderForm:form},target,doubles);
  const after = advanceDamageMove(host,target,MoveById.orderup,doubles)[0].a;
  for (const k of ['atk','def','spa','spd','spe']) assert.equal(after.ranks[k],k===stat?3:2,form+'/'+k);
  assert.equal(advanceDamageMove(host,target,MoveById.orderup,singles)[0].a.ranks.atk,2);
}
const zangoose = side({p:'zangoose',ab:'toxicboost'});
for (const status of ['Poison','Toxic']) {
  const rolls = calculateDamage({...zangoose,status},target,MoveById.slash,singles).damages;
  assert.deepEqual([rolls[0],rolls.at(-1)],[144,169],status);
}
const greninja = side({p:'greninjabond',ab:'battlebond'});
const weakened = {...target,hpPct:0.01,fullHP:false};
const attack = (a,d) => advanceDamageMove(a,d,MoveById.surf,singles)[0].a;
const boosted = attack(greninja,weakened);
assert.equal(boosted.bondTriggered,true);
for (const k of ['atk','spa','spe']) assert.equal(attack(boosted,weakened).ranks[k],1,k);
assert.equal(attack(greninja,{...weakened,noReserve:true}).bondTriggered,false);
assert.equal(attack(greninja,target).bondTriggered,false);
const houndoom = side({p:'houndoom',ab:'flashfire'});
const charged = advanceDamageMove(target,houndoom,MoveById.flamethrower,singles)[0].d;
const changed = {...charged,ability:'earlybird'};
assert.deepEqual(calculateDamage(changed,target,MoveById.flamethrower,singles).damages,
  calculateDamage(charged,target,MoveById.flamethrower,singles).damages);
assert.ok(advanceDamageMove(target,changed,MoveById.flamethrower,singles)[0].damage > 0);
console.log('M-D ability checks passed (20 reference matchups, 320 rolls and weekly sync regressions).');

// Level 50, Hardy, uninvested unless specified. These ranges use the pinned M-D simulator.
function moveCard(attacker, defender, move, field = singles) {
  state.atk = { ...attacker, moves: [move] };
  state.def = defender;
  state.field = field;
  return powerUiCalculateSlot(0);
}
function checkCard(card, bp, low, high) {
  assert.deepEqual([card.result.bp, card.result.damages[0], card.result.damages.at(-1)], [bp, low, high]);
}
const snorlax = side({p:'snorlax', ab:'immunity'});
const regidrago = side({p:'regidrago', ab:'dragonsmaw', evs:{hp:1}});
checkCard(moveCard(regidrago,snorlax,'dragonenergy'),150,118,139);
const halfEnergy = moveCard(withBattleHp(regidrago,138),snorlax,'dragonenergy');
checkCard(halfEnergy,75,58,70);
assert.equal(halfEnergy.ko.metric.cumulative[1],0);
assert.equal(moveCard(withBattleHp(regidrago,1),snorlax,'dragonenergy').result.bp,1);

const regigigas = side({p:'regigigas', ab:'slowstart'});
const snorlax236 = side({p:'snorlax', ab:'immunity', evs:{hp:1}});
checkCard(moveCard(regigigas,snorlax236,'crushgrip'),120,72,85);
checkCard(moveCard(regigigas,withBattleHp(snorlax236,118),'crushgrip'),60,36,43);
assert.equal(moveCard(regigigas,withBattleHp(snorlax236,1),'crushgrip').result.bp,1);
const repeatedGrip = moveCard({...regigigas,slowStartActive:false},snorlax236,'crushgrip');
checkCard(repeatedGrip,120,144,169);
assert.equal(repeatedGrip.ko.metric.cumulative[1],0);
assert.equal(repeatedGrip.movePower.eff,'—');

const tyranitar = side({p:'tyranitar', ab:'unnerve'});
tyranitar.ranks.atk = -1;
const intimidated = {...tyranitar,statsLoweredThisTurn:true};
const lash = moveCard(intimidated,snorlax,'lashout',doubles);
checkCard(lash,150,102,121);
assert.equal(lash.ko.metric.cumulative[1],0);
checkCard(moveCard(finishDamageTurn(intimidated,snorlax,doubles),snorlax,'lashout',doubles),75,51,61);

const primarina = side({p:'primarina', ab:'torrent'});
checkCard(moveCard(primarina,snorlax,'round',doubles),60,26,31);
const chorus = moveCard({...primarina,roundFollowup:true},snorlax,'round',doubles);
checkCard(chorus,120,51,61);
assert.equal(chorus.ko.metric.cumulative[3],0);
const firstSinger = advanceDamageMove(snorlax,primarina,MoveById.round,doubles)[0];
assert.ok(firstSinger.d.roundFollowup);
assert.equal(finishDamageTurn(firstSinger.d,firstSinger.a,doubles).roundFollowup,false);

const kangaskhan = side({p:'kangaskhanmega', ab:'parentalbond', item:'kangaskhanite'});
const regieleki = side({p:'regieleki', ab:'transistor', evs:{hp:32}});
assert.equal(effectiveSpeed(kangaskhan,singles,regieleki),120);
for (const [item, rank, speed] of [['',-2,110],['whiteherb',0,220],['clearamulet',0,220]]) {
  const hits = advanceDamageMove(kangaskhan,{...regieleki,item},MoveById.rocktomb,singles);
  assert.ok(hits.length);
  for (const hit of hits) {
    assert.equal(hit.d.ranks.spe,rank,item);
    assert.equal(effectiveSpeed(hit.d,singles,hit.a),speed,item);
    assert.equal(hit.d.statsLoweredThisTurn,item !== 'clearamulet',item);
    assert.equal(hit.d.item,item === 'whiteherb' ? '' : item);
  }
}
assert.ok(advanceDamageMove(kangaskhan,regieleki,MoveById.crunch,singles).every(hit=>hit.d.ranks.def === 0));
console.log('M-D move checks passed (HP scaling, same-turn conditions, KO and per-hit rank changes).');

const punkRock = side({p:'toxtricity', ab:'punkrock'});
for (const [ab,low,high] of [['moldbreaker',34,41], ['ironfist',17,20]]) {
  checkCard(moveCard(side({p:'pangoro',ab}),punkRock,'hypervoice'),90,low,high);
}
for (const [p,ab,move,q,defAbility,stat,self,other,item] of [
  ['excadrill','moldbreaker','rocktomb','registeel','clearbody','spe',0,-1],
  ['excadrill','sandrush','rocktomb','registeel','clearbody','spe',0,0],
  ['excadrill','moldbreaker','rocktomb','torkoal','whitesmoke','spe',0,-1],
  ['excadrill','moldbreaker','rocktomb','corviknight','mirrorarmor','spe',0,-1],
  ['excadrill','sandrush','rocktomb','corviknight','mirrorarmor','spe',-1,0],
  ['excadrill','sandrush','rocktomb','corviknight','mirrorarmor','spe',0,0,'clearamulet'],
  ['pangoro','moldbreaker','snarl','serperior','contrary','spa',0,-1],
  ['pangoro','ironfist','snarl','serperior','contrary','spa',0,1],
  ['pangoro','moldbreaker','snarl','vivillon','shielddust','spa',0,-1],
  ['pangoro','ironfist','snarl','vivillon','shielddust','spa',0,0],
]) {
  const hits = advanceDamageMove(side({p,ab}),side({p:q,ab:defAbility,item}),MoveById[move],singles);
  assert.ok(hits.length);
  for (const {a,d} of hits) assert.deepEqual([a.ranks[stat],d.ranks[stat]], [self,other], [ab,defAbility,item].join('/'));
}
const milotic = side({p:'milotic',ab:'marvelscale'});
checkCard(moveCard({...snorlax,item:'gengarite'},milotic,'fling'),80,40,48);
assert.match(moveCard(side({p:'gengar',ab:'cursedbody',item:'gengarite'}),milotic,'fling').issue,/메가스톤/);
console.log('[PASS] Mold Breaker, reflected guaranteed drops and Mega Stone Fling');
