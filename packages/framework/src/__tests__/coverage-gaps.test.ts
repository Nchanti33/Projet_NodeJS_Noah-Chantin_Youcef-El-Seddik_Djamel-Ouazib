/**
 * Tests de couverture complémentaires.
 *
 * Ce fichier cible les branches et lignes qui ne sont pas atteintes par les
 * fichiers de test principaux. L'idée c'est de pousser la couverture sur les
 * cas limites : paramètres manquants, chemins invalides, comportements de
 * frontière du rate-limiter, double-envoi de réponse, injection SQL, etc.
 * Chaque describe isole un module ou un comportement précis.
 */
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';

// ── Router ──────────────────────────────────────────────────────────────────
import { useGlobal, getGlobalMiddlewares, clearGlobalMiddlewares, setDefaultVersion, createRouter } from '../router/index.ts';
import type { Context } from '../types.ts';
import { clearRegistry, matchRoute } from '../router/registry.ts';

// ─── Gestion des middlewares globaux ───

describe('getGlobalMiddlewares', () => {
  beforeEach(() => { clearRegistry(); clearGlobalMiddlewares(); });
  afterEach(() => { clearGlobalMiddlewares(); });

  // Après useGlobal(), la liste doit contenir exactement le middleware qu'on vient d'enregistrer
  it('returns current global middlewares', () => {
    const mw = async (_ctx: Context, next: () => Promise<void>) => next();
    useGlobal(mw);
    const list = getGlobalMiddlewares();
    expect(list).toHaveLength(1);
    expect(list[0]).toBe(mw);
  });

  // clearGlobalMiddlewares() doit vider la liste complètement, pas juste la raccourcir
  it('returns empty array after clear', () => {
    useGlobal(async (_ctx: Context, next: () => Promise<void>) => next());
    clearGlobalMiddlewares();
    expect(getGlobalMiddlewares()).toHaveLength(0);
  });
});

// ── Router/Pattern: missing params in generateUrl ───────────────────────────
import { compilePattern, generateUrl } from '../router/pattern.ts';

// ─── generateUrl — paramètres manquants ───

describe('generateUrl — missing params', () => {
  // Si on demande à générer une URL pour /files/{name}.json sans fournir `name`, ça doit lever une erreur claire
  it('throws for missing param-ext parameter', () => {
    const p = compilePattern('/files/{name}.json');
    expect(() => generateUrl(p, {})).toThrow(/name/);
  });

  // Même chose pour un wildcard : {path*} sans valeur → erreur
  it('throws for missing wildcard parameter', () => {
    const p = compilePattern('/static/{path*}');
    expect(() => generateUrl(p, {})).toThrow(/path/);
  });
});

// ── Registry: dynamic method-not-allowed ───────────────────────────────────
import { addRoute, buildCompiledPattern } from '../router/registry.ts';

// ─── matchRoute — mauvaise méthode sur route dynamique ───

describe('matchRoute dynamic method-not-allowed', () => {
  beforeEach(() => clearRegistry());

  // Une route dynamique POST /users/{id} doit retourner method-not-allowed quand on la requête en GET
  it('returns method-not-allowed for dynamic route with wrong method', () => {
    addRoute({
      method: 'POST',
      pattern: buildCompiledPattern('/users/{id}'),
      controller: async () => ({ status: 200 as const }),
      middlewares: [],
      name: '',
      version: '',
    });

    const result = matchRoute('GET', '/users/42');
    expect(result.kind).toBe('method-not-allowed');
    if (result.kind === 'method-not-allowed') {
      expect(result.allow).toContain('POST');
    }
  });
});

// ── Security: verifyToken with payload lacking sub ──────────────────────────
import jwt from 'jsonwebtoken';
import { verifyToken } from '../security/index.ts';

const SECRET = 'a-very-long-jwt-secret-key-for-testing-32chars';

// ─── verifyToken — payload invalide ───

describe('verifyToken — edge cases', () => {
  // Un token signé sans le champ `sub` ne doit pas passer la vérification — c'est un payload malformé
  it('throws when payload is missing sub field', () => {
    // Sign a token without the sub field
    const tokenWithoutSub = jwt.sign({ role: 'admin' }, SECRET, { expiresIn: '1h' });
    expect(() => verifyToken(tokenWithoutSub, SECRET)).toThrow('Invalid token payload');
  });
});

