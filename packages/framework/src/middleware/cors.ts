// ─── Middleware CORS (Cross-Origin Resource Sharing) ──────────────────────
// CORS est un mécanisme de sécurité du navigateur — il bloque les requêtes
// cross-origin sauf si le serveur le permet explicitement via ces headers.
//
// Flux important à comprendre :
//   1. Requête preflight (OPTIONS) → le navigateur vérifie les permissions
//      avant d'envoyer la vraie requête. On répond 204 sans aller dans le contrôleur.
//   2. Requête normale avec Origin connu → on ajoute les headers CORS et on continue.
//   3. Requête avec Origin inconnu → on rejette immédiatement avec 403.
//
// Si enabled = false (config dev simplifiée ou API interne), le middleware
// est transparent et laisse tout passer.

import type { Middleware } from '../types.ts';

/**
 * Crée un middleware CORS qui valide les origines autorisées.
 *
 * @param origins  - Liste des origines autorisées (ex: ["https://monapp.fr"])
 * @param enabled  - Permet de désactiver complètement le CORS check (dev/interne)
 *
 * Les credentials (cookies, Authorization) sont autorisés pour les origines
 * whitelistées. Les requêtes OPTIONS (preflight) court-circuitent la chaîne.
 */
export function createCorsMiddleware(origins: string[], enabled: boolean): Middleware {
  return async (ctx, next) => {
    // Mode désactivé — utile pour les APIs internes ou les tests
    if (!enabled) { await next(); return; }

    const origin = ctx.request.headers['origin'];
    // On vérifie que l'origine est dans la whitelist — comparaison stricte,
    // pas de wildcard, pour rester compatible avec Allow-Credentials: true
    const allowed = typeof origin === 'string' && origins.includes(origin);

    if (allowed) {
      // Headers CORS de base — l'origine est renvoyée telle quelle (pas '*')
      // car Allow-Credentials n'est pas compatible avec un wildcard '*'
      ctx.response.setHeader('Access-Control-Allow-Origin', origin);
      ctx.response.setHeader('Access-Control-Allow-Credentials', 'true');
      ctx.response.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization',
      );
      ctx.response.setHeader(
        'Access-Control-Allow-Methods',
        'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      );
    }

    // Réponse au preflight — le navigateur envoie OPTIONS avant chaque
    // requête cross-origin avec credentials ou headers custom
    if (ctx.request.method === 'OPTIONS') {
      // 204 si l'origine est autorisée, 403 sinon — pas de body dans les deux cas
      ctx.response.writeHead(allowed ? 204 : 403);
      ctx.response.end();
      return;
    }

    // Origine présente mais non whitelistée — on coupe court plutôt que
    // de laisser la requête arriver au contrôleur avec des headers CORS absents
    if (origin && !allowed) {
      ctx.response.writeHead(403, { 'Content-Type': 'application/json' });
      ctx.response.end(JSON.stringify({ error: 'CORS origin not allowed', code: 'CORS_ERROR' }));
      return;
    }

    await next();
  };
}
