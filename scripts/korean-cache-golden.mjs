import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { refreshKoreanCache, loadTargetIds } from './fetch-ko.mjs';

const targets = loadTargetIds();
assert(targets.pokemon.includes('palafinhero'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pkm-ko-'));
const revision = 'a'.repeat(40);
const target = { pokemon: ['garchomp','palafinhero'], moves: ['surf'], abilities: ['drizzle'], items: ['leftovers'] };
const csv = {
  'pokemon_species.csv': 'id,identifier\n1,garchomp',
  'pokemon_species_names.csv': 'pokemon_species_id,local_language_id,name\n1,3,한카리아스',
  'pokemon_forms.csv': 'id,identifier\n2,palafin-hero',
  'pokemon_form_names.csv': 'pokemon_form_id,local_language_id,form_name\n2,9,Hero',
  'version_groups.csv': 'id,identifier,order\n1,scarlet-violet,1\n2,legends-z-a,2\n3,mega-dimension,3',
};
for (const [plural, singular, id] of [['moves','move','surf'],['abilities','ability','drizzle'],['items','item','leftovers']]) {
  csv[plural + '.csv'] = 'id,identifier\n1,' + id;
  csv[singular + '_names.csv'] = singular + '_id,local_language_id,name\n1,3,한국어';
  csv[singular + '_flavor_text.csv'] = singular + '_id,language_id,version_group_id,flavor_text\n1,3,1,설명\n1,3,2,다른 작품\n1,3,3,DLC 설명';
}
let fail;
async function fetchImpl(url) {
  assert(url.includes('/' + revision + '/'));
  const key = url.split('/').pop();
  if (key === fail) throw new Error('simulated interruption');
  assert(Object.hasOwn(csv,key), key);
  return { ok:true, text:async () => csv[key] };
}
try {
  fs.writeFileSync(path.join(dir,'pokemon.manual.json'), JSON.stringify({palafinhero:'돌핀맨 (마이티 폼)'}));
  const opts = {directory:dir, commit:revision, targets:target, fetchImpl};
  await refreshKoreanCache(opts);
  const file=path.join(dir,'auto-cache.json'), before=fs.readFileSync(file,'utf8'), snapshot=JSON.parse(before);
  assert.equal(Object.keys(snapshot.categories).length,7);
  assert.equal(snapshot.commit,revision);
  assert.deepEqual(snapshot.missing.pokemon,[]);
  assert.equal(snapshot.categories['desc-items'].leftovers,'설명');
  csv['pokemon_species_names.csv'] += '\n1,3,새이름';
  fail='item_flavor_text.csv';
  await assert.rejects(refreshKoreanCache(opts),/simulated interruption/);
  assert.equal(fs.readFileSync(file,'utf8'),before);
  console.log('[PASS] pinned translation snapshot includes forms, honors manual names and survives interruption');
} finally { fs.rmSync(dir,{recursive:true,force:true}); }

const { syncChampionsText } = await import('./sync-champions-text.mjs');
const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'champions-ko-'));
try {
  const destination = path.join(gameDir, 'game.json');
  const labels = {monsname_syn:'MONSNAME', zkn_form_syn:'ZKN_FORM', wazaname:'WAZANAME', wazainfo_syn:'WAZAINFO_SYN',
    tokusei:'TOKUSEI', tokuseiinfo_syn:'TOKUSEIINFO_SYN', itemname:'ITEMNAME', iteminfo_syn:'ITEMINFO_SYN'};
  let broken = '';
  async function gameFetch(url) {
    const name = url.split('/').pop().replace(/\.json$/, '');
    if (name === broken) return {ok:false, status:503};
    if (name === 'main') return {ok:true, json:async () => ({sha:revision})};
    if (name === 'pokemon.html') return {ok:true, text:async () => 'const pokemons = [["0658-001"],["0978-002"]];'};
    if (name === 'item.html') return {ok:true, text:async () => '<p>・Heatranite</p><p>・Tatsugirinite</p>'};
    assert.ok(url.includes('/' + revision + '/'));
    assert.ok(labels[name]);
    return {ok:true, json:async () => ({languageCode:70, mSDataSet:[{LabelName:labels[name] + '_0001', OriginalText:'  테스트\n원문  '}]})};
  }
  const options = {destination, fetchImpl:gameFetch};
  await syncChampionsText(options);
  const saved = fs.readFileSync(destination, 'utf8');
  const game = JSON.parse(saved);
  assert.equal(game.moveDescriptions['1'], '테스트 원문');
  assert.deepEqual(game.officialPokemon, ['658_1','978_2']);
  assert.equal(game.regulation, 'M-D');
  assert.deepEqual(game.officialItems, ['heatranite','tatsugirinite']);
  for (broken of ['item.html','pokemon.html','wazainfo_syn']) {
    await assert.rejects(syncChampionsText(options), /503/);
    assert.equal(fs.readFileSync(destination,'utf8'), saved);
  }
  console.log('[PASS] Game revision, regulation lists and translations update as one snapshot');
} finally { fs.rmSync(gameDir,{recursive:true,force:true}); }