// ── Validator: extractField for nested objects/arrays ───────────────────────
import { schema, v } from '../validator/index.ts';

// ─── Validator — structures imbriquées ───

describe('validator — extractField for nested structures', () => {
  // Les clés inconnues dans un objet imbriqué doivent être stripées silencieusement
  it('strips unknown keys in nested objects', () => {
    const s = schema({
      address: v.object({
        street: v.string({ minLen: 1 }),
        city: v.string({ minLen: 1 }),
      }),
    });

    const result = s.validate({
      address: { street: '1 Main St', city: 'Paris', unknown: 'stripped' },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect('unknown' in (result.data.address as Record<string, unknown>)).toBe(false);
      expect((result.data.address as Record<string, unknown>)['street']).toBe('1 Main St');
    }
  });

  // Un tableau de strings simples doit être extrait tel quel
  it('extracts array items', () => {
    const s = schema({ tags: v.array(v.string({ minLen: 1 })) });
    const result = s.validate({ tags: ['a', 'b'] });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.tags).toEqual(['a', 'b']);
    }
  });

  // Un objet imbriqué marqué optional ne doit pas causer d'erreur quand la clé est absente
  it('handles undefined optional nested object', () => {
    const s = schema({
      meta: v.object({ key: v.string({ minLen: 1 }) }, { optional: true }),
    });
    const result = s.validate({});
    expect(result.ok).toBe(true);
  });
});

// ── Rate-limit: sliding window keeps active timestamps ──────────────────────
import { RateLimiter } from '../middleware/rate-limit.ts';

// ─── RateLimiter — fenêtre glissante ───

describe('RateLimiter — partial window expiry', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  // On vérifie que les timestamps expirés sont bien purgés et que les récents permettent encore des requêtes
  it('keeps later timestamp when earlier expires', () => {
    const limiter = new RateLimiter(10, 1000);

    // First request at t=0
    limiter.check('127.0.0.1');

    // Advance 500ms and make second request
    vi.advanceTimersByTime(500);
    limiter.check('127.0.0.1');

    // Advance another 600ms (total 1100ms, first timer fires at 1000ms)
    vi.advanceTimersByTime(600);

    // Now allow another request (the first expired, second is 600ms old)
    const result = limiter.check('127.0.0.1');
    expect(result.allowed).toBe(true);

    limiter.cleanup();
  });
});

// ── Kernel: double-send prevention (Proxy behavior) ────────────────────────
import { createKernel } from '../kernel/index.ts';
import type { Config, Middleware } from '../types.ts';

const KERNEL_CONFIG: Config = {
  host: '127.0.0.1',
  port: 19880,
  database: 'postgres://localhost/test',
  jwtSecret: 'test-secret-key-that-is-long-enough-32chars',
  jwtExpiresIn: '1h',
  bcryptCost: 4,
  corsEnabled: false,
  corsOrigins: [],
  uploadDir: './uploads',
  uploadMaxSize: 1024 * 1024,
  uploadAllowedTypes: ['image/jpeg'],
  securityHeaders: {},
  rateLimit: { max: 100, windowMs: 60000 },
  apiVersion: 'v1',
};

// ─── Kernel — middleware qui court-circuite le controller ───

describe('kernel Proxy double-send prevention', () => {
  let kernel: ReturnType<typeof createKernel>;

  beforeEach(async () => {
    clearRegistry();
    clearGlobalMiddlewares();

    // Middleware that sends the response directly (like CORS 403)
    const earlyResponse: Middleware = async (ctx, _next) => {
      ctx.response.writeHead(401, { 'Content-Type': 'application/json' });
      ctx.response.end(JSON.stringify({ error: 'Unauthorized' }));
      // Does NOT call next — controller should not run
    };

    const router = createRouter();
    router.get('/guarded', async () => ({ status: 200, body: { ok: true } }), earlyResponse);
    void router;

    kernel = createKernel({ config: KERNEL_CONFIG });
    await kernel.start();
  });

  afterEach(async () => { await kernel.stop(); });

  // Quand le middleware envoie la réponse sans appeler next(), c'est son statut (401) qui doit arriver au client
  it('uses middleware response when it sends first', async () => {
    const res = await fetch('http://127.0.0.1:19880/guarded');
    expect(res.status).toBe(401);
  });
});

// ── Kernel: BodyTooLargeError → 413 ────────────────────────────────────────

// ─── Kernel — limite de taille de corps ───

