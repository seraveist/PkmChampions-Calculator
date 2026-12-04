import { MoveById, toId } from './01-core.js';

function pokemonLearnsMove(pokemon, id) {
  return !!pokemon && !!MoveById[id] && !!pokemon.ls?.includes(id);
}

function pokemonHasAbility(pokemon, id) {
  return !!pokemon && Object.values(pokemon.ab || {}).some(name => toId(name) === id);
}

export { pokemonLearnsMove, pokemonHasAbility };
