// ─── Middleware de logging des requêtes HTTP ───────────────────────────────
// On logge après que next() ait été appelé, pas avant — comme ça on a le
// status code et la durée réelle de traitement dans la même ligne.

import type { Middleware } from '../types.ts';

/**
 * Crée un middleware qui affiche une ligne de log pour chaque requête.
 *
 * Le format inclut : timestamp ISO, méthode, URL, status HTTP, durée en ms,
 * IP du client, User-Agent et le nom de la route matchée (si disponible).
 * Utile pour le debug en dev et pour monitorer les accès en prod.
 */
export function createLoggingMiddleware(): Middleware {
  return async (ctx, next) => {
    const start = Date.now();

    // On laisse passer la requête jusqu'au contrôleur avant de loguer
    await next();

    const duration = Date.now() - start;
    const status = ctx.response.statusCode;
    const method = ctx.request.method ?? 'GET';
    const url = ctx.request.url ?? '/';
    // User-Agent peut être absent (ex : clients HTTP minimalistes, bots)
    const ua = ctx.request.headers['user-agent'] ?? '-';
    // Le nom de route est défini par le routeur après matching — pas toujours dispo
    const route = ctx.route?.name ?? '-';

    console.log(
      `[${new Date().toISOString()}] ${method} ${url} ${status} ${duration}ms ip=${ctx.ip} ua="${ua}" route=${route}`,
    );
  };
}
