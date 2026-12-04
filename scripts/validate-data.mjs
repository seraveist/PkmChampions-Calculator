import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTsModule, applyModOverrides } from './ts-loader.mjs';
import { rosterAbilityIds, championsRoster } from './champions-roster.mjs';
import { gameFormIndex } from './champions-localization.mjs';
import { PS_FILES, PS_REF, PS_REPOSITORY } from './ps-data-source.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DATA = path.join(ROOT, 'data');
const CHAMP = path.join(DATA, 'mods', 'champions');
const HTML_PATH = path.join(ROOT, 'pokemon-champions-calculator-v3.html');
const EXCLUDED_NONSTANDARD = new Set(['CAP', 'Custom', 'Gmax']);
const KINDS = ['pokemon', 'moves', 'abilities', 'items'];

function readJson(fp, fallback = {}) {
  if (!existsSync(fp)) return fallback;
  return JSON.parse(readFileSync(fp, 'utf8'));
}

function readJsonScript(html, id) {
  const re = new RegExp(`<script id="${id}" type="application/json">([\\s\\S]*?)<\\/script>`);
  const match = html.match(re);
  if (!match) throw new Error(`Missing JSON script: ${id}`);
  return JSON.parse(match[1]);
}

function readBase(file, exportName) {
  return loadTsModule(path.join(DATA, file))[exportName] || {};
}

function readChamp(file, exportName) {
  const fp = path.join(CHAMP, file);
  return existsSync(fp) ? loadTsModule(fp)[exportName] || {} : {};
}

