import { readSourceFileSync as readFileSync } from './source-utils.mjs';
// Regression checks for the one-exchange, HP-first inference contract.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const html = readFileSync(path.join(root, 'pokemon-champions-calculator-v3.html'), 'utf8');
const data = Object.fromEntries([...html.matchAll(/<script id="(data-[^"]+)" type="application\/json">([\s\S]*?)<\/script>/g)].map(m => [m[1], m[2]]));
const elements = new Map();
function element(id = '') {
  return { id, textContent: data[id] || '', innerHTML: '', value: '', checked: false, dataset: {}, style: {}, listeners: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }, querySelectorAll() { return []; }, querySelector() { return null; },
    closest() { return null; }, appendChild() {}, remove() {}, setAttribute() {}, getAttribute() { return null; } };
}
const document = { getElementById(id) { if (!elements.has(id)) elements.set(id, element(id)); return elements.get(id); },
  querySelectorAll() { return []; }, querySelector() { return null; }, createElement() { return element(); }, addEventListener() {} };
const ctx = vm.createContext({ console, setTimeout, clearTimeout, document, window: { innerWidth: 1280, addEventListener() {} }, requestAnimationFrame(fn) { fn(); } });
const dir = path.join(root, 'src/js');
vm.runInContext(fs.readdirSync(dir).filter(n => n.endsWith('.js') && !n.startsWith('05') && !n.includes('theme')).sort().map(n => readFileSync(path.join(dir, n), 'utf8')).join('\n'), ctx);

let passed=0;
function check(name,code){const start=Date.now();try{vm.runInContext('(()=>{'+code+'})()',ctx,{timeout:60000});passed++;console.log('[PASS] '+name+' ('+(Date.now()-start)+' ms)');}catch(e){console.error('[FAIL] '+name+': '+e.stack);process.exitCode=1;}}
vm.runInContext(`const initialReverse = JSON.stringify(revCalcState); function setupExchange(my,opp,myMove,oppMove,order='my-first',item=''){ Object.assign(revCalcState,{hpTolerance:0},JSON.parse(initialReverse));revCalcState.my=makeSideState(my); revCalcState.opp.pokemonIdx=opp;revCalcState.myMove=myMove;revCalcState.myMoveSet=[myMove,'','',''];revCalcState.oppMove=oppMove;revCalcState.oppItemKnown=item;revCalcState.turnOrder=order; } function requireCheck(c,message){if(!c)throw new Error(message);} `,ctx);
check('First-hit HP reaches the Eruption retaliation',`
 setupExchange('garchomp','typhlosion','dragonclaw','eruption');revCalcState.observedTheirPct='54';revCalcState.observedMyHp='154';const r=rcAnalyze();globalThis.eruptionResult=r;requireCheck(r.total>0,JSON.stringify(r));requireCheck(r.candidates.some(c=>c.nature==='brave'&&c.hpEv===0&&c.defEv===0&&c.atkEv===0),'allowed H0 C0 missing');requireCheck(r.candidates.every(c=>RC_NATURE_IDS.includes(c.nature)),'excluded nature entered inference');console.log(JSON.stringify({total:r.total,groups:r.groupTotal}));
`);