describe('kernel body too large', () => {
  let kernel: ReturnType<typeof createKernel>;

  beforeEach(async () => {
    clearRegistry();
    clearGlobalMiddlewares();
    const router = createRouter();
    router.post('/upload', async () => ({ status: 200, body: { ok: true } }));
    void router;
    kernel = createKernel({ config: { ...KERNEL_CONFIG, port: 19881, uploadMaxSize: 10 } });
    await kernel.start();
  });

  afterEach(async () => { await kernel.stop(); });

  // Avec uploadMaxSize à 10 octets, n'importe quel JSON un peu costaud doit déclencher un 413
  it('returns 413 when body exceeds uploadMaxSize', async () => {
    const res = await fetch('http://127.0.0.1:19881/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: 'this is definitely longer than 10 bytes' }),
    });
    expect(res.status).toBe(413);
    const body = await res.json() as { code: string };
    expect(body.code).toBe('PAYLOAD_TOO_LARGE');
  });
});

// ── Files: handleUpload without x-filename header ───────────────────────────

import { handleUpload } from '../files/index.ts';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { mkdir as mkdirFs, rm } from 'node:fs/promises';

// ─── handleUpload — header x-filename absent ───

describe('handleUpload — x-filename fallback', () => {
  // Si le client ne fournit pas x-filename, le nom par défaut doit être "upload" (sans extension)
  it('uses "upload" as default filename when x-filename is missing', async () => {
    const dir = pathJoin(tmpdir(), `fw-upload-test-${Date.now()}`);
    await mkdirFs(dir, { recursive: true });

    const body = Buffer.alloc(10, 'x');
    const readable = Readable.from([body]);
    const req = Object.assign(readable, {
      headers: { 'content-type': 'image/jpeg' },
    }) as unknown as IncomingMessage;

    const result = await handleUpload(req, {
      uploadDir: dir,
      maxSize: 1024,
      allowedTypes: ['image/jpeg'],
    });

    // originalName defaults to 'upload' (no extension → empty ext)
    expect(result.originalName).toBe('upload');
    expect(result.filename).toMatch(/^[0-9a-f]{32}$/); // no extension

    await rm(dir, { recursive: true, force: true });
  });
});

// ── Pattern: invalid segment names ─────────────────────────────────────────

import { compilePattern as compile } from '../router/pattern.ts';

// ─── compilePattern — patterns invalides ───

describe('compilePattern — invalid patterns', () => {
  // Un wildcard sans nom ({*}) n'est pas valide — le compilateur doit le rejeter explicitement
  it('throws for empty wildcard name', () => {
    expect(() => compile('/static/{*}')).toThrow(/Invalid wildcard/);
  });

  // Un paramètre vide ({}) non plus — on doit avoir un nom
  it('throws for empty param name', () => {
    expect(() => compile('/users/{}')).toThrow(/Empty param name/);
  });
});

// ── Registry: static method-not-allowed returns correct allow list ──────────

import { addRoute as addR, clearRegistry as clearR, matchRoute as matchR, buildCompiledPattern as bcp } from '../router/registry.ts';

// ─── Registry — méthode non autorisée sur route statique ───

describe('registry — static method-not-allowed', () => {
  beforeEach(() => clearR());

  // /health enregistré en GET et POST doit lister les deux dans Allow quand on tente un DELETE
  it('static method-not-allowed includes all registered methods', () => {
    addR({ method: 'GET', pattern: bcp('/health'), controller: async () => ({ status: 200 as const }), middlewares: [], name: '', version: '' });
    addR({ method: 'POST', pattern: bcp('/health'), controller: async () => ({ status: 200 as const }), middlewares: [], name: '', version: '' });
    const result = matchR('DELETE', '/health');
    expect(result.kind).toBe('method-not-allowed');
    if (result.kind === 'method-not-allowed') {
      expect(result.allow).toContain('GET');
      expect(result.allow).toContain('POST');
    }
  });
});

// ── Validator — additional edge cases ──────────────────────────────────────

import { schema as s, v as val } from '../validator/index.ts';

// ─── Validator — cas limites supplémentaires ───

