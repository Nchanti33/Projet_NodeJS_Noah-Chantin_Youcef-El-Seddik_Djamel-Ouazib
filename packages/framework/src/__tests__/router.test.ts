// Tests de l'API publique du router (createRouter).
// On vérifie que les routes se déclarent correctement, que les groupes et les versions
// préfixent bien les chemins, que les middlewares (globaux, de groupe, par route) sont
// bien propagés dans les entrées du registre, et que le système de nommage/génération
// d'URL fonctionne. Le registre est vidé avant chaque test pour repartir d'un état propre.

import { describe, it, expect, beforeEach } from 'vitest';
import { createRouter, useGlobal, clearGlobalMiddlewares, setDefaultVersion } from '../router/index.ts';
import { clearRegistry, matchRoute } from '../router/registry.ts';
import type { Middleware } from '../types.ts';

const noopController = async () => ({ status: 200 as const });

beforeEach(() => {
  clearRegistry();
  clearGlobalMiddlewares();
});

// ─── createRouter — déclaration et correspondance des routes ───

describe('createRouter', () => {
  // Cas le plus simple : une route GET statique doit être trouvable immédiatement
  it('registers a simple GET route', () => {
    const r = createRouter();
    r.get('/health', noopController);
    expect(matchRoute('GET', '/health').kind).toBe('match');
  });

  // group() avec un prefix doit préfixer toutes les routes déclarées à l'intérieur
  it('registers routes with prefix via group', () => {
    const r = createRouter();
    r.group({ prefix: '/api' }, (g) => {
      g.get('/users', noopController);
    });
    expect(matchRoute('GET', '/api/users').kind).toBe('match');
  });

  // version() doit injecter le segment de version dans le chemin (/v1/users)
  it('registers versioned routes', () => {
    const r = createRouter();
    r.version('v1', (v) => {
      v.get('/users', noopController);
    });
    expect(matchRoute('GET', '/v1/users').kind).toBe('match');
  });

  // Les middlewares déclarés sur un groupe doivent se retrouver sur chaque route du groupe
  it('applies group middlewares', () => {
    const mw: Middleware = async (_ctx, next) => next();
    const r = createRouter();
    r.group({ prefix: '/admin', middlewares: [mw] }, (g) => {
      g.get('/dashboard', noopController);
    });
    const result = matchRoute('GET', '/admin/dashboard');
    expect(result.kind).toBe('match');
    if (result.kind === 'match') {
      expect(result.entry.middlewares).toContain(mw);
    }
  });

  // useGlobal enregistre un middleware qui doit apparaître en tête de liste sur toutes les routes
  it('includes global middlewares in entries', () => {
    const globalMw: Middleware = async (_ctx, next) => next();
    useGlobal(globalMw);
    const r = createRouter();
    r.get('/test', noopController);
    const result = matchRoute('GET', '/test');
    expect(result.kind).toBe('match');
    if (result.kind === 'match') {
      expect(result.entry.middlewares[0]).toBe(globalMw);
    }
  });

  // name() sur une route + url() doit générer le chemin en remplaçant les params
  it('names routes', () => {
    const r = createRouter();
    r.get('/users/{id}', noopController).name('users.get');
    expect(r.url('users.get', { id: '42' })).toBe('/users/42');
  });

  // Les noms sont concaténés version + groupe + nom local — on vérifie que url() gère bien ça
  it('names routes with version prefix', () => {
    const r = createRouter();
    r.version('v1', (v) => {
      v.group({ name: 'auth' }, (g) => {
        g.post('/login', noopController).name('login');
      });
    });
    expect(r.url('v1.authlogin', { })).toBe('/v1/login');
  });

  // setDefaultVersion préfixe automatiquement toutes les nouvelles routes sans version explicite
  it('uses default version', () => {
    setDefaultVersion('v2');
    const r = createRouter();
    r.get('/test', noopController);
    expect(matchRoute('GET', '/v2/test').kind).toBe('match');
    setDefaultVersion('');
  });

  // Un middleware passé directement à r.get() doit être inclus dans l'entrée de la route
  it('handles extra middlewares on individual routes', () => {
    const routeMw: Middleware = async (_ctx, next) => next();
    const r = createRouter();
    r.get('/protected', noopController, routeMw);
    const result = matchRoute('GET', '/protected');
    expect(result.kind).toBe('match');
    if (result.kind === 'match') {
      expect(result.entry.middlewares).toContain(routeMw);
    }
  });
});
