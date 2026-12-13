/**
 * Tests d'intégration du kernel HTTP.
 *
 * On vérifie que le kernel démarre, écoute, route correctement les requêtes
 * et renvoie les bons status/corps/headers. On teste aussi la gestion des
 * erreurs (500) pour s'assurer qu'un crash dans un controller est bien
 * transformé en réponse HTTP propre plutôt qu'en crash serveur.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createKernel } from '../kernel/index.ts';
import { createRouter, clearGlobalMiddlewares } from '../router/index.ts';
import { clearRegistry } from '../router/registry.ts';
import type { Config } from '../types.ts';

const BASE_CONFIG: Config = {
  host: '127.0.0.1',
  port: 19876,
  database: 'postgres://localhost/test',
  jwtSecret: 'test-secret-key-that-is-long-enough-32chars',
  jwtExpiresIn: '1h',
  bcryptCost: 4,
  corsEnabled: false,
  corsOrigins: [],
  uploadDir: './uploads',
  uploadMaxSize: 1024 * 1024,
  uploadAllowedTypes: ['image/jpeg'],
  securityHeaders: { 'X-Content-Type-Options': 'nosniff' },
  rateLimit: { max: 100, windowMs: 60000 },
  apiVersion: 'v1',
};

// ─── Intégration kernel — routes de base ───

describe('kernel integration', () => {
  let kernel: ReturnType<typeof createKernel>;

  beforeEach(async () => {
    clearRegistry();
    clearGlobalMiddlewares();

    const router = createRouter();
    router.get('/ping', async () => ({ status: 200, body: { pong: true } }));
    router.post('/echo', async (ctx) => ({ status: 201, body: ctx.body }));
    router.get('/empty', async () => ({ status: 204, format: 'empty' as const }));
    router.get('/text', async () => ({ status: 200, body: 'hello', format: 'text' as const }));
    void router;

    kernel = createKernel({ config: BASE_CONFIG });
    await kernel.start();
  });

  afterEach(async () => {
    await kernel.stop();
  });

  const base = `http://127.0.0.1:${BASE_CONFIG.port}`;

  // Route la plus simple : GET /ping doit répondre 200 avec un JSON { pong: true }
  it('GET /ping responds 200 JSON', async () => {
    const res = await fetch(`${base}/ping`);
    expect(res.status).toBe(200);
    const body = await res.json() as { pong: boolean };
    expect(body.pong).toBe(true);
  });

  // On vérifie que le body JSON envoyé en POST est bien renvoyé tel quel par le controller echo
  it('POST /echo responds 201 with body', async () => {
    const res = await fetch(`${base}/echo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hello: 'world' }),
    });
    expect(res.status).toBe(201);
    const body = await res.json() as { hello: string };
    expect(body.hello).toBe('world');
  });

  // Un 204 ne doit pas avoir de corps — on s'assure que le kernel ne tente pas d'en envoyer un
  it('GET /empty responds 204 with no body', async () => {
    const res = await fetch(`${base}/empty`);
    expect(res.status).toBe(204);
  });

  // Le format 'text' doit forcer le Content-Type à text/plain et renvoyer la chaîne brute
  it('GET /text responds with text/plain', async () => {
    const res = await fetch(`${base}/text`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/plain');
    expect(await res.text()).toBe('hello');
  });

  // Toute route non enregistrée doit retourner 404 avec le code NOT_FOUND
  it('GET unknown path responds 404', async () => {
    const res = await fetch(`${base}/not-found`);
    expect(res.status).toBe(404);
    const body = await res.json() as { code: string };
    expect(body.code).toBe('NOT_FOUND');
  });

  // Si la route existe mais pas pour cette méthode, on attend un 405 avec l'en-tête Allow renseigné
  it('wrong method responds 405 with Allow header', async () => {
    const res = await fetch(`${base}/ping`, { method: 'POST' });
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toContain('GET');
  });

  // Les security headers configurés doivent être présents sur toutes les réponses
  it('applies security headers to responses', async () => {
    const res = await fetch(`${base}/ping`);
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

});

// ─── Gestion des erreurs kernel ───

describe('kernel error handling', () => {
  // Un controller qui lève une exception non gérée doit produire un 500 avec INTERNAL_ERROR (hors prod)
  it('controller error returns 500 in non-prod', async () => {
    clearRegistry();
    clearGlobalMiddlewares();
    const router = createRouter();
    router.get('/boom', async () => { throw new Error('kaboom'); });
    void router;
    const k = createKernel({ config: { ...BASE_CONFIG, port: 19877 } });
    await k.start();
    const res = await fetch('http://127.0.0.1:19877/boom');
    await k.stop();
    expect(res.status).toBe(500);
    const body = await res.json() as { code: string };
    expect(body.code).toBe('INTERNAL_ERROR');
  });
});