describe('validator — additional edge cases', () => {
  // Une string trop longue doit échouer la validation maxLen
  it('validates string maxLen', () => {
    const sch = s({ name: val.string({ maxLen: 3 }) });
    expect(sch.validate({ name: 'toolong' }).ok).toBe(false);
  });

  // Un int sans contraintes doit accepter 42, mais rejeter un flottant comme 1.5
  it('validates int without min/max', () => {
    const sch = s({ n: val.int() });
    expect(sch.validate({ n: 42 }).ok).toBe(true);
    expect(sch.validate({ n: 1.5 }).ok).toBe(false);
  });

  // Un decimal sans contraintes doit accepter n'importe quel flottant fini
  it('validates decimal without min/max', () => {
    const sch = s({ x: val.decimal() });
    expect(sch.validate({ x: 3.14 }).ok).toBe(true);
  });

  // Un champ boolean ne doit pas accepter la chaîne 'true' — typage strict
  it('validates boolean type', () => {
    const sch = s({ flag: val.boolean() });
    expect(sch.validate({ flag: 'true' }).ok).toBe(false);
  });

  // Un enum optional doit accepter l'absence de valeur, mais rejeter une valeur hors liste
  it('validates enum with optional', () => {
    const sch = s({ role: val.enum(['a', 'b'] as const, { optional: true }) });
    expect(sch.validate({}).ok).toBe(true);
    expect(sch.validate({ role: 'c' }).ok).toBe(false);
  });

  // Un tableau vide doit être valide quand il n'y a pas de contrainte minLen
  it('validates array without min/maxLen', () => {
    const sch = s({ items: val.array(val.string()) });
    expect(sch.validate({ items: [] }).ok).toBe(true);
  });

  // Passer une string là où on attend un objet doit produire une erreur
  it('validates non-object as object field', () => {
    const sch = s({ meta: val.object({ key: val.string() }) });
    expect(sch.validate({ meta: 'not-an-object' }).ok).toBe(false);
  });

  // Un tableau d'ints avec un élément string doit échouer
  it('validates array field with wrong item type', () => {
    const sch = s({ nums: val.array(val.int(), { minLen: 1 }) });
    expect(sch.validate({ nums: ['a'] }).ok).toBe(false);
  });
});

// ── Router: edge cases ──────────────────────────────────────────────────────

import { createRouter as cr, clearGlobalMiddlewares as cgm } from '../router/index.ts';
import { clearRegistry as creg } from '../router/registry.ts';

// ─── Router — cas aux limites ───

describe('router — edge cases', () => {
  beforeEach(() => { creg(); cgm(); });

  // Un chemin vide à l'intérieur d'un group version doit matcher /v1 (racine du groupe)
  it('handles empty path with version', () => {
    const r = cr();
    r.version('v1', (v) => {
      v.get('', async () => ({ status: 200 as const }));
    });
    expect(matchRoute('GET', '/v1').kind).toBe('match');
  });

  // version(undefined, ...) doit utiliser la defaultVersion configurée plutôt que de planter
  it('version() uses defaultVersion when v is undefined', () => {
    setDefaultVersion('v3');
    const r = cr();
    r.version(undefined, (v) => {
      v.get('/ping', async () => ({ status: 200 as const }));
    });
    expect(matchRoute('GET', '/v3/ping').kind).toBe('match');
    setDefaultVersion('');
  });

  // On vérifie que PUT et PATCH sont bien enregistrés (pas seulement GET/POST/DELETE)
  it('registers PUT and PATCH routes', () => {
    const r = cr();
    r.put('/items/{id}', async () => ({ status: 200 as const }));
    r.patch('/items/{id}', async () => ({ status: 200 as const }));
    expect(matchRoute('PUT', '/items/1').kind).toBe('match');
    expect(matchRoute('PATCH', '/items/1').kind).toBe('match');
  });

  // Un chemin vide doit être normalisé en '/' pour que le matching fonctionne
  it('normalises empty path to /', () => {
    const r = cr();
    r.get('', async () => ({ status: 200 as const }));
    expect(matchRoute('GET', '/').kind).toBe('match');
  });
});

// ── Validator — precise branch coverage ────────────────────────────────────

// ─── Validator — couverture des branches int/decimal ───

