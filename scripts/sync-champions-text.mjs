// Fetch one game revision and the official M-D list before replacing the offline snapshot.
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repository = 'projectpokemon/champout';
export const regulationItemsUrl = 'https://web-view.app.pokemonchampions.jp/battle/pages/events/rs179440087330payxlf/en/item.html';
const output = fileURLToPath(new URL('../data/ko/champions.json', import.meta.url));
const sources = {
  species: ['monsname_syn', 'MONSNAME'],
  forms: ['zkn_form_syn', 'ZKN_FORM'],
  moves: ['wazaname', 'WAZANAME'],
  moveDescriptions: ['wazainfo_syn', 'WAZAINFO_SYN'],
  abilities: ['tokusei', 'TOKUSEI'],
  abilityDescriptions: ['tokuseiinfo_syn', 'TOKUSEIINFO_SYN'],
  items: ['itemname', 'ITEMNAME'],
  itemDescriptions: ['iteminfo_syn', 'ITEMINFO_SYN'],
};

const regulationPokemonUrl = new URL('pokemon.html', regulationItemsUrl).href;

export function readOfficialPokemon(html) {
  const json = /const pokemons\s*=\s*(\[.*?\]);/s.exec(html)?.[1];
  if (!json) throw new Error('Missing official M-D roster');
  const ids = JSON.parse(json).map(([key]) => {
    if (!/^\d+-\d+$/.test(key)) throw new Error('Invalid official form key ' + key);
    return key.split('-').map(Number).join('_');
  });
  if (!ids.includes('658_1') || !ids.includes('978_2') || new Set(ids).size !== ids.length) throw new Error('Invalid M-D roster');
  return ids;
}

export function readOfficialItems(html) {
  const ids = [...html.matchAll(/<p>・([^<]+)<\/p>/g)].map(([, name]) =>
    name.replace(/&amp;/g, '&').toLowerCase().replace(/[^a-z0-9]/g, ''));
  if (!ids.includes('heatranite') || !ids.includes('tatsugirinite') || ids.includes('') || new Set(ids).size !== ids.length) {
    throw new Error('Invalid official M-D item list');
  }
  return ids.sort();
}

export function readGameLabels(source, prefix) {
  if (source.languageCode !== 70 || !Array.isArray(source.mSDataSet)) throw new Error('Missing Korean table ' + prefix);
  const labels = {};
  const keyPattern = new RegExp('^' + prefix + '_(\\d+(?:_\\d+)*)$');
  for (const { LabelName, OriginalText } of source.mSDataSet) {
    const match = keyPattern.exec(LabelName);
    if (!match || !OriginalText?.trim()) continue;
    const id = match[1].split('_').map(Number).join('_');
    if (Object.hasOwn(labels, id)) throw new Error('Duplicate game label ' + LabelName);
    labels[id] = OriginalText.replace(/\s+/g, ' ').trim();
  }
  if (!Object.keys(labels).length) throw new Error('Empty Korean table ' + prefix);
  return labels;
}

export async function syncChampionsText({ commit, destination = output, fetchImpl = fetch } = {}) {
  async function get(url) {
    const headers = url.startsWith('https://api.github.com/') && process.env.GITHUB_TOKEN
      ? { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN } : {};
    const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error(url + ' returned ' + response.status);
    return response;
  }
  commit ??= (await (await get('https://api.github.com/repos/' + repository + '/commits/main')).json()).sha;
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('Invalid champout commit');
  const [officialItems, officialPokemon, ...tables] = await Promise.all([
    get(regulationItemsUrl).then(response => response.text()).then(readOfficialItems),
    get(regulationPokemonUrl).then(response => response.text()).then(readOfficialPokemon),
    ...Object.values(sources).map(async ([file, prefix]) => {
      const url = 'https://raw.githubusercontent.com/' + repository + '/' + commit + '/rom-txt/kor/' + file + '.json';
      return readGameLabels(await (await get(url)).json(), prefix);
    }),
  ]);
  const snapshot = { repository, commit, regulation: 'M-D', regulationItemsUrl, regulationPokemonUrl, officialItems, officialPokemon };
  Object.keys(sources).forEach((key, index) => { snapshot[key] = tables[index]; });
  const temp = destination + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temp, JSON.stringify(snapshot, null, 2) + '\n', { flag: 'wx' });
    await fs.rename(temp, destination);
  } finally {
    await fs.rm(temp, { force: true });
  }
  console.log('Champions Korean text ' + commit + ' · ' + officialPokemon.length + ' M-D roster entries · ' + officialItems.length + ' held items');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await syncChampionsText({ commit: process.argv.find(v => v.startsWith('--commit='))?.slice(9) });
}
