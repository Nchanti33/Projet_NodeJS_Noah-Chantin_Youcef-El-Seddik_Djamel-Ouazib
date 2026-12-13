// ─── Middlewares d'authentification ──────────────────────────────────────────
// Ces deux middlewares se composent : requireAuth vérifie l'identité,
// requireRole vérifie les droits. On les sépare pour pouvoir les combiner
// à la carte selon les routes (ex: requireAuth + requireRole('admin')).

import {
  verifyToken,
  extractBearerToken,
} from '@nodejs-platform/framework';
import type { Middleware, Context } from '@nodejs-platform/framework';

/**
 * Vérifie la présence et la validité du JWT dans l'en-tête Authorization.
 * Si tout est bon, injecte `ctx.user` pour que les controllers en aval
 * puissent accéder à l'identité sans re-décoder le token.
 *
 * On renvoie directement depuis le middleware (sans appeler next) pour
 * court-circuiter la chaîne — le controller ne sera jamais exécuté.
 */
export function requireAuth(jwtSecret: string): Middleware {
  return async (ctx: Context, next) => {
    const token = extractBearerToken(ctx.request.headers['authorization']);

    if (!token) {
      ctx.response.writeHead(401, { 'Content-Type': 'application/json' });
      ctx.response.end(JSON.stringify({ error: 'Authentication required', code: 'UNAUTHORIZED' }));
      return;
    }

    let payload;
    try {
      payload = verifyToken(token, jwtSecret);
    } catch {
      // Token mal formé, expiré ou signé avec un mauvais secret
      ctx.response.writeHead(401, { 'Content-Type': 'application/json' });
      ctx.response.end(JSON.stringify({ error: 'Invalid or expired token', code: 'UNAUTHORIZED' }));
      return;
    }

    // On normalise le role en string — le payload JWT peut contenir des types inattendus
    ctx.user = { id: payload.sub, role: String(payload.role ?? 'user') };
    await next();
  };
}

/**
 * S'assure que l'utilisateur connecté possède bien le rôle attendu.
 * À brancher après `requireAuth` — si ctx.user est absent ici, c'est une
 * erreur de configuration des routes, pas un problème côté client.
 */
export function requireRole(role: string): Middleware {
  return async (ctx: Context, next) => {
    if (!ctx.user || ctx.user.role !== role) {
      ctx.response.writeHead(403, { 'Content-Type': 'application/json' });
      ctx.response.end(JSON.stringify({ error: 'Forbidden', code: 'FORBIDDEN' }));
      return;
    }
    await next();
  };
}