describe('validator — int/decimal branch coverage', () => {
  // Un int qui dépasse max doit être refusé
  it('int exceeding max returns error', () => {
    const sch = s({ n: val.int({ max: 10 }) });
    expect(sch.validate({ n: 20 }).ok).toBe(false);
  });

  // Infinity et NaN ne sont pas des nombres finis — le validator decimal doit les rejeter
  it('decimal non-finite returns error', () => {
    const sch = s({ x: val.decimal() });
    expect(sch.validate({ x: Infinity }).ok).toBe(false);
    expect(sch.validate({ x: NaN }).ok).toBe(false);
  });

  // Les bornes min et max du decimal doivent être strictes des deux côtés
  it('decimal min/max exceeded', () => {
    const sch = s({ x: val.decimal({ min: 0, max: 1 }) });
    expect(sch.validate({ x: -0.1 }).ok).toBe(false);
    expect(sch.validate({ x: 1.1 }).ok).toBe(false);
  });

  // Un tableau qui dépasse maxLen doit être refusé
  it('array maxLen exceeded returns error', () => {
    const sch = s({ tags: val.array(val.string(), { maxLen: 2 }) });
    expect(sch.validate({ tags: ['a', 'b', 'c'] }).ok).toBe(false);
  });

  // Un enum qui reçoit un nombre au lieu d'une string doit échouer
  it('enum value not in list returns error', () => {
    const sch = s({ role: val.enum(['admin', 'user'] as const) });
    expect(sch.validate({ role: 123 }).ok).toBe(false); // not a string
  });
});

// ── Files — content-type absent ────────────────────────────────────────────

import { handleUpload as hu } from '../files/index.ts';
import { Readable as Read2 } from 'node:stream';
import type { IncomingMessage as IM } from 'node:http';
import { tmpdir as td } from 'node:os';
import { join as pj } from 'node:path';
import { mkdir as mk, rm as rmdir } from 'node:fs/promises';

// ─── handleUpload — content-type manquant ───

describe('handleUpload — absent content-type', () => {
  // Sans content-type dans les headers, on ne peut pas vérifier le type MIME — il faut rejeter avec INVALID_FILE_TYPE
  it('throws INVALID_FILE_TYPE when content-type header is absent', async () => {
    const dir = pj(td(), `fw-ct-test-${Date.now()}`);
    await mk(dir, { recursive: true });

    const readable = Read2.from([Buffer.from('x')]);
    const req = Object.assign(readable, { headers: {} }) as unknown as IM;

    await expect(
      hu(req, { uploadDir: dir, maxSize: 1024, allowedTypes: ['image/jpeg'] }),
    ).rejects.toMatchObject({ code: 'INVALID_FILE_TYPE' });

    await rmdir(dir, { recursive: true, force: true });
  });
});

// ── Registry — urlForName unknown route ─────────────────────────────────────

import { clearRegistry as cr2, addRoute as ar2, buildCompiledPattern as bcp2 } from '../router/registry.ts';

// ─── Registry — résolution de nom de route ───

describe('registry — urlForName', () => {
  beforeEach(() => cr2());

  // r.url() avec un nom inconnu doit lever une erreur explicite plutôt que retourner undefined silencieusement
  it('throws for unknown route name', () => {
    expect(() => matchRoute('GET', '/nothing')).not.toThrow();
    // urlForName throws for unknown name
    const r = createRouter();
    expect(() => r.url('nonexistent')).toThrow(/Unknown route name/);
  });

  // On vérifie aussi le chemin heureux : une route dynamique enregistrée avec son nom doit matcher
  it('provides match on dynamic route same method (verify branch)', () => {
    ar2({
      method: 'GET',
      pattern: bcp2('/posts/{id}'),
      controller: async () => ({ status: 200 as const }),
      middlewares: [],
      name: '',
      version: '',
    });
    const result = matchRoute('GET', '/posts/5');
    expect(result.kind).toBe('match');
  });
});

// ── Registry: static route that does NOT match queried path (line 67 continue) ─

import { addRoute as ar3, clearRegistry as cr3, matchRoute as mr3, buildCompiledPattern as bcp3 } from '../router/registry.ts';

// ─── Registry — routes qui ne correspondent pas au chemin demandé ───

