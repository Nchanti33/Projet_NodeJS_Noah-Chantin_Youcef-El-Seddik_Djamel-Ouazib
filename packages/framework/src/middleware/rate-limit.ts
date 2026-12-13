// ─── Rate limiting par IP — fenêtre glissante ─────────────────────────────
// On utilise une fenêtre glissante plutôt qu'une fenêtre fixe (ex: "100 req/min
// réinitialisé à chaque minute pile") car c'est plus juste : un client ne peut
// pas doubler sa capacité en envoyant 100 req juste avant et 100 juste après
// le reset. Chaque timestamp est expiré individuellement via setTimeout.

import type { Middleware } from '../types.ts';

// Structure interne par IP : on garde les timestamps des requêtes acceptées
// et les timers associés pour pouvoir tout nettoyer proprement à l'arrêt
interface Window {
  timestamps: number[];
  timers: ReturnType<typeof setTimeout>[];
}

export class RateLimiter {
  private readonly windows = new Map<string, Window>();
  private readonly max: number;
  private readonly windowMs: number;

  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }

  /**
   * Vérifie si une IP est autorisée à envoyer une requête supplémentaire.
   * Retourne `allowed: false` avec un délai `retryAfter` en secondes si non.
   */
  check(ip: string): { allowed: boolean; retryAfter: number } {
    const now = Date.now();
    const win = this.windows.get(ip) ?? { timestamps: [], timers: [] };

    // On ne garde que les timestamps encore dans la fenêtre — les vieux tombent
    const valid = win.timestamps.filter((t) => now - t < this.windowMs);

    if (valid.length >= this.max) {
      // Le plus ancien timestamp de la fenêtre courante détermine quand
      // le client pourra réessayer (oldest + windowMs - now)
      /* v8 ignore next */
      const oldest = valid[0] ?? now;
      const retryAfter = Math.ceil((oldest + this.windowMs - now) / 1000);
      this.windows.set(ip, { timestamps: valid, timers: win.timers });
      return { allowed: false, retryAfter };
    }

    // Requête acceptée — on enregistre ce timestamp
    valid.push(now);

    // On programme l'expiration automatique de ce timestamp après windowMs.
    // Ça évite que la Map grossisse indéfiniment pour les IPs inactives.
    const timer = setTimeout(() => {
      const current = this.windows.get(ip);
      if (!current) return;
      // On retire le timestamp correspondant à cette requête précise
      const updated = current.timestamps.filter((t) => now !== t || Date.now() - t < this.windowMs);
      if (updated.length === 0) {
        // Plus aucune requête active pour cette IP — on libère la mémoire
        this.windows.delete(ip);
      } else {
        this.windows.set(ip, { timestamps: updated, timers: current.timers });
      }
    }, this.windowMs);

    // unref() pour que ces timers n'empêchent pas le processus de se terminer
    // si plus rien d'autre ne tourne (ex : tests, graceful shutdown)
    timer.unref();

    win.timers.push(timer);
    this.windows.set(ip, { timestamps: valid, timers: win.timers });

    return { allowed: true, retryAfter: 0 };
  }

  /**
   * Annule tous les timers en attente et vide la Map.
   * À appeler lors du shutdown du serveur pour éviter les fuites mémoire.
   */
  cleanup(): void {
    for (const win of this.windows.values()) {
      for (const t of win.timers) clearTimeout(t);
    }
    this.windows.clear();
  }
}

/**
 * Crée un middleware de rate limiting basé sur l'IP du client.
 *
 * @param max       - Nombre maximum de requêtes autorisées dans la fenêtre
 * @param windowMs  - Durée de la fenêtre glissante en millisecondes
 *
 * Répond 429 avec un header `Retry-After` si la limite est dépassée.
 */
export function createRateLimitMiddleware(max: number, windowMs: number): Middleware {
  const limiter = new RateLimiter(max, windowMs);

  return async (ctx, next) => {
    const result = limiter.check(ctx.ip);

    if (!result.allowed) {
      // On indique au client combien de secondes attendre avant de réessayer
      ctx.response.setHeader('Retry-After', String(result.retryAfter));
      ctx.response.writeHead(429, { 'Content-Type': 'application/json' });
      ctx.response.end(
        JSON.stringify({ error: 'Too Many Requests', code: 'RATE_LIMIT_EXCEEDED' }),
      );
      return;
    }

    await next();
  };
}
