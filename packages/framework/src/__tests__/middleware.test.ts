/**
 * Tests unitaires des middlewares HTTP du framework.
 *
 * On teste chaque middleware en isolation avec un faux contexte (makeCtx),
 * sans démarrer de vrai serveur. L'objectif est de vérifier la logique
 * interne : est-ce que le logging logge bien, est-ce que le rate-limiter
 * bloque au bon moment, et est-ce que la compression choisit le bon
 * algorithme selon l'Accept-Encoding du client.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createLoggingMiddleware } from '../middleware/logging.ts';
import { createCompressionMiddleware } from '../middleware/compression.ts';
import { createRateLimitMiddleware } from '../middleware/rate-limit.ts';
import type { Context } from '../types.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';

function makeCtx(overrides: {
  method?: string;
  url?: string;
  acceptEncoding?: string;
  statusCode?: number;
} = {}): Context & { chunks: Buffer[]; headers: Record<string, string> } {
  const reqHeaders: Record<string, string> = {};
  if (overrides.acceptEncoding) reqHeaders['accept-encoding'] = overrides.acceptEncoding;

  const req = {
    method: overrides.method ?? 'GET',
    url: overrides.url ?? '/test',
    headers: reqHeaders,
  } as unknown as IncomingMessage;

  const responseHeaders: Record<string, string> = {};
  const chunks: Buffer[] = [];
  let endChunk: Buffer | undefined;

  const res = {
    statusCode: overrides.statusCode ?? 200,
    setHeader: vi.fn((k: string, v: string) => { responseHeaders[k] = v; }),
    removeHeader: vi.fn(),
    getHeader: vi.fn((k: string) => responseHeaders[k]),
    writeHead: vi.fn(),
    write: vi.fn((chunk: unknown) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      return true;
    }),
    end: vi.fn((chunk?: unknown) => {
      if (chunk !== undefined && chunk !== null && chunk !== '') {
        endChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      }
      return res;
    }),
  } as unknown as ServerResponse;

  return Object.assign(
    {
      request: req,
      response: res,
      params: {},
      query: new URLSearchParams(),
      body: undefined,
      user: undefined,
      route: { name: 'test.route', version: 'v1' },
      ip: '127.0.0.1',
    },
    { chunks, headers: responseHeaders },
  );
}

// ── Logging middleware ──────────────────────────────────────────────────────

describe('createLoggingMiddleware', () => {
  // Cas nominal : on vérifie que le middleware appelle next() et logue les infos de base (méthode, url, nom de route)
  it('logs request info after next()', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const mw = createLoggingMiddleware();
    const ctx = makeCtx({ method: 'GET', url: '/test' });
    const next = vi.fn().mockResolvedValue(undefined);

    await mw(ctx, next);

    expect(next).toHaveBeenCalled();
    expect(spy).toHaveBeenCalledOnce();
    const log = spy.mock.calls[0]?.[0] as string;
    expect(log).toContain('GET');
    expect(log).toContain('/test');
    expect(log).toContain('test.route');

    spy.mockRestore();
  });

  // Edge case : si method, url et route sont undefined (par ex. requête mal formée), le middleware ne doit pas planter
  it('uses default method and url when undefined', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const mw = createLoggingMiddleware();
    const ctx = makeCtx();
    (ctx.request as unknown as Record<string, unknown>).method = undefined;
    (ctx.request as unknown as Record<string, unknown>).url = undefined;
    ctx.route = undefined;
    const next = vi.fn().mockResolvedValue(undefined);

    await mw(ctx, next);

    const log = spy.mock.calls[0]?.[0] as string;
    expect(log).toContain('GET');
    expect(log).toContain('/');
    expect(log).toContain('route=-');
    spy.mockRestore();
  });
});

// ── Rate-limit middleware ───────────────────────────────────────────────────

describe('createRateLimitMiddleware', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  // Tant qu'on est sous le seuil, next() doit être appelé normalement
  it('calls next when under limit', async () => {
    const mw = createRateLimitMiddleware(10, 60000);
    const ctx = makeCtx();
    const next = vi.fn().mockResolvedValue(undefined);
    await mw(ctx, next);
    expect(next).toHaveBeenCalled();
  });

  // Dès qu'on dépasse le quota (max=1), la deuxième requête doit recevoir un 429
  it('returns 429 when limit exceeded', async () => {
    const mw = createRateLimitMiddleware(1, 60000);
    const ctx1 = makeCtx();
    const ctx2 = makeCtx();
    const next = vi.fn().mockResolvedValue(undefined);

    await mw(ctx1, next);
    await mw(ctx2, next);

    expect((ctx2.response.writeHead as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toBe(429);
    expect(next).toHaveBeenCalledOnce();
  });

  // En plus du 429, on doit avoir un header Retry-After pour que le client sache quand réessayer
  it('sets Retry-After header on 429', async () => {
    const mw = createRateLimitMiddleware(1, 60000);
    const ctx1 = makeCtx();
    const ctx2 = makeCtx();
    const next = vi.fn().mockResolvedValue(undefined);

    await mw(ctx1, next);
    await mw(ctx2, next);

    expect((ctx2.response.setHeader as ReturnType<typeof vi.fn>).mock.calls).toContainEqual(
      expect.arrayContaining(['Retry-After']),
    );
  });
});

// ── Compression middleware ──────────────────────────────────────────────────

describe('createCompressionMiddleware', () => {
  // Peu importe l'encodage demandé, on doit toujours poser Vary: Accept-Encoding pour les caches intermédiaires
  it('sets Vary: Accept-Encoding', async () => {
    const mw = createCompressionMiddleware();
    const ctx = makeCtx({ acceptEncoding: 'gzip' });
    const next = vi.fn().mockResolvedValue(undefined);

    await mw(ctx, next);

    expect((ctx.response.setHeader as ReturnType<typeof vi.fn>).mock.calls).toContainEqual(
      ['Vary', 'Accept-Encoding'],
    );
  });

  // Si le client n'envoie pas Accept-Encoding, le middleware ne doit pas planter et doit quand même appeler next()
  it('calls next even without Accept-Encoding', async () => {
    const mw = createCompressionMiddleware();
    const ctx = makeCtx();
    const next = vi.fn().mockResolvedValue(undefined);

    await mw(ctx, next);

    expect(next).toHaveBeenCalled();
  });

  // Un corps de moins de 1 Ko ne vaut pas le coût de la compression — on vérifie qu'on ne pose pas Content-Encoding
  it('does not compress small bodies (< 1 KB)', async () => {
    const mw = createCompressionMiddleware();
    const ctx = makeCtx({ acceptEncoding: 'gzip' });
    const next = vi.fn().mockResolvedValue(undefined);

    await mw(ctx, next);

    // Simulate kernel calling end() with a small body (interception is set up AFTER next)
    const interceptedEnd = ctx.response.end as unknown as (c: string) => void;
    interceptedEnd('small body');

    // For small body, should not set Content-Encoding
    const setCalls = (ctx.response.setHeader as ReturnType<typeof vi.fn>).mock.calls;
    const contentEncoding = setCalls.find((pair: unknown[]) => pair[0] === 'Content-Encoding');
    expect(contentEncoding).toBeUndefined();
  });

  // Un corps de 2 Ko avec gzip demandé doit être compressé et Content-Encoding: gzip posé
  it('compresses large body with gzip', async () => {
    const mw = createCompressionMiddleware();
    const ctx = makeCtx({ acceptEncoding: 'gzip' });
    const largeBody = 'x'.repeat(2048);
    const next = vi.fn().mockResolvedValue(undefined);

    // Middleware sets up the interception AFTER next() returns
    await mw(ctx, next);

    // Simulate kernel calling res.end() after middleware chain
    const interceptedEnd = ctx.response.end as unknown as (c: string) => void;
    interceptedEnd(largeBody);

    await new Promise((r) => setTimeout(r, 100));

    const setCalls = (ctx.response.setHeader as ReturnType<typeof vi.fn>).mock.calls;
    const encoding = setCalls.find((pair: unknown[]) => pair[0] === 'Content-Encoding');
    expect(encoding).toBeTruthy();
    expect(encoding?.[1]).toBe('gzip');
  });

  // Quand le client accepte à la fois br et gzip, on doit préférer br (meilleur ratio)
  it('prefers br over gzip', async () => {
    const mw = createCompressionMiddleware();
    const ctx = makeCtx({ acceptEncoding: 'br, gzip' });
    const largeBody = 'x'.repeat(2048);
    const next = vi.fn().mockResolvedValue(undefined);

    await mw(ctx, next);
    const interceptedEnd = ctx.response.end as unknown as (c: string) => void;
    interceptedEnd(largeBody);
    await new Promise((r) => setTimeout(r, 100));

    const setCalls = (ctx.response.setHeader as ReturnType<typeof vi.fn>).mock.calls;
    const encoding = setCalls.find((pair: unknown[]) => pair[0] === 'Content-Encoding');
    expect(encoding?.[1]).toBe('br');
  });

  // Si le kernel utilise write() pour streamer le corps puis end(), les deux morceaux doivent être compressés ensemble
  it('buffers write() calls and compresses on end()', async () => {
    const mw = createCompressionMiddleware();
    const ctx = makeCtx({ acceptEncoding: 'deflate' });
    const largeBody = 'x'.repeat(2048);
    const next = vi.fn().mockResolvedValue(undefined);

    await mw(ctx, next);
    // Simulate kernel writing via write() then end()
    const interceptedWrite = ctx.response.write as unknown as (c: string) => void;
    const interceptedEnd = ctx.response.end as unknown as (c: string) => void;
    interceptedWrite(largeBody.slice(0, 1024));
    interceptedEnd(largeBody.slice(1024));
    await new Promise((r) => setTimeout(r, 100));

    const setCalls = (ctx.response.setHeader as ReturnType<typeof vi.fn>).mock.calls;
    const encoding = setCalls.find((pair: unknown[]) => pair[0] === 'Content-Encoding');
    expect(encoding?.[1]).toBe('deflate');
  });
});
