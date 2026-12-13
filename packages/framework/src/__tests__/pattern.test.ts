// Tests du moteur de compilation et de matching des patterns d'URL.
// Ce fichier couvre les trois fonctions publiques de pattern.ts :
//   - compilePattern : transforme une chaîne de chemin en structure de segments
//   - matchPattern   : teste un tableau de segments contre un pattern compilé
//   - generateUrl    : reconstruit une URL à partir d'un pattern et de paramètres
// Les cas particuliers (wildcard, extension, racine, caractères spéciaux) sont tous testés.

import { describe, it, expect } from 'vitest';
import { compilePattern, matchPattern, generateUrl } from '../router/pattern.ts';

// ─── Compilation des patterns ───

describe('compilePattern', () => {
  // Un chemin sans accolades doit produire uniquement des segments de type literal
  // et marquer le pattern comme statique (utile pour la priorité de matching)
  it('compiles literal segments', () => {
    const p = compilePattern('/users/profile');
    expect(p.isStatic).toBe(true);
    expect(p.segments).toEqual([
      { type: 'literal', value: 'users' },
      { type: 'literal', value: 'profile' },
    ]);
  });

  // {id} doit produire un segment param — le pattern n'est plus statique
  it('compiles param segments', () => {
    const p = compilePattern('/users/{id}');
    expect(p.isStatic).toBe(false);
    expect(p.segments).toEqual([
      { type: 'literal', value: 'users' },
      { type: 'param', name: 'id' },
    ]);
  });

  // {name}.json est un cas spécial : le segment capture le nom sans l'extension
  // — utilisé par exemple pour des routes de fichiers comme /files/rapport.json
  it('compiles param-ext segments', () => {
    const p = compilePattern('/files/{name}.json');
    expect(p.isStatic).toBe(false);
    expect(p.segments).toEqual([
      { type: 'literal', value: 'files' },
      { type: 'param-ext', name: 'name', ext: '.json' },
    ]);
  });

  // {path*} est un wildcard qui avale tous les segments restants en un seul paramètre
  it('compiles wildcard segments', () => {
    const p = compilePattern('/static/{path*}');
    expect(p.isStatic).toBe(false);
    expect(p.segments).toEqual([
      { type: 'literal', value: 'static' },
      { type: 'wildcard', name: 'path' },
    ]);
  });

  // La racine "/" ne produit aucun segment et reste statique
  it('handles root path', () => {
    const p = compilePattern('/');
    expect(p.segments).toEqual([]);
    expect(p.isStatic).toBe(true);
  });
});

// ─── Matching des patterns ───

describe('matchPattern', () => {
  // Chemin exact : un seul segment littéral doit matcher et retourner un objet vide (pas de params)
  it('matches exact literal path', () => {
    const p = compilePattern('/health');
    expect(matchPattern(p, ['health'])).toEqual({});
  });

  // Si le segment ne correspond pas, matchPattern doit retourner null, pas un objet vide
  it('returns null on mismatch', () => {
    const p = compilePattern('/users');
    expect(matchPattern(p, ['posts'])).toBeNull();
  });

  // Un seul paramètre dynamique doit être extrait avec son nom
  it('extracts params', () => {
    const p = compilePattern('/users/{id}');
    expect(matchPattern(p, ['users', '42'])).toEqual({ id: '42' });
  });

  // Plusieurs paramètres dans le même chemin doivent tous être extraits correctement
  it('extracts multiple params', () => {
    const p = compilePattern('/users/{userId}/posts/{postId}');
    expect(matchPattern(p, ['users', '1', 'posts', '2'])).toEqual({ userId: '1', postId: '2' });
  });

  // param-ext : "data.json" doit donner { name: 'data' } — l'extension est consommée
  it('matches param-ext', () => {
    const p = compilePattern('/files/{name}.json');
    expect(matchPattern(p, ['files', 'data.json'])).toEqual({ name: 'data' });
  });

  // param-ext avec la mauvaise extension doit retourner null — pas de correspondance partielle
  it('returns null for param-ext with wrong ext', () => {
    const p = compilePattern('/files/{name}.json');
    expect(matchPattern(p, ['files', 'data.xml'])).toBeNull();
  });

  // Le wildcard doit avaler tous les segments restants et les joindre avec "/"
  it('matches wildcard', () => {
    const p = compilePattern('/static/{path*}');
    expect(matchPattern(p, ['static', 'a', 'b', 'c'])).toEqual({ path: 'a/b/c' });
  });

  // Pas assez de segments : le param {id} ne peut pas être rempli → null
  it('returns null when segment count is too few', () => {
    const p = compilePattern('/users/{id}');
    expect(matchPattern(p, ['users'])).toBeNull();
  });

  // Trop de segments pour un pattern non-wildcard → null, on ne tolère pas les segments en trop
  it('returns null when segment count is too many', () => {
    const p = compilePattern('/users/{id}');
    expect(matchPattern(p, ['users', '1', 'extra'])).toBeNull();
  });

  // La racine avec un tableau vide doit matcher et retourner {}
  it('matches root', () => {
    const p = compilePattern('/');
    expect(matchPattern(p, [])).toEqual({});
  });
});

// ─── Génération d'URL ───

describe('generateUrl', () => {
  // Pattern purement statique → l'URL générée doit être identique au pattern d'origine
  it('generates url for literal pattern', () => {
    const p = compilePattern('/health');
    expect(generateUrl(p, {})).toBe('/health');
  });

  // Les params doivent remplacer les segments dynamiques dans l'URL
  it('generates url with param', () => {
    const p = compilePattern('/users/{id}');
    expect(generateUrl(p, { id: '42' })).toBe('/users/42');
  });

  // param-ext : la valeur du param doit être suivie de l'extension dans l'URL finale
  it('generates url with param-ext', () => {
    const p = compilePattern('/files/{name}.json');
    expect(generateUrl(p, { name: 'data' })).toBe('/files/data.json');
  });

  // Un param manquant dans l'objet passé doit lever une erreur — pas de génération silencieuse
  it('throws for missing param', () => {
    const p = compilePattern('/users/{id}');
    expect(() => generateUrl(p, {})).toThrow();
  });

  // Les valeurs avec des espaces ou caractères spéciaux doivent être encodées en URL
  it('encodes special characters in params', () => {
    const p = compilePattern('/users/{name}');
    expect(generateUrl(p, { name: 'john doe' })).toBe('/users/john%20doe');
  });

  // La racine doit générer exactement "/" et rien d'autre
  it('generates url for root path', () => {
    const p = compilePattern('/');
    expect(generateUrl(p, {})).toBe('/');
  });

  // Le wildcard doit être réinjecté tel quel dans l'URL (les slashes sont préservés)
  it('generates wildcard url', () => {
    const p = compilePattern('/static/{path*}');
    expect(generateUrl(p, { path: 'a/b/c' })).toBe('/static/a/b/c');
  });
});
