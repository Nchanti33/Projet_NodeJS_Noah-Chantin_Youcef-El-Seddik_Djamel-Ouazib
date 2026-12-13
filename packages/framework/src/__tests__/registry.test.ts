// Tests du registre de routes — le cœur de la résolution des chemins.
// On vérifie ici que addRoute/matchRoute gèrent correctement les cas normaux
// (route trouvée, params extraits), les cas limites (méthode incorrecte, route inexistante,
// priorité statique vs dynamique, plusieurs méthodes sur le même chemin) et le système
// de nommage des routes. Chaque test repart d'un registre vide.

import { describe, it, expect, beforeEach } from 'vitest';
import { addRoute, clearRegistry, matchRoute, registerName, buildCompiledPattern } from '../router/registry.ts';

function makeEntry(method: string, path: string) {
  return {
    method,
    pattern: buildCompiledPattern(path),
    controller: async () => ({ status: 200 as const }),
    middlewares: [],
    name: '',
    version: '',
  };
}

beforeEach(() => {
  clearRegistry();
});

// ─── Résolution des routes (matchRoute) ───

describe('matchRoute', () => {
  // Registre vide → toute URL doit retourner not-found, pas planter
  it('returns not-found when no routes registered', () => {
    expect(matchRoute('GET', '/anything').kind).toBe('not-found');
  });

  // Après addRoute, la même combinaison méthode + chemin doit matcher
  it('matches a registered route', () => {
    addRoute(makeEntry('GET', '/health'));
    const result = matchRoute('GET', '/health');
    expect(result.kind).toBe('match');
  });

  // Les segments dynamiques {id} doivent être extraits dans result.params
  it('extracts params', () => {
    addRoute(makeEntry('GET', '/users/{id}'));
    const result = matchRoute('GET', '/users/42');
    expect(result.kind).toBe('match');
    if (result.kind === 'match') {
      expect(result.params).toEqual({ id: '42' });
    }
  });

  // Si le chemin existe mais pas avec cette méthode, on retourne method-not-allowed
  // avec la liste des méthodes autorisées — important pour les réponses 405
  it('returns method-not-allowed when path matches but method does not', () => {
    addRoute(makeEntry('POST', '/users'));
    const result = matchRoute('GET', '/users');
    expect(result.kind).toBe('method-not-allowed');
    if (result.kind === 'method-not-allowed') {
      expect(result.allow).toContain('POST');
    }
  });

  // Une route statique (/users/profile) doit avoir la priorité sur une dynamique (/users/{id})
  // même si la dynamique a été ajoutée en premier
  it('static routes beat dynamic routes', () => {
    const dynamic = makeEntry('GET', '/users/{id}');
    const staticEntry = makeEntry('GET', '/users/profile');
    addRoute(dynamic);
    addRoute(staticEntry);

    const result = matchRoute('GET', '/users/profile');
    expect(result.kind).toBe('match');
    if (result.kind === 'match') {
      expect(result.params).toEqual({});
    }
  });

  // Le même chemin peut avoir GET et POST enregistrés — les deux doivent matcher,
  // et une méthode tierce doit retourner method-not-allowed avec les deux dans allow[]
  it('allows multiple methods on same path', () => {
    addRoute(makeEntry('GET', '/items'));
    addRoute(makeEntry('POST', '/items'));
    expect(matchRoute('GET', '/items').kind).toBe('match');
    expect(matchRoute('POST', '/items').kind).toBe('match');
    const r = matchRoute('DELETE', '/items');
    expect(r.kind).toBe('method-not-allowed');
    if (r.kind === 'method-not-allowed') {
      expect(r.allow).toContain('GET');
      expect(r.allow).toContain('POST');
    }
  });
});

// ─── Nommage des routes (registerName) ───

describe('registerName', () => {
  // registerName doit assigner le nom à l'entrée et le rendre retrouvable
  it('registers a named route', () => {
    const entry = makeEntry('GET', '/users/{id}');
    addRoute(entry);
    registerName('users.get', entry);
    expect(entry.name).toBe('users.get');
  });

  // Deux routes ne peuvent pas partager le même nom — ça doit lever une erreur
  it('throws on duplicate name', () => {
    const entry1 = makeEntry('GET', '/a');
    const entry2 = makeEntry('GET', '/b');
    addRoute(entry1);
    addRoute(entry2);
    registerName('route', entry1);
    expect(() => registerName('route', entry2)).toThrow();
  });
});