describe('registry — static route non-matching path', () => {
  beforeEach(() => cr3());

  // Une route statique /health ne doit pas matcher /other — on vérifie que le registre continue bien sa boucle
  it('continues past static route when path does not match', () => {
    ar3({ method: 'GET', pattern: bcp3('/health'), controller: async () => ({ status: 200 as const }), middlewares: [], name: '', version: '' });
    // Query a totally different path — static route params will be null, triggering continue
    const result = mr3('GET', '/other');
    expect(result.kind).toBe('not-found');
  });

  // Pareil pour une route dynamique : /users/{id} ne doit pas matcher /other
  it('continues past dynamic route when path does not match (line 67 dynamic loop)', () => {
    ar3({ method: 'GET', pattern: bcp3('/users/{id}'), controller: async () => ({ status: 200 as const }), middlewares: [], name: '', version: '' });
    // Query a path that doesn't match /users/{id} — dynamic params will be null, triggering continue
    const result = mr3('GET', '/other');
    expect(result.kind).toBe('not-found');
  });

  // buildCompiledPattern('') doit se rabattre sur '/' pour éviter un pattern vide mal interprété
  it('buildCompiledPattern with empty string falls back to "/" (line 88)', () => {
    const cp = bcp3('');
    // empty string is falsy → compilePattern uses '/' as fallback
    expect(cp.raw).toBe('/');
    expect(cp.segments).toHaveLength(0);
  });
});

// ── Pattern: matchPattern with empty param-ext value (line 78) ─────────────────

import { compilePattern as cp2, matchPattern } from '../router/pattern.ts';

// ─── matchPattern — valeur param-ext vide ───

describe('matchPattern — empty param-ext value', () => {
  // /.json correspond à la forme du pattern /files/{name}.json mais avec un `name` vide — doit retourner null
  it('returns null when param-ext value is empty (e.g. /.json)', () => {
    const compiled = cp2('/files/{name}.json');
    // Split '/files/.json' → ['files', '.json'], name part would be ''
    const result = matchPattern(compiled, ['files', '.json']);
    expect(result).toBeNull();
  });
});

// ── Router: delete method ───────────────────────────────────────────────────────

import { createRouter as cr4, clearGlobalMiddlewares as cgm4 } from '../router/index.ts';
import { clearRegistry as creg4, matchRoute as mr4 } from '../router/registry.ts';

// ─── Router — méthode DELETE ───

describe('router — delete method', () => {
  beforeEach(() => { creg4(); cgm4(); });

  // On s'assure que r.delete() enregistre bien la route et qu'elle est matchable
  it('registers a DELETE route', () => {
    const r = cr4();
    r.delete('/items/{id}', async () => ({ status: 204 as const }));
    expect(mr4('DELETE', '/items/42').kind).toBe('match');
  });
});

// ── Validator: non-array for array field (line 90) ─────────────────────────────

import { schema as s2, v as v2 } from '../validator/index.ts';

// ─── Validator — valeur non-tableau pour un champ array ───

describe('validator — non-array for array field', () => {
  // Passer une string là où un tableau est attendu doit produire un message d'erreur précis
  it('returns error when non-array value passed for array field', () => {
    const sch = s2({ tags: v2.array(v2.string()) });
    const result = sch.validate({ tags: 'not-an-array' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors[0]?.message).toBe('must be an array');
    }
  });
});

// ── Kernel: non-JSON body (lines 35-36) and custom headers (lines 63-66) ───────

import { createKernel as ck2 } from '../kernel/index.ts';
import { createRouter as cr5, clearGlobalMiddlewares as cgm5 } from '../router/index.ts';
import { clearRegistry as creg5 } from '../router/registry.ts';

const KERNEL_CFG2: Config = {
  host: '127.0.0.1',
  port: 19882,
  database: 'postgres://localhost/test',
  jwtSecret: 'test-secret-key-that-is-long-enough-32chars',
  jwtExpiresIn: '1h',
  bcryptCost: 4,
  corsEnabled: false,
  corsOrigins: [],
  uploadDir: './uploads',
  uploadMaxSize: 1024 * 1024,
  uploadAllowedTypes: ['image/jpeg'],
  securityHeaders: {},
  rateLimit: { max: 100, windowMs: 60000 },
  apiVersion: 'v1',
};

// ─── Kernel — formats de corps et headers personnalisés ───

