// Tests pour le middleware CORS — on couvre les cas désactivé, origine autorisée,
// origine non autorisée, et les requêtes preflight OPTIONS. L'objectif est de
// s'assurer que les headers Access-Control sont bien posés quand il le faut,
// et que les requêtes cross-origin non autorisées reçoivent bien un 403.

import { describe, it, expect, vi } from 'vitest';
import { createCorsMiddleware } from '../middleware/cors.ts';
import type { Context } from '../types.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';

function makeCtx(overrides: Partial<{
  method: string;
  origin: string | undefined;
}>): Context {
  const headers: Record<string, string> = {};
  if (overrides.origin) headers['origin'] = overrides.origin;

  const req = {
    method: overrides.method ?? 'GET',
    headers,
    url: '/',
  } as unknown as IncomingMessage;

  const setHeader = vi.fn();
  const writeHead = vi.fn();
  const end = vi.fn();

  const res = { setHeader, writeHead, end, statusCode: 200 } as unknown as ServerResponse;

  return {
    request: req,
    response: res,
    params: {},
    query: new URLSearchParams(),
    body: undefined,
    user: undefined,
    route: undefined,
    ip: '127.0.0.1',
  };
}

// ─── createCorsMiddleware ────────────────────────────────────────────────────

describe('createCorsMiddleware', () => {
  const origins = ['https://example.com', 'https://app.example.com'];

  // CORS désactivé — le middleware ne fait rien, next() est appelé directement
  it('passes through when disabled', async () => {
    const mw = createCorsMiddleware(origins, false);
    const ctx = makeCtx({});
    const next = vi.fn().mockResolvedValue(undefined);
    await mw(ctx, next);
    expect(next).toHaveBeenCalled();
  });

  // Origine dans la whitelist — next() passe et le header ACAO est posé avec la bonne valeur
  it('calls next for allowed origin', async () => {
    const mw = createCorsMiddleware(origins, true);
    const ctx = makeCtx({ origin: 'https://example.com' });
    const next = vi.fn().mockResolvedValue(undefined);
    await mw(ctx, next);
    expect(next).toHaveBeenCalled();
    expect((ctx.response.setHeader as ReturnType<typeof vi.fn>).mock.calls).toContainEqual(
      ['Access-Control-Allow-Origin', 'https://example.com'],
    );
  });

  // Origine inconnue — next() ne doit pas être appelé et on retourne un 403
  it('blocks request from disallowed origin', async () => {
    const mw = createCorsMiddleware(origins, true);
    const ctx = makeCtx({ origin: 'https://evil.com' });
    const next = vi.fn().mockResolvedValue(undefined);
    await mw(ctx, next);
    expect(next).not.toHaveBeenCalled();
    expect((ctx.response.writeHead as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toBe(403);
  });

  // Preflight OPTIONS depuis une origine autorisée — 204 sans appel à next()
  it('handles preflight with allowed origin — 204', async () => {
    const mw = createCorsMiddleware(origins, true);
    const ctx = makeCtx({ method: 'OPTIONS', origin: 'https://example.com' });
    const next = vi.fn().mockResolvedValue(undefined);
    await mw(ctx, next);
    expect(next).not.toHaveBeenCalled();
    expect((ctx.response.writeHead as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toBe(204);
  });

  // Preflight OPTIONS depuis une origine non autorisée — doit aussi retourner un 403
  it('handles preflight with disallowed origin — 403', async () => {
    const mw = createCorsMiddleware(origins, true);
    const ctx = makeCtx({ method: 'OPTIONS', origin: 'https://evil.com' });
    const next = vi.fn().mockResolvedValue(undefined);
    await mw(ctx, next);
    expect((ctx.response.writeHead as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toBe(403);
  });

  // Pas d'en-tête origin du tout (requête same-origin ou serveur à serveur) — on laisse passer
  it('calls next when no origin header', async () => {
    const mw = createCorsMiddleware(origins, true);
    const ctx = makeCtx({});
    const next = vi.fn().mockResolvedValue(undefined);
    await mw(ctx, next);
    expect(next).toHaveBeenCalled();
  });
});