function normalizeId(name) {
  return (name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function cleanManual(name) {
  const raw = readJson(path.join(DATA, 'ko', `${name}.manual.json`), {});
  return Object.fromEntries(Object.entries(raw).filter(([key, value]) => (
    !key.startsWith('_') && typeof value === 'string' && value.trim()
  )));
}

function isAvailable(entry) {
  return !['Past', 'Future'].includes(entry?.isNonstandard) && !EXCLUDED_NONSTANDARD.has(entry?.isNonstandard);
}

const html = readFileSync(HTML_PATH, 'utf8');
const finalData = {
  pokemon: readJsonScript(html, 'data-pokemon'),
  moves: readJsonScript(html, 'data-moves'),
  abilities: readJsonScript(html, 'data-abilities'),
  items: readJsonScript(html, 'data-items'),
  natures: readJsonScript(html, 'data-natures'),
  typechart: readJsonScript(html, 'data-typechart'),
  rules: readJsonScript(html, 'data-rules'),
};

const finalSets = Object.fromEntries(KINDS.map(kind => [kind, new Set(finalData[kind].map(entry => entry.id))]));
const byId = Object.fromEntries(KINDS.map(kind => [kind, Object.fromEntries(finalData[kind].map(entry => [entry.id, entry]))]));

const source = {
  pokemon: applyModOverrides(readBase('pokedex.ts', 'Pokedex'), readChamp('pokedex.ts', 'Pokedex')),
  moves: applyModOverrides(readBase('moves.ts', 'Moves'), readChamp('moves.ts', 'Moves')),
  abilities: applyModOverrides(readBase('abilities.ts', 'Abilities'), readChamp('abilities.ts', 'Abilities')),
  items: applyModOverrides(readBase('items.ts', 'Items'), readChamp('items.ts', 'Items')),
};
const roster = championsRoster(source.pokemon, readChamp('formats-data.ts', 'FormatsData'));
const rosterAbilities = rosterAbilityIds(source.pokemon, roster);
const entryEffects = readJson(path.join(DATA, 'overrides', 'entry-effects.json'), { effects: {}, blockers: {} });
const formGroupsRaw = readJson(path.join(DATA, 'overrides', 'form-groups.json'), {});
const formGroups = [];
for (const [mode, groups] of Object.entries(formGroupsRaw || {})) {
  if (mode.startsWith('_') || !groups || typeof groups !== 'object') continue;
  for (const [key, group] of Object.entries(groups)) {
    formGroups.push({
      key: normalizeId(key),
      mode,
      forms: Array.isArray(group?.forms) ? group.forms.map(normalizeId).filter(Boolean) : [],
    });
  }
}

let failed = false;
function fail(message) {
  failed = true;
  console.error(`data invalid: ${message}`);
}

const upstream = readJson(path.join(DATA, 'upstream.json'), null);
if (!upstream) {
  fail('upstream.json is missing');
} else {
  if (upstream.repository !== PS_REPOSITORY) fail(`upstream.repository must be ${PS_REPOSITORY}`);
  if (upstream.ref !== PS_REF) fail(`upstream.ref must be ${PS_REF}`);
  if (!/^[0-9a-f]{40}$/.test(upstream.commit || '')) fail('upstream.commit must be a 40-character Git SHA');
  if (JSON.stringify(upstream.files) !== JSON.stringify(PS_FILES)) {
    fail('upstream.files does not match the sync source manifest');
  }
  const expectedHashKeys = [...PS_FILES].sort();
  const actualHashKeys = Object.keys(upstream.fileHashes || {}).sort();
  if (JSON.stringify(actualHashKeys) !== JSON.stringify(expectedHashKeys)) {
    fail('upstream.fileHashes does not match the sync source manifest');
  }
  for (const relPath of Array.isArray(upstream.files) ? upstream.files : []) {
    const filePath = path.join(ROOT, relPath);
    if (!existsSync(filePath)) {
      fail(`upstream file is missing locally: ${relPath}`);
      continue;
    }
    const expectedHash = upstream.fileHashes?.[relPath] || '';
    if (!/^[0-9a-f]{64}$/.test(expectedHash)) {
      fail(`upstream file hash is invalid: ${relPath}`);
      continue;
    }
    const actualHash = createHash('sha256').update(readFileSync(filePath)).digest('hex');
    if (actualHash !== expectedHash) fail(`upstream file hash mismatch: ${relPath}`);
  }
}

for (const [kind, entries] of Object.entries(finalData)) {
  if (!Array.isArray(entries) && kind !== 'typechart' && kind !== 'rules') fail(`${kind} is not an array`);
  if (Array.isArray(entries) && entries.length === 0) fail(`${kind} is empty`);
}

for (const [id, tier] of roster) {
  if (byId.pokemon[id]?.tier !== tier) fail(`pokemon.${id} is missing or differs from the regular Champions tier ${tier}`);
}
for (const { id } of finalData.pokemon) {
  if (!roster.has(id)) fail(`pokemon.${id} is not in the regular Champions roster`);
}
for (const kind of ['moves', 'abilities', 'items']) {
  for (const [id, entry] of Object.entries(source[kind])) {
    if (!entry?.name) continue;
    const rosterAbility = kind === 'abilities' && entry.isNonstandard === 'Future' && rosterAbilities.has(id);
    if (!isAvailable(entry) && !rosterAbility && finalSets[kind].has(id)) {
      fail(`${kind}.${id} should be filtered out (${entry.isNonstandard})`);
    }
  }
}

const korean = readJson(path.join(DATA, 'ko', 'champions.json'));
if (!/^[a-f0-9]{40}$/.test(korean.commit)) fail('Missing Korean game text revision');
if (JSON.stringify([...finalSets.items].sort()) !== JSON.stringify(korean.officialItems)) fail('Official M-D item list differs');
for (const kind of ['moves','abilities','items']) {
  const manual = cleanManual(kind);
  for (const entry of finalData[kind]) {
    const number = source[kind][entry.id].num;
    const expected = korean[kind][number] || manual[entry.id];
    if (expected && entry.koName !== expected) fail(kind + '.' + entry.id + ' has the wrong Korean name');
  }
}
const officialNumbers = new Set(korean.officialPokemon.map(key => Number(key.split('_')[0])));
const formKeys = new Set();
const learnedMoves = new Set();
for (const p of finalData.pokemon) {
  const base = source.pokemon[normalizeId(p.base || p.name)];
  formKeys.add(p.num + '_' + gameFormIndex(p, base));
  for (const move of p.ls || []) learnedMoves.add(move);
  if (!officialNumbers.has(p.num)) fail('Species outside the M-D roster: ' + p.id);
}
for (const key of korean.officialPokemon) if (!formKeys.has(key)) fail('Missing official M-D form ' + key);
for (const id of learnedMoves) {
  if (!korean.moves[source.moves[id].num]) fail('Missing Korean game move name ' + id);
}
for (const item of finalData.items) {
  if (!korean.itemDescriptions[source.items[item.id].num]) fail('Missing game description for ' + item.id);
  if (item.ms && item.flingBp !== 80) fail('Missing Mega Stone Fling power for ' + item.id);
}
for (const id of rosterAbilities) {
  if (!korean.abilityDescriptions[source.abilities[id].num]) fail('Missing game description for roster ability ' + id);
}
for (const ability of finalData.abilities) {
  if (!!ability.moldBreakerIgnored !== !!source.abilities[ability.id].flags?.breakable) fail('Mold Breaker flag mismatch for ' + ability.id);
}
for (const pokemon of finalData.pokemon) {
  if (!/[가-힣]/.test(pokemon.koName)) fail('Missing Korean name for ' + pokemon.id);
  if (pokemon.displaySpecies && !byId.pokemon[pokemon.displaySpecies]) fail('Missing display species for ' + pokemon.id);
}

const visible = finalData.pokemon.filter(p => !p.displaySpecies);
if (new Set(visible.map(p => p.koName)).size !== visible.length) fail('Ambiguous Korean Pokémon names in pickers');
for (const [alternate, main] of [['polteageistantique','polteageist'], ['sinistchamasterpiece','sinistcha']]) {
  const form = byId.pokemon[alternate], representative = byId.pokemon[main];
  if (form?.displaySpecies !== main || !representative?.aliases?.includes(form.koName)) fail('Missing cosmetic form alias ' + alternate);
}
for (const id of ['meowstic','meowsticf','indeedee','indeedeef','aegislash','aegislashblade','tatsugiridroopy','tatsugiristretchy']) {
  if (!visible.some(p => p.id === id)) fail('Missing distinct battle form ' + id);
}
if (!byId.moves.quickattack.desc.includes('우선도 +1') && !korean.moveDescriptions[source.moves.quickattack.num]) fail('Missing Quick Attack priority');
if (byId.moves.bulletseed.desc !== korean.moveDescriptions[source.moves.bulletseed.num]) fail('Incorrect Bullet Seed description');
if (!['174_0','174_1'].every(key => byId.moves.curse.desc.includes(korean.moveDescriptions[key]))) fail('Incomplete Curse description');

for (const pokemon of finalData.pokemon) {
  if (!Array.isArray(pokemon.ls) || pokemon.ls.length === 0) {
    fail(`pokemon.${pokemon.id} has empty learnset`);
  }
  for (const ability of Object.values(pokemon.ab || {})) {
    const id = normalizeId(ability);
    if (id && !finalSets.abilities.has(id)) fail(`pokemon.${pokemon.id} references missing ability ${id}`);
  }
  if (pokemon.requiredItem) {
    const id = normalizeId(pokemon.requiredItem);
    if (!finalSets.items.has(id)) fail(`pokemon.${pokemon.id} references missing required item ${id}`);
  }
  for (const moveId of pokemon.ls || []) {
    if (!finalSets.moves.has(moveId)) fail(`pokemon.${pokemon.id} learnset references missing move ${moveId}`);
  }
}

const regionalFormTokens = ['alola', 'galar', 'hisui', 'paldea'];
for (const group of formGroups) {
  if (!group.key) fail('form group has empty key');
  if (group.forms.length < 2) fail(`form group ${group.key} must include at least two forms`);
  if (!group.forms.includes(group.key)) fail(`form group ${group.key} must include its base id`);
  const activeForms = group.forms.filter(id => roster.has(id));
  if (activeForms.length < 2 || !activeForms.includes(group.key)) continue;
  for (const formId of activeForms) {
    const sourcePokemon = source.pokemon[formId];
    const builtPokemon = byId.pokemon[formId];
    if (!sourcePokemon) fail(`form group ${group.key} references missing source pokemon ${formId}`);
    if (!finalSets.pokemon.has(formId)) fail(`form group ${group.key} references missing built pokemon ${formId}`);
    if (/mega|primal/.test(formId) || sourcePokemon?.forme?.startsWith('Mega') || sourcePokemon?.forme?.startsWith('Primal')) {
      fail(`form group ${group.key} must not include Mega/Primal form ${formId}`);
    }
    if (regionalFormTokens.some(token => normalizeId(sourcePokemon?.forme).includes(token))) {
      fail(`form group ${group.key} must not include regional form ${formId}`);
    }
    if (builtPokemon) {
      if (builtPokemon.formGroup !== group.key) fail(`pokemon.${formId} has mismatched formGroup`);
      if (!Array.isArray(builtPokemon.formGroupForms) || JSON.stringify(builtPokemon.formGroupForms) !== JSON.stringify(activeForms)) {
        fail(`pokemon.${formId} has incomplete formGroupForms`);
      }
      if (!builtPokemon.bs || !builtPokemon.types?.length || !builtPokemon.ab) {
        fail(`pokemon.${formId} is missing form switch battle data`);
      }
    }
  }
}

for (const move of finalData.moves) {
  const original = source.moves[move.id] || {};
  if ((original.secondary || original.secondaries) && move.sec !== true) {
    fail(`move.${move.id} is missing sec flag`);
  }
  if (original.recoil && !move.recoil) fail(`move.${move.id} is missing recoil data`);
  if (original.target && move.tgt !== original.target) fail(`move.${move.id} has mismatched tgt`);
  if (original.willCrit === true && move.willCrit !== true) {
    fail(`move.${move.id} is missing willCrit flag`);
  }
}

for (const abilityId of Object.keys(entryEffects.effects || {})) {
  if (!finalSets.abilities.has(abilityId)) fail(`entry-effects.${abilityId} references missing ability`);
}
for (const [group, abilityIds] of Object.entries(entryEffects.blockers || {})) {
  if (!Array.isArray(abilityIds)) {
    fail(`entry-effects.blockers.${group} must be an array`);
    continue;
  }
  for (const abilityId of abilityIds) {
    if (!finalSets.abilities.has(abilityId)) fail(`entry-effects.blockers.${group} references missing ability ${abilityId}`);
  }
}
if (Object.keys(entryEffects.effects || {}).length && !finalData.rules.entryEffects) {
  fail('rules.entryEffects is missing from built data');
}

if (!Object.keys(finalData.typechart || {}).length) fail('typechart is empty');
if (!finalData.natures.some(nature => nature.id === 'adamant' && nature.plus === 'atk' && nature.minus === 'spa')) {
  fail('natures data does not include adamant plus/minus');
}

if (failed) process.exit(1);
console.log('data validate ok');