describe('kernel — non-JSON body and custom response headers', () => {
  let kernel: ReturnType<typeof ck2>;

  beforeAll(async () => {
    creg5();
    cgm5();
    const r = cr5();
    r.post('/echo-raw', async (ctx) => ({ status: 200, body: { received: ctx.body } }));
    r.get('/with-headers', async () => ({
      status: 200,
      headers: { 'X-Custom-Header': 'test-value' },
      body: { ok: true },
    }));
    r.get('/boom', async () => { throw new Error('deliberate failure'); });
    r.get('/boom-string', async () => { throw 'string error'; }); // non-Error throw
    r.get('/html', async () => ({ status: 200, format: 'html' as const, body: '<h1>Hi</h1>' }));
    r.get('/xml', async () => ({ status: 200, format: 'xml' as const, body: '<root/>' }));
    r.get('/null-body', async () => ({ status: 200 })); // JSON response with no body → body ?? null
    void r;
    kernel = ck2({ config: KERNEL_CFG2 });
    await kernel.start();
  });

  afterAll(async () => { await kernel.stop(); });

  // Un corps text/plain doit être lu comme une string brute, pas tenté en JSON
  it('handles non-JSON body as raw string (lines 35-36)', async () => {
    const res = await fetch('http://127.0.0.1:19882/echo-raw', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: 'plain text body',
    });
    expect(res.status).toBe(200);
    const data = await res.json() as { received: string };
    expect(data.received).toBe('plain text body');
  });

  // Les headers renvoyés par le controller dans la réponse doivent bien arriver au client
  it('sends custom response headers from controller (lines 63-66)', async () => {
    const res = await fetch('http://127.0.0.1:19882/with-headers');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-custom-header')).toBe('test-value');
  });

  // En mode production, le message d'erreur doit être générique pour ne pas fuiter d'infos internes
  it('returns production-safe error message in production mode (line 199)', async () => {
    const original = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const res = await fetch('http://127.0.0.1:19882/boom');
      expect(res.status).toBe(500);
      const body = await res.json() as { error: string };
      expect(body.error).toBe('Internal Server Error');
    } finally {
      process.env.NODE_ENV = original;
    }
  });

  // Si on `throw` une string plutôt qu'un Error, le kernel doit quand même produire un 500 lisible
  it('handles non-Error throw in controller (line 199 inner branch)', async () => {
    const res = await fetch('http://127.0.0.1:19882/boom-string');
    expect(res.status).toBe(500);
    const body = await res.json() as { error: string };
    expect(body.error).toContain('string error');
  });

  // Le format 'html' doit produire le Content-Type text/html correspondant
  it('serves HTML format response', async () => {
    const res = await fetch('http://127.0.0.1:19882/html');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
  });

  // Le format 'xml' doit produire application/xml
  it('serves XML format response', async () => {
    const res = await fetch('http://127.0.0.1:19882/xml');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/xml');
  });

  // Un controller qui retourne un objet sans champ `body` doit envoyer null en JSON
  it('JSON response with no body sends null (line 85 fr.body ?? null)', async () => {
    const res = await fetch('http://127.0.0.1:19882/null-body');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toBeNull();
  });
});

// ── Kernel: Proxy double-send (responseSent already true) line 175 ────────────

import { createKernel as ck3 } from '../kernel/index.ts';
import { createRouter as cr6, clearGlobalMiddlewares as cgm6 } from '../router/index.ts';
import { clearRegistry as creg6 } from '../router/registry.ts';

const KERNEL_CFG3: Config = {
  host: '127.0.0.1',
  port: 19883,
  database: 'postgres://localhost/test',
  jwtSecret: 'test-secret-key-that-is-long-enough-32chars',
  jwtExpiresIn: '1h',
  bcryptCost: 4,
  corsEnabled: false,
  corsOrigins: [],
  uploadDir: './uploads',
  uploadMaxSize: 1024 * 1024,
  uploadAllowedTypes: ['image/jpeg'],
  securityHeaders: {},
  rateLimit: { max: 100, windowMs: 60000 },
  apiVersion: 'v1',
};

// ─── Kernel — protection contre le double-envoi de réponse ───

describe('kernel — Proxy double-send prevention (line 175)', () => {
  let kernel: ReturnType<typeof ck3>;

  beforeAll(async () => {
    creg6();
    cgm6();
    const r = cr6();
    const doubleEndMiddleware: Middleware = async (ctx, next) => {
      ctx.response.writeHead(200, { 'Content-Type': 'application/json' });
      ctx.response.end(JSON.stringify({ first: true }));
      ctx.response.end(JSON.stringify({ second: true }));
      await next();
    };
    r.get('/double-end', async () => ({ status: 200, body: { ok: true } }), doubleEndMiddleware);
    void r;
    kernel = ck3({ config: KERNEL_CFG3 });
    await kernel.start();
  });

  afterAll(async () => { await kernel.stop(); });

  // Le deuxième end() doit être silencieusement ignoré — la réponse du premier doit quand même arriver intacte
  it('second end() call is silently ignored when response already sent', async () => {
    const res = await fetch('http://127.0.0.1:19883/double-end');
    // Response still arrives (from first end()), status is whatever writeHead said
    expect(res.status).toBe(200);
  });
});