check('H32 is an absolute priority before likelihood; defense below H32 is outside this assumption',`
const pairs=rcHpFirstSpreads('def',true);requireCheck(pairs[0].hp===32&&pairs[0].defense===0,'H32 B0 must be first');requireCheck(pairs.every(p=>p.hp===32||p.defense===0),'B below H32');requireCheck(rcCompareCandidates({defStat:'def',hpEv:32,defEv:0,totalScore:.01},{defStat:'def',hpEv:16,defEv:0,totalScore:1})<0,'H32 priority lost to score');requireCheck(rcCompareCandidates({defStat:'spd',hpEv:32,defEv:0,totalScore:.01},{defStat:'spd',hpEv:32,defEv:20,totalScore:1})<0,'unneeded D preferred');
`);
check('Ground immunity and absorption retain true HP in observed exchanges',`
  setupExchange('garchomp','eelektrossmega','bulldoze','');
  revCalcState.observedTheirPct='100';
  const a=revCalcState.my, d=rcBuildOpponentState(PokemonById.eelektrossmega,{ability:'eelevate',item:'eelektrossite'});
  const paths=rcExchangePaths(a,d,MoveById.bulldoze,null,'my-first',new Map());
  requireCheck(paths.length && paths.every(p=>rcHp(p.opp)===160),'immune observation should retain full HP');
  requireCheck(!rcExchangePaths(a,{...d,forcedGrounded:true},MoveById.bulldoze,null,'my-first',new Map()).length,'grounded observation cannot retain full HP');
  setupExchange('blastoise','vaporeon','waterpulse','');
  revCalcState.observedTheirPct='73';
  const injured=rcSetHp(rcBuildOpponentState(PokemonById.vaporeon,{ability:'waterabsorb'}),100);
  const absorbed=rcExchangePaths(revCalcState.my,injured,MoveById.waterpulse,null,'my-first',new Map());
  requireCheck(absorbed.length && absorbed.every(p=>rcHp(p.opp)===151),'absorption must heal before matching observed HP');
`);
check('Receiver HP is matched before Sitrus or Leftovers; recovery advances the exchange',`
setupExchange('garchomp','snorlax','earthquake','', 'my-first','sitrusberry');revCalcState.observedTheirPct='49';const a=revCalcState.my,d=rcBuildOpponentState(PokemonById.snorlax,{item:'sitrusberry'});const p=rcExchangePaths(a,d,MoveById.earthquake,null,'my-first',new Map());requireCheck(p.some(p=>rcHp(p.opp)===175&&p.opp.item===''),'Sitrus after HP missing');revCalcState.oppItemKnown='leftovers';revCalcState.observedTheirPct='57';d.item='leftovers';const l=rcExchangePaths(a,d,MoveById.earthquake,null,'my-first',new Map());requireCheck(l.some(p=>rcHp(p.opp)===149&&p.opp.item==='leftovers'),'Leftovers final HP missing');
`);
check('Hit timing does not add end-turn recovery',`
setupExchange('garchomp','snorlax','earthquake','', 'my-first','leftovers');revCalcState.observationTiming='hit';revCalcState.observedTheirPct='57';const d=rcBuildOpponentState(PokemonById.snorlax,{item:'leftovers'});requireCheck(rcExchangePaths(revCalcState.my,d,MoveById.earthquake,null,'my-first',new Map()).some(p=>rcHp(p.opp)===135),'unexpected extra recovery');
`);
check('Avalanche and Payback use the recorded hit and order',`
for(const f of [{my:'snorlax',opp:'swampert',m:'bodyslam',o:'avalanche',pct:'66',hp:'166'},{my:'garchomp',opp:'umbreon',m:'crunch',o:'payback',pct:'90',hp:'141'}]){setupExchange(f.my,f.opp,f.m,f.o);revCalcState.observedTheirPct=f.pct;revCalcState.observedMyHp=f.hp;const d=rcBuildOpponentState(PokemonById[f.opp]);const p=rcExchangePaths(revCalcState.my,d,MoveById[f.m],MoveById[f.o],'my-first',new Map());requireCheck(p.length>0,f.o+' lost observed path');}
`);
check('Independent multi-hit damage and Multiscale changes are preserved',`
setupExchange('kangaskhanmega','dragonite','icepunch','');const d=rcBuildOpponentState(PokemonById.dragonite,{ability:'multiscale'}),out=rcHitOutcomes(revCalcState.my,d,MoveById.icepunch,makeFieldState(),new Map());requireCheck(Math.abs(out.reduce((n,o)=>n+o.chance,0)-1)<1e-9,'probability mass');requireCheck(Math.max(...out.map(o=>o.damage))===130,'second hit kept Multiscale');requireCheck(out.length>16,'independent hit outcomes collapsed');
`);
check('Consumed Occa is absent from the next attack state',`
setupExchange('charizard','scizor','flamethrower','', 'my-first','occaberry');const d=rcBuildOpponentState(PokemonById.scizor,{evs:{hp:32,spd:20},nature:'careful',item:'occaberry'});revCalcState.observedTheirPct='42';const paths=rcExchangePaths(revCalcState.my,d,MoveById.flamethrower,null,'my-first',new Map());requireCheck(paths.length>0,'observed berry path missing');requireCheck(paths.every(p=>p.opp.item===''),'berry reused');
`);
check('Known immunities preserve unchanged-HP observations',`
setupExchange('garchomp','rotomwash','earthquake','');revCalcState.observedTheirPct='100';requireCheck(rcExchangePaths(revCalcState.my,rcBuildOpponentState(PokemonById.rotomwash),MoveById.earthquake,null,'my-first',new Map()).length>0,'zero damage discarded');
`);
check('Counter derives the last received hit and missing Stockpile gives an actionable error',`
setupExchange('garchomp','snorlax','dragonclaw','counter');const d=rcBuildOpponentState(PokemonById.snorlax);revCalcState.observedTheirPct='65';revCalcState.observedMyHp='21';requireCheck(rcExchangePaths(revCalcState.my,d,MoveById.dragonclaw,MoveById.counter,'my-first',new Map()).length>0,'Counter 81 x 2 failed');setupExchange('arbok','snorlax','spitup','');revCalcState.observedTheirPct='50';requireCheck(rcAnalyze().error.includes('비축'),'missing input masquerades as no candidates');
`);
check('Forecast uses consumed state and retains both speed outcomes',`
setupExchange('garchomp','snorlax','dragonclaw','crunch');const a=revCalcState.my,d=rcBuildOpponentState(PokemonById.snorlax);revCalcState.observedTheirPct='65';revCalcState.observedMyHp='149';const paths=rcExchangePaths(a,d,MoveById.dragonclaw,MoveById.crunch,'my-first',new Map());const c={nature:'hardy',ability:d.ability,item:'',hpEv:0,defEv:0,defStat:'def',atkEv:0,atkStat:'atk',speEvMin:0,speEvMax:32,paths};const f=rcForecastDirect(c,'dragonclaw','my',false);requireCheck(!!f.summary&&f.summary.order==='내 선공','next move order absent');requireCheck(rcBattleOrder(a,rcSetHp({...a},rcHp(a)),MoveById.dragonclaw,MoveById.dragonclaw,makeFieldState()).length===2,'tie forced');
`);
check('Changes invalidate the previous observation snapshot',`
setupExchange('garchomp','snorlax','dragonclaw','crunch');revCalcState.results={inputKey:rcAnalysisCacheKey(),results:[]};revCalcState.observedTheirPct='0';requireCheck(rcInvalidateChangedObservation()&&revCalcState.results===null&&revCalcState.resultsStale,'stale result remained');
`);
check('Forecast covers every matching Eruption candidate',`
 setupExchange('garchomp','typhlosion','dragonclaw','eruption');const f=rcComputeExchangeForecast(eruptionResult, {allCandidates:true});requireCheck(f.my.length===1&&f.my[0].incoming?.summary,'forecast omitted');console.log(JSON.stringify({own:f.my[0].summary,incoming:f.my[0].incoming.summary}));
`);
check('Highest matching HP and example completions obey the HP-first budget',`
 setupExchange('garchomp','typhlosion','dragonclaw','eruption');const r=eruptionResult;const highestHp=Math.max(...r.candidates.map(c=>c.hpEv));requireCheck(r.results[0].hpEv===highestHp,'highest matching HP lost first position');for(const c of r.candidates)requireCheck(c.hpEv===32||((c.defEv||0)===0),'split bulk entered main pool');for(const group of r.results){const sample=rcRoleCompletionInfo(group,r.speedActive);requireCheck(sample.evs.hp===32||(!sample.evs.def&&!sample.evs.spd),'completion introduced split bulk');requireCheck(Object.values(sample.evs).reduce((a,b)=>a+b,0)<=66,'over-budget example');requireCheck(group.members.length>0,'exact group members missing');}
`);
check('A known resist berry and ability constrain inference and the next KO',`
 setupExchange('charizard','scizor','flamethrower','','my-first','occaberry');revCalcState.oppAbilityKnown='technician';revCalcState.observedTheirPct='42';const r=rcAnalyze();requireCheck(r.total>0,'known-berry candidates missing');requireCheck(r.candidates.every(c=>c.ability==='technician'&&c.paths.every(p=>p.opp.item==='')),'known ability or spent berry lost');requireCheck(rcComputeExchangeForecast(r, {allCandidates:true}).my[0].summary.koState==='KO 확정','spent berry reduced the next attack again');
`);
check('End-turn HP includes sand, weather suppression, terrain and Leftovers once',`
 setupExchange('snorlax','altaria','tackle','');let a=revCalcState.my,d=rcBuildOpponentState(PokemonById.altaria,{ability:'naturalcure'});const max=calcStats(a).hp,half=Math.floor(max/2);a=rcSetHp({...a,item:'leftovers'},half);requireCheck(rcHp(rcEndOfExchange(a,d,{weather:'Sand',terrain:'none'}))===half,'sand and Leftovers did not offset');requireCheck(rcHp(rcEndOfExchange(a,{...d,ability:'cloudnine'},{weather:'Sand',terrain:'none'}))===half+Math.floor(max/16),'weather suppression ignored');requireCheck(rcHp(rcEndOfExchange(a,d,{weather:'none',terrain:'Grassy'}))===half+2*Math.floor(max/16),'terrain/Leftovers double-count');requireCheck(rcHp(rcEndOfExchange(rcSetHp(a,1),d,{weather:'Sand',terrain:'Grassy'}))===0,'residual damage faint revived');
`);
check('Next-turn damage identifies the missing condition and names the HP denominator once per side',`
 setupExchange('garchomp','snorlax','earthquake','crunch');
 const empty=rcForecastDirect({paths:[]},'earthquake','my',false);
 requireCheck(rcRenderFollowupMoveChip(empty).includes('기술·차단 상태 확인 필요'),'missing damage reason');
 const available={move:MoveById.crunch,summary:{rawMin:1,rawMax:2,pctMin:1,pctMax:2,koState:'KO 불가'}};
 for(const [side,basis] of [['my','상대 최대 HP 기준'],['opp','내 최대 HP 기준']]){
   const html=rcRenderForecastSide({[side]:[available,available]},side);
   requireCheck(html.split(basis).length===2 && html.includes('피해율 · '+basis+'</p>'),'visible damage denominator for '+side);
 }
`);
check('The preceding attack uses its own side of the screens',`
 setupExchange('garchomp','snorlax','counter','crunch');const a=revCalcState.my,d=rcBuildOpponentState(PokemonById.snorlax),base=makeFieldState();const screened=rcForecastHit(a,d,MoveById.counter,MoveById.crunch,base,false,new Map(),{...base,defReflect:true});const plain=rcForecastHit(a,d,MoveById.counter,MoveById.crunch,base,false,new Map(),base);requireCheck(screened.length>0&&plain.length>0,'Counter follow-up missing');requireCheck(Math.max(...screened.map(x=>x.damage))<Math.max(...plain.map(x=>x.damage)),'preceding screen ignored');
`);
check('Fickle Beam retains ordinary and boosted observed outcomes',`
 setupExchange('hydrapple','snorlax','ficklebeam','');const a=revCalcState.my,d=rcBuildOpponentState(PokemonById.snorlax);const normal=rcHitOutcomes({...a,fickleBeamMode:'normal'},d,MoveById.ficklebeam,makeFieldState(),new Map());const auto=rcHitOutcomes({...a,fickleBeamMode:'auto'},d,MoveById.ficklebeam,makeFieldState(),new Map());requireCheck(Math.max(...auto.map(x=>x.damage))>Math.max(...normal.map(x=>x.damage)),'boosted branch omitted');requireCheck(Math.abs(auto.reduce((n,x)=>n+x.chance,0)-1)<1e-9,'branch probabilities');
`);
check('An observation before residual healing advances once before the next turn',`
 setupExchange('garchomp','snorlax','earthquake','','my-first','leftovers');revCalcState.observationTiming='hit';revCalcState.observedTheirPct='57';const d=rcBuildOpponentState(PokemonById.snorlax,{item:'leftovers'});const p=rcExchangePaths(revCalcState.my,d,MoveById.earthquake,null,'my-first',new Map()).find(p=>rcHp(p.opp)===135);requireCheck(!!p,'pre-recovery path absent');requireCheck(rcHp(rcForecastStartState(p,'opp'))===149,'next turn lost residual recovery');revCalcState.observationTiming='end';p.opp=rcSetHp(p.opp,149);requireCheck(rcHp(rcForecastStartState(p,'opp'))===149,'end observation recovered twice');
`);
check('Observed damage blocks preserve HP and observed Weakness Policy changes final ranks',`
 setupExchange('garchomp','mimikyu','earthquake','playrough');revCalcState.observedTheirPct='87';revCalcState.observedMyHp='100';const shielded=rcBuildOpponentState(PokemonById.mimikyu,{ability:'disguise'});
 const blocked=rcHitOutcomes(revCalcState.my,shielded,MoveById.earthquake,makeFieldState(),new Map());
 requireCheck(blocked.every(h=>h.hp===114&&h.damage===0&&h.broken),'Disguise HP loss must stay separate from direct damage');
 setupExchange('garchomp','archaludon','earthquake','flashcannon','my-first','weaknesspolicy');
 const d=rcBuildOpponentState(PokemonById.archaludon,{evs:{hp:32},item:'weaknesspolicy'});
 const rows=rcAdvanceAttack(revCalcState.my,d,MoveById.earthquake,makeFieldState(),new Map());
 requireCheck(rows.some(p=>rcHp(p.d)>0&&p.d.ranks.atk===2&&p.d.ranks.spa===2&&p.d.item===''),'known item did not activate');
`);
check('Speed Boost is applied once after observation and reverses next-turn order', `
 setupExchange('garchomp','blaziken','dragonclaw','flamethrower');
 const a=revCalcState.my,d=rcBuildOpponentState(PokemonById.blaziken,{ability:'speedboost'});
 requireCheck(rcBattleOrder(a,d,MoveById.dragonclaw,MoveById.flamethrower,makeFieldState())[0]==='my-first','fixture initial order');
 const p=rcExchangePaths(a,d,MoveById.dragonclaw,MoveById.flamethrower,'my-first',new Map())[0];
 requireCheck(p.opp.ranks.spe===1,'end-turn speed boost absent');
 requireCheck(rcEndOfExchange(p.opp,p.my,p.field,true).ranks.spe===1,'boost applied twice');
 const c={nature:'hardy',ability:'speedboost',item:'',hpEv:0,defEv:0,defStat:'def',atkEv:0,atkStat:'spa',speEvMin:0,speEvMax:0,paths:[p]};
 requireCheck(rcForecastDirect(c,'dragonclaw','my',false).summary.order==='상대 선공','next-turn order used old speed');
 requireCheck(rcNextStateSummary(c).opp.events.some(s=>s.includes('가속')),'state event absent');
`);
check('Stamina reaches the next card without changing the first observed hit', `
 setupExchange('garchomp','archaludon','dragonclaw','');const d=rcBuildOpponentState(PokemonById.archaludon,{ability:'stamina'});
 const plain=calculateDamage(revCalcState.my,d,MoveById.dragonclaw,makeFieldState()).damages;
 const rows=rcAdvanceAttack(revCalcState.my,d,MoveById.dragonclaw,makeFieldState(),new Map());
 requireCheck(rows.every(p=>p.d.ranks.def===1),'stamina missing');requireCheck(Math.min(...rows.map(p=>p.damage))===Math.min(...plain),'boost applied before observed damage');
 requireCheck(Math.max(...calculateDamage(revCalcState.my,rows[0].d,MoveById.dragonclaw,makeFieldState()).damages)<Math.max(...plain),'next defense unchanged');
`);
check('Cards retain uncapped damage even if either attacker would faint first', `
 setupExchange('garchomp','snorlax','earthquake','bodyslam');
 const a=rcSetHp(revCalcState.my,1),d=rcSetHp(rcBuildOpponentState(PokemonById.snorlax),1);
 const p={my:a,opp:d,field:makeFieldState(),order:'my-first'};
 const c={hpEv:0,defStat:'def',atkStat:'atk',speEvMin:0,speEvMax:0,paths:[p]};
 const own=rcForecastDirect(c,'earthquake','my',false),opp=rcForecastDirect(c,'bodyslam','opp',false);
 requireCheck(own.summary.rawMin>1&&opp.summary.rawMin>1,'damage clipped or replaced with zero');
 requireCheck(own.summary.koState==='KO 확정'&&opp.summary.koState==='KO 확정','landed move KO missing');
 requireCheck(rcRenderFollowupMoveChip(own).includes(own.summary.rawMin+'~'+own.summary.rawMax),'absolute damage missing');
`);
check('A hypothetical opponent move is independent from this observation', `
 setupExchange('garchomp','snorlax','earthquake','bodyslam');const before=rcAnalysisCacheKey();
 rcSetMovePickerValue('predictedOppMove','crunch');
 requireCheck(revCalcState.oppMove==='bodyslam' && rcAnalysisCacheKey()===before,'forecast move rewrote the observation');
 requireCheck(rcMovePoolForPicker('predictedOppMove').some(m=>m.id==='crunch'),'matchup comparison missing a learnable move');
`);
check('Automatic unknown items include relevant offensive boosts', `
 setupExchange('garchomp','archaludon','earthquake','flashcannon','my-first','unknown');
 const ids=rcActiveItemCandidates();requireCheck(ids.includes('expertbelt')&&ids.includes('lifeorb'),'automatic special item coverage missing');
 requireCheck(!ids.includes('choiceband'),'irrelevant offensive axis included');
 revCalcState.oppItemKnown='leftovers';requireCheck(rcActiveItemCandidates().join(',')==='leftovers','observed item not fixed');
`);
check('Focus Sash distinguishes observed fainting, natural survival and actual activation', `
 setupExchange('regieleki','gyarados','thunderbolt','', 'my-first','focussash');
 revCalcState.observationTiming='hit';revCalcState.observedTheirPct='0';revCalcState.oppStartHpPct=50;
 const my=revCalcState.my, full=rcBuildOpponentState(PokemonById.gyarados,{item:'focussash'});
 const damaged=rcSetHp(full,Math.floor(calcMaxHp(full)/2));
 requireCheck(!rcValidateExchangeInput(MoveById.thunderbolt,null),'valid partial-HP KO was rejected');
 requireCheck(rcExchangePaths(my,damaged,MoveById.thunderbolt,null,'my-first',new Map()).length>0,'KO missing');
 requireCheck(!rcExchangePaths(my,full,MoveById.thunderbolt,null,'my-first',new Map()).length,'full-HP Sash produced a KO');
 const one=rcSetHp(full,1);revCalcState.hpTolerance=1;
 requireCheck(!rcObservedHpMatches(one,'opp'),'positive HP matched fainting');
 revCalcState.observedTheirPct='1';
 requireCheck(rcObservedHpMatches(one,'opp'),'natural one HP rejected');
 requireCheck(!rcObservedHpMatches(rcSetHp(full,0),'opp'),'fainted candidate matched positive HP');
 requireCheck(!rcExchangePaths(my,full,MoveById.thunderbolt,null,'my-first',new Map()).length,'activated Sash was used as a bulk observation');
`);
check('HP approximation is explicit and does not change exact own HP', `
 setupExchange('garchomp','snorlax','earthquake','bodyslam');const d=rcSetHp(rcBuildOpponentState(PokemonById.snorlax),100);
 revCalcState.observedTheirPct=String(Math.floor(100/calcStats(d).hp*100)+1);requireCheck(!rcObservedHpMatches(d,'opp'),'exact matching broadened');
 revCalcState.hpTolerance=1;requireCheck(rcObservedHpMatches(d,'opp'),'nearby percentage omitted');
 revCalcState.observedMyHp=String(rcHp(revCalcState.my)-1);requireCheck(!rcObservedHpMatches(revCalcState.my,'my'),'own exact HP relaxed');
`);
check('New observation clears transient inputs and cancels stale work while keeping the build', `
 setupExchange('garchomp','snorlax','earthquake','bodyslam');revCalcState.my.evs.atk=32;revCalcState.my.nature='jolly';revCalcState.my.item='lifeorb';
 revCalcState.my.ranks.atk=2;revCalcState.my.tailwind=true;revCalcState.my.flashFireActive=true;revCalcState.observedMyHp='1';revCalcState.observedTheirPct='1';revCalcState.predictedOppMove='crunch';revCalcState.analyzing=true;revCalcState.results={total:1};
 const run=revCalcState.analysisRunId;rcNewObservation({render:false});
 requireCheck(revCalcState.my.evs.atk===32&&revCalcState.my.nature==='jolly'&&revCalcState.my.item==='lifeorb'&&revCalcState.myMoveSet[0]==='earthquake','build lost');
 requireCheck(!revCalcState.my.ranks.atk&&!revCalcState.my.tailwind&&!revCalcState.my.flashFireActive&&revCalcState.my.hpPct===1,'transient own state leaked');
 requireCheck(!revCalcState.results&&!revCalcState.analyzing&&revCalcState.analysisRunId>run&&revCalcState.observedMyHp===''&&revCalcState.opp.pokemonIdx===''&&!revCalcState.predictedOppMove && !revCalcState.oppMove,'old observation leaked');
`);
check('Observed self setup and recovery moves reach the final state', `
 setupExchange('garchomp','snorlax','swordsdance','bodyslam');
 const d=rcBuildOpponentState(PokemonById.snorlax);
 const p=rcExchangePaths(revCalcState.my,d,MoveById.swordsdance,MoveById.bodyslam,'my-first',new Map())[0];
 requireCheck(p.my.ranks.atk===2&&p.my.stateEvents.some(e=>e.includes('칼춤')),'observed self boost missing');
 setupExchange('garchomp','slowbro','dragonclaw','slackoff');const slow=rcSetHp(rcBuildOpponentState(PokemonById.slowbro),50);
 const rows=rcAdvanceAttack(slow,revCalcState.my,MoveById.slackoff,makeFieldState(),new Map());
 requireCheck(rcHp(rows[0].a)>50,'observed recovery not applied');
`);
check('Observed random move conditions are not reused as next-turn guarantees', `
 setupExchange('hydrapple','snorlax','ficklebeam','bodyslam');
 const a={...revCalcState.my,fickleBeamMode:'boosted'};
 requireCheck(rcNextObservedState(a,'my').fickleBeamMode==='auto'&&a.fickleBeamMode==='boosted','random observed boost leaked into next turn or mutated observation');
`);
check('Observed Balloon consumption and Double Shock type loss reach the next state', `
 setupExchange('pawmot','snorlax','doubleshock','earthquake','my-first','airballoon');
 const d=rcBuildOpponentState(PokemonById.snorlax,{evs:{hp:32},item:'airballoon'});
 const row=rcAdvanceAttack(revCalcState.my,d,MoveById.doubleshock,makeFieldState(),new Map())[0];
 requireCheck(row.d.item===''&&row.d.stateEvents.some(e=>e.includes('풍선')),'balloon remained');
 requireCheck(!row.a.types.includes('Electric')&&row.a.types.includes('Fighting'),'electric type retained');
 const plain=calculateDamage(d,revCalcState.my,MoveById.earthquake,makeFieldState()).damages;
 const changed=calculateDamage(d,row.a,MoveById.earthquake,makeFieldState()).damages;
 requireCheck(Math.max(...changed)<Math.max(...plain),'new defensive typing ignored');
 requireCheck(rcForecastDirect({paths:[]},'doubleshock','my',false).unavailable,'reused type-consuming move');
`);
check('Glaive Rush exposure applies to the later observed hit and clears on action', `
 setupExchange('baxcalibur','snorlax','glaiverush','bodyslam');const d=rcBuildOpponentState(PokemonById.snorlax,{evs:{hp:32}});
 const row=rcAdvanceAttack(revCalcState.my,d,MoveById.glaiverush,makeFieldState(),new Map())[0];
 requireCheck(row.a.glaiveRushExposed,'exposure absent');
 const normal=calculateDamage(d,revCalcState.my,MoveById.bodyslam,makeFieldState()).damages;
 const exposed=calculateDamage(d,row.a,MoveById.bodyslam,makeFieldState()).damages;
 requireCheck(exposed.every((v,i)=>v===normal[i]*2),'exposure multiplier absent');
 const cleared=rcAdvanceAttack(row.a,d,MoveById.icepunch,makeFieldState(),new Map())[0];requireCheck(!cleared.a.glaiveRushExposed,'exposure did not end on action');
`);
check('Projected Life Orb pruning preserves the exhaustive observed path distribution', `
 for (const order of ['my-first','opp-first']) {
   setupExchange('garchomp','typhlosion','dragonclaw','eruption',order,order==='my-first'?'lifeorb':'');
   if(order==='opp-first')revCalcState.my.item='lifeorb';
   const a=revCalcState.my,d=rcBuildOpponentState(PokemonById.typhlosion,{evs:{hp:32,spa:16},item:revCalcState.oppItemKnown});
   const all=rcExchangePaths(a,d,MoveById.dragonclaw,MoveById.eruption,order,new Map(),false);
   const signature=paths=>paths.map(p=>[rcHp(p.my),rcHp(p.opp),p.chance].join('|')).sort().join(';');
   for(const index of [0,Math.floor(all.length/2),all.length-1]) {
     const sample=all[index];requireCheck(!!sample,'exhaustive fixture empty');
     revCalcState.observedMyHp=String(sample.myHitHp);revCalcState.observedTheirPct=String(Math.floor(sample.oppHitHp/calcStats(sample.opp).hp*100));
     const expected=all.filter(p=>rcObservedHpMatches(p.my,'my',p.myHitHp)&&rcObservedHpMatches(p.opp,'opp',p.oppHitHp));
     const actual=rcExchangePaths(a,d,MoveById.dragonclaw,MoveById.eruption,order,new Map());
     requireCheck(signature(actual)===signature(expected),'pruning changed paths for '+order+' sample '+index);
   }
 }
`);
check('Exchange reuse preserves each build and does not accumulate probability weights', `
 setupExchange('garchomp','typhlosion','dragonclaw','eruption');
 const a=revCalcState.my,d=rcBuildOpponentState(PokemonById.typhlosion,{nature:'hardy'}),cache=new Map(),paths=new Map();
 const first=rcCachedExchangePaths(a,d,MoveById.dragonclaw,MoveById.eruption,'my-first',cache,paths);
 const weight=first.reduce((n,p)=>n+p.chance,0);rcCompactPaths(first);
 const other={...d,nature:'serious',evs:{...d.evs,atk:20,spe:8}};
 const reused=rcCachedExchangePaths(a,other,MoveById.dragonclaw,MoveById.eruption,'my-first',cache,paths);
 const fresh=rcExchangePaths(a,other,MoveById.dragonclaw,MoveById.eruption,'my-first',new Map());
 requireCheck(paths.size===1,'equivalent exchange not reused');
 requireCheck(reused.every(p=>p.opp.nature==='serious'&&p.opp.evs.atk===20&&p.opp.evs.spe===8),'cached build leaked');
 requireCheck(Math.abs(reused.reduce((n,p)=>n+p.chance,0)-weight)<1e-9&&fresh.length===reused.length,'probabilities changed during reuse');
 requireCheck(reused.every((p,i)=>rcHp(p.my)===rcHp(fresh[i].my)&&rcHp(p.opp)===rcHp(fresh[i].opp)),'cached HP differs');
`);
check('Forecast move badges reflect the effective weather type',`
 setupExchange('charizard','snorlax','weatherball','crunch');
 const c={nature:'hardy',hpEv:0,defStat:'spd',defEv:0,atkStat:'atk',atkEv:0,speEvMin:0,speEvMax:0,paths:[{my:revCalcState.my,opp:rcBuildOpponentState(PokemonById.snorlax),field:{...makeFieldState(),weather:'Rain'},order:'my-first'}]};
 const f=rcForecastDirect(c,'weatherball','my',false);
 requireCheck(f.summary.rawMin>0&&f.types.length===1&&f.types[0]==='Water','Weather Ball type did not follow rain');
 requireCheck(f.categories.length===1&&f.categories[0]==='Special','forecast category missing');
 const html=rcRenderFollowupMoveChip(f);requireCheck(html.includes('t-Water')&&!html.includes('t-Normal'),'card shows base type instead of effective type');
`);
check('Second-hit prefilter preserves recoil, healing, ability ranks and end-turn paths', `
 const fixtures=[
  ['kangaskhanmega','azumarill','thunderpunch','playrough','parentalbond','hugepower','kangaskhanite','lifeorb'],
  ['garchomp','toxapex','dragonclaw','poisonjab','roughskin','regenerator','','rockyhelmet'],
  ['archaludon','scizor','bodypress','bulletpunch','stamina','technician','','sitrusberry'],
  ['charizard','snorlax','flamethrower','crunch','blaze','thickfat','lifeorb','leftovers']
 ];
 const signature=paths=>JSON.stringify(paths,(_key,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
 for(const [my,opp,attack,reply,ability,otherAbility,item,otherItem] of fixtures) for(const order of ['my-first','opp-first']) for(const timing of ['hit','turn-end']) {
  setupExchange(my,opp,attack,reply,order,otherItem);
  revCalcState.observationTiming=timing;revCalcState.field.weather='Sand';
  const a={...revCalcState.my,ability,item,status:'Poison'};
  const d=rcBuildOpponentState(PokemonById[opp],{nature:'hardy',evs:{hp:32,atk:16,def:8},ability:otherAbility,item:otherItem});
  const all=rcExchangePaths(a,d,MoveById[attack],MoveById[reply],order,new Map(),false);
  requireCheck(all.length>0,'empty exhaustive fixture '+my+'/'+opp);
  for(const index of new Set([0,Math.floor(all.length/2),all.length-1])) {
    const p=all[index];revCalcState.observedMyHp=String(p.myHitHp);revCalcState.observedTheirPct=String(Math.floor(p.oppHitHp/calcMaxHp(p.opp)*100+1e-9));
    const expected=all.filter(p=>rcObservedHpMatches(p.my,'my',p.myHitHp)&&rcObservedHpMatches(p.opp,'opp',p.oppHitHp));
    const actual=rcExchangePaths(a,d,MoveById[attack],MoveById[reply],order,new Map());
    requireCheck(signature(actual)===signature(expected.map(({myHitHp,oppHitHp,...endState})=>endState)),'changed full path '+my+'/'+opp+' '+order+' '+timing+' '+index);
  }
 }
`);
check('Only the participant moving first gets the green first-action label', `
 const analysis={move:MoveById.dragonclaw,summary:{pctMin:20,pctMax:25,rawMin:30,rawMax:40,koState:'KO 불가',order:'내 선공'}};
 const first=role=>rcRenderFollowupMoveChip(analysis,role).includes('rc-order--first');
 requireCheck(first('my')&&!first('opp'),'own first action duplicated');
 analysis.summary.order='상대 선공';requireCheck(!first('my')&&first('opp'),'opponent first action missing or duplicated');
 analysis.summary.order='동속';requireCheck(!first('my')&&!first('opp'),'tie mislabeled as first');
`);
check('Showdown observations retain the actual Jolly uninvested build', `
 const cases = [
   ['garchomp','roughskin','dragonclaw','snorlax','immunity','amnesia',100,65,{bell:true}],
   ['garchomp','roughskin','bulldoze','milotic','competitive','dragonpulse',51,69,{}],
   ['jolteon','voltabsorb','thunderbolt','drampa','berserk','dragonpulse',53,45,{pct:65}],
   ['charizard','blaze','inferno','snorlax','immunity','amnesia',153,75,{}],
   ['charizard','blaze','','snorlax','immunity','amnesia',153,100,{}],
   ['snorlax','immunity','belch','garchomp','roughskin','swordsdance',235,100,{}],
   ['weavile','pressure','throatchop','snorlax','immunity','hypervoice',145,68,{}],
   ['persian','limber','fakeout','snorlax','immunity','','',89,{}],
   ['jolteon','voltabsorb','thunderbolt','golisopod','emergencyexit','',140,20,{}],
   ['jolteon','voltabsorb','thunderbolt','golisopod','emergencyexit','waterfall',58,20,{}],
 ];
 for (const [a,ab,m,d,db,dm,myHp,pct,o] of cases) {
   setupExchange(a,d,m,dm,m==='belch'?'opp-first':'my-first');
   const state=revCalcState;
   state.my.ability=ab;state.oppAbilityKnown=db;state.oppItemKnown='';state.hpTolerance=0;
   if (o.bell) {state.my.item='shellbell';setSideCurrentHp(state.my,90);}
   state.oppStartHpPct=o.pct||100;
   state.observedMyHp=String(myHp);state.observedTheirPct=String(pct);
   const result=rcAnalyzeExchange();
   requireCheck(result.candidates?.some(c=>c.nature==='jolly' && c.hpEv===0 && c.atkEv===0 && c.defEv===0 && c.speEvMin===0),a+'/'+m+'/'+d);
 }
`);
check('Priority attacks use the observed opposing action', `
 const a=makeSideState('absol'), d=makeSideState('snorlax'), f=makeFieldState();
 const hp=rcHp(d), outcome=id=>rcAdvanceAttack(a,d,{...MoveById.suckerpunch,observedTargetMove:id},{...f,atkMovesFirst:true},new Map());
 requireCheck(outcome('amnesia').every(p=>rcHp(p.d)===hp),'Sucker Punch hit Amnesia');
 requireCheck(outcome('bodypress').every(p=>rcHp(p.d)<hp),'Sucker Punch failed against an attack');
 requireCheck(rcAdvanceAttack(a,d,{...MoveById.upperhand,observedTargetMove:'bodypress'},{...f,atkMovesFirst:true},new Map()).every(p=>rcHp(p.d)===hp),'Upper Hand hit an ordinary move');
`);
check('Observations distinguish executed and absorbed attacks from missing actions', `
 setupExchange('venusaur','jolteon','',''); const s=revCalcState, f=makeFieldState();
 s.myMoveSet=['solarbeam','','',''];
 requireCheck(!s.myMove && !rcMoveForObservation('my'),'first slot became an observation');
 rcSetMovePickerValue('myMove','solarbeam');
 const a=s.my,d=makeSideState('jolteon');
 const shot=()=>rcAdvanceAttack(a,d,rcMoveForObservation('my'),f,new Map());
 requireCheck(shot().every(row=>row.damage>0),'an observed Solar Beam charged again');
 a.item='powerherb';
 requireCheck(shot().some(row=>row.a.item==='powerherb') && shot().some(row=>!row.a.item),'release forced a single Herb history');
 s.observedTheirPct='50'; s.observedMyHp='1';
 s.observedFields.dealt.isCritical=true;
 Object.assign(s.observedMoveOptions.my,{hitCount:4,tailwind:true});
 rcSetMovePickerValue('myMove','');
 requireCheck(!rcMoveForObservation('my') && !s.observedFields.dealt.isCritical && !s.observedMoveOptions.my.hitCount && s.observedMoveOptions.my.tailwind,'reset leaked move details or cleared field data');
 requireCheck(s.observedTheirPct==='' && s.observedMyHp==='1' && rcValidateExchangeInput(null,null),'empty action retained receiver HP or accepted no evidence');
 const absorb=rcSetHp({...d,ability:'voltabsorb'},40), attack={...MoveById.thunderbolt,observedAction:'executed'};
 requireCheck(rcAdvanceAttack(a,absorb,attack,f,new Map()).every(p=>rcHp(p.d)>40),'absorbed hit lost healing');
`);
check('After a faster U-turn only the incoming matchup supplies damage and speed evidence', `
 setupExchange('garchomp','snorlax','','','unknown',''); const s=revCalcState;
 s.myMoveSet=['','','','']; s.oppAbilityKnown='immunity';
 requireCheck(rcMovePoolForPicker('myMove').some(m=>m.id==='dragonclaw'),'direct observation requires loading a move slot');
 rcSetMovePickerValue('myMove','dragonclaw');
 requireCheck(s.myMove==='dragonclaw' && !s.myMoveSet.some(Boolean),'observation modified the build');
 s.observedTheirPct='65'; const result=rcAnalyzeExchange();
 requireCheck(result.total>0 && result.mode==='def-only' && !result.speedActive,'one-sided observation produced false speed or offense constraints');
 s.observedMyHp='-1'; s.turnOrder='opp-first';
 const repeated=rcAnalyzeExchange();
 const signature=r=>r.candidates.map(c=>[c.nature,c.item,c.ability,c.hpEv,c.defEv,c.atkEv,c.speEvMin,c.speEvMax]);
 requireCheck(JSON.stringify(signature(result))===JSON.stringify(signature(repeated)),'HP or speed of departing foe changed incoming build candidates');
 const forecast=rcNextStateSummary(result.results[0]);
 requireCheck(forecast.my.hpUnobserved && !forecast.opp.hpUnobserved,'missing outgoing damage became a measured HP value');
 rcSetMovePickerValue('myMove',''); rcSetMovePickerValue('oppMove','bodyslam');
 requireCheck(!s.myMove && s.oppMove==='bodyslam','receiver-only setup assigned an own action');
`);
check('A comparison move uses the learnset independently of observed and imported moves', `
 setupExchange('garchomp','snorlax','','bodyslam');
 const s=revCalcState; s.myMoveSet=[]; s.oppAbilityKnown='immunity'; s.observedMyHp='130';
 requireCheck(rcMovePoolForPicker('nextMyMove').some(m=>m.id==='earthquake'),'empty observation prevented comparison');
 rcSetMovePickerValue('nextMyMove','earthquake');
 requireCheck(!s.myMove && !rcMoveForObservation('my') && rcVisibleMoveSet().join()==='earthquake','comparison became an observation');
 rcSetMovePickerValue('myMove','dragonclaw');
 s.myMoveSet=['dragonclaw','rockslide','firefang','crunch'];
 const before=JSON.stringify(s.myMoveSet);
 requireCheck(rcMovePoolForPicker('myMove')[0].id==='dragonclaw','imported moves lost priority');
 const withComparison=rcVisibleMoveSet();
 requireCheck(withComparison.includes('earthquake') && withComparison.includes('dragonclaw') && withComparison.length===4,'observed or comparison move missing');
 rcSetMovePickerValue('nextMyMove','');
 requireCheck(JSON.stringify(s.myMoveSet)===before && rcVisibleMoveSet().join()===s.myMoveSet.join(),'comparison modified imported moves');
`);
check('Both Tailwind checkboxes reach the speed filter, battle order and next-turn speed ranges', `
 for (const role of ['my','opp']) {
   const mine=role==='my', order=mine?'my-first':'opp-first';
   setupExchange(mine?'dragonite':'garchomp',mine?'garchomp':'dragonite','dragonclaw','dragonclaw',order,'');
   const s=revCalcState; s.observedMoveOptions[role].tailwind=true;
   const species=PokemonById[s.opp.pokemonIdx], ability=mine?'roughskin':'multiscale';
   s.oppAbilityKnown=ability;
   const my=rcObservationSide(s.my,'my'), foe=rcObservationSide(rcBuildOpponentState(species,{nature:'jolly',ability,item:''}),'opp');
   const field=rcAnalysisField(), info=rcSpeedCandidateInfo(species,'jolly','',field,ability);
   requireCheck(info.valid && info.mySpeed===effectiveSpeed(my,field,foe) && rcOpponentSpeedValue(species,'jolly','',0,ability,field)===effectiveSpeed(foe,field,my),'speed mismatch on '+role);
   const [m,o]=['my','opp'].map(rcMoveForObservation);
   const paths=rcExchangePaths(my,foe,m,o,order,new Map(),false);
   const p=paths[Math.floor(paths.length/2)];
   s.observedMyHp=String(p.myHitHp);s.observedTheirPct=String(Math.floor(p.oppHitHp*100/calcMaxHp(foe)));
   const result=rcAnalyzeExchange(), member=result.candidates.find(c=>c.nature==='jolly' && !c.hpEv && !c.atkEv && !c.defEv);
   requireCheck(member,'real build lost with '+role+' Tailwind');
   s.turnOrder='unknown';
   requireCheck(rcForecastSpeedValues(member,p,foe,m,o,new Map()).includes(0),'forecast discarded the observed order');
 }
`);
check('Starting HP percentages retain every compatible integer and count each build once', `
 setupExchange('machamp','snorlax','seismictoss','','unknown','');
 const s=revCalcState; s.oppAbilityKnown='immunity'; s.oppStartHpPct=50;
 requireCheck(rcStartingHpValues(235,50).join()==='118,119','50% of 235');
 requireCheck(rcStartingHpValues(235,1).join()==='1,2,3,4' && rcStartingHpValues(235,100).join()==='235','display edge');
 requireCheck(rcStartingHpValues(130,.77).join()==='1','precise imported HP ratio');
 for (const [percent,hp] of [[28,68],[29,69]]) {
   s.observedTheirPct=String(percent);
   const result=rcAnalyzeExchange(), members=result.candidates.filter(c=>c.nature==='jolly' && c.hpEv===0);
   requireCheck(members.length===1 && members[0].paths.some(p=>rcHp(p.opp)===hp),'lost starting HP for '+percent+'%');
   requireCheck(Math.abs(members[0].totalScore-.5)<1e-9,'starting HP variants inflated candidate weight');
 }
`);
check('A selected reply must be possible after the first attack', `
 for (const myFirst of [true,false]) {
   setupExchange(myFirst?'regieleki':'gyarados',myFirst?'gyarados':'regieleki',myFirst?'thunderbolt':'waterfall',myFirst?'waterfall':'thunderbolt',myFirst?'my-first':'opp-first','');
   const s=revCalcState; s.oppAbilityKnown=myFirst?'intimidate':'transistor';
   s.observedMyHp=myFirst?String(rcHp(s.my)):'0';s.observedTheirPct=myFirst?'0':'100';
   requireCheck(!rcAnalyzeExchange().total,'a fainted participant executed a reply');
   rcSetMovePickerValue(myFirst?'oppMove':'myMove','');
   requireCheck(rcAnalyzeExchange().total>0,'a one-sided KO was rejected');
 }
`);
check('Match before Sitrus, then use the recovered HP for the observed Eruption', `
 setupExchange('garchomp','typhlosion','dragonclaw','eruption','my-first','sitrusberry');
 const s=revCalcState, foe=rcSetHp(rcBuildOpponentState(PokemonById.typhlosion,{nature:'jolly',ability:'blaze',item:'sitrusberry'}),105);
 s.observedTheirPct='23'; s.observedMyHp='156';
 const [attack,reply]=['my','opp'].map(rcMoveForObservation);
 const paths=rcExchangePaths(s.my,foe,attack,reply,'my-first',new Map());
 requireCheck(paths.some(p=>p.opp.item==='' && rcHp(p.opp)===74 && rcHp(p.my)===156),'berry did not heal before the reply');
 requireCheck(!rcExchangePaths(s.my,{...foe,item:''},attack,reply,'my-first',new Map()).length,'unhealed Eruption matched the same reply');
`);
check('An early multihit berry preserves pre-berry evidence and the later hits still land', `
 setupExchange('dragapult','snorlax','dragondarts','','my-first','sitrusberry');
 const a=revCalcState.my, d=rcSetHp(rcBuildOpponentState(PokemonById.snorlax,{item:'sitrusberry'}),145);
 const m=rcMoveForObservation('my'), field=rcObservedField('dealt');
 const hits=rcHitOutcomes(a,d,m,field,new Map());
 requireCheck(hits.length && hits.every(h=>h.hits===2 && h.item==='' && h.preBerryHp===145-(h.damage-h.lastDamage)), 'first berry timing lost during second hit');
 const sample=hits[0];revCalcState.observedTheirPct=String(Math.floor(sample.preBerryHp*100/calcMaxHp(d)));
 const paths=rcExchangePaths(a,d,m,null,'my-first',new Map());
 requireCheck(paths.some(p=>p.opp.item==='' && rcHp(p.opp)===sample.hp),'forecast HP did not include berry and remaining hit');
`);
console.log(passed+' exchange checks passed');