// ── Kernel: exception capturée après next() par le middleware (onion) ──────────

import { createKernel as ck4 } from '../kernel/index.ts';
import { createRouter as cr7, clearGlobalMiddlewares as cgm7 } from '../router/index.ts';
import { clearRegistry as creg7 } from '../router/registry.ts';

const KERNEL_CFG4: Config = {
  host: '127.0.0.1',
  port: 19884,
  database: 'postgres://localhost/test',
  jwtSecret: 'test-secret-key-that-is-long-enough-32chars',
  jwtExpiresIn: '1h',
  bcryptCost: 4,
  corsEnabled: false,
  corsOrigins: [],
  uploadDir: './uploads',
  uploadMaxSize: 1024 * 1024,
  uploadAllowedTypes: ['image/jpeg'],
  securityHeaders: {},
  rateLimit: { max: 100, windowMs: 60000 },
  apiVersion: 'v1',
};

// ─── Kernel — middleware oignon qui attrape les erreurs du controller ───

describe('kernel — exception capturée après next() par le middleware', () => {
  let kernel: ReturnType<typeof ck4>;

  beforeAll(async () => {
    creg7();
    cgm7();
    const r = cr7();

    // Middleware "oignon" : laisse passer le controller, attrape son exception
    const catchingMiddleware: Middleware = async (ctx, next) => {
      try {
        await next();
      } catch (_err) {
        ctx.response.writeHead(418);
        ctx.response.end('caught');
      }
    };

    // Controller qui lève une exception
    r.get('/throw', async () => { throw new Error('boom'); }, catchingMiddleware);
    void r;

    kernel = ck4({ config: KERNEL_CFG4 });
    await kernel.start();
  });

  afterAll(async () => { await kernel.stop(); });

  // Le middleware oignon doit intercepter l'erreur et envoyer son propre 418 — le kernel ne doit pas doubler avec un 500
  it('retourne 418 quand le middleware attrape l\'exception du controller', async () => {
    const res = await fetch('http://127.0.0.1:19884/throw');
    expect(res.status).toBe(418);
    const text = await res.text();
    expect(text).toBe('caught');
  });
});

// ── QueryBuilder: résistance à l'injection SQL ────────────────────────────────

import { QueryBuilder } from '../query-builder/index.ts';
import type { Pool as PgPool } from 'pg';

// ─── QueryBuilder — injection SQL ───

describe('QueryBuilder — résistance à l\'injection SQL', () => {
  // La valeur malveillante ne doit jamais être interpolée dans le texte SQL — elle doit passer en paramètre lié ($1)
  it('passe les valeurs comme paramètres liés, jamais dans le SQL', async () => {
    const maliciousInput = "'; DROP TABLE users; --";

    let capturedText = '';
    let capturedValues: unknown[] = [];

    const mockPool = {
      query: vi.fn(async (text: string, values: unknown[]) => {
        capturedText = text;
        capturedValues = values;
        return { rows: [] };
      }),
    } as unknown as PgPool;

    await QueryBuilder.from('users')
      .where('email = ?', maliciousInput)
      .useClient(mockPool)
      .fetch();

    // Le SQL ne doit contenir que le placeholder, jamais la valeur brute
    expect(capturedText).toBe('SELECT * FROM users WHERE email = $1');
    expect(capturedValues[0]).toBe(maliciousInput);
    expect(capturedText).not.toContain(maliciousInput);
  });

  // Avec plusieurs where(), les placeholders $1, $2, ... doivent être incrémentés correctement
  it('enchaîne plusieurs where() avec des index $N corrects', async () => {
    let capturedText = '';
    let capturedValues: unknown[] = [];

    const mockPool = {
      query: vi.fn(async (text: string, values: unknown[]) => {
        capturedText = text;
        capturedValues = values;
        return { rows: [] };
      }),
    } as unknown as PgPool;

    await QueryBuilder.from('users')
      .where('a = ?', 'x')
      .where('b = ?', 'y')
      .useClient(mockPool)
      .fetch();

    expect(capturedText).toBe('SELECT * FROM users WHERE a = $1 AND b = $2');
    expect(capturedValues).toEqual(['x', 'y']);
  });
});
