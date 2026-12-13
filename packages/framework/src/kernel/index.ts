import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse, Server } from 'node:http';
import type { Config, Context, FrameworkResponse, Middleware } from '../types.ts';
import { matchRoute } from '../router/index.ts';
import type { MatchResult } from '../router/index.ts';
import { closePool } from '../query-builder/index.ts';

// ─── Options du kernel ───────────────────────────────────────────────────────

export interface KernelOptions {
  config: Config;
}

// ─── Lecture du corps de la requête ──────────────────────────────────────────

/**
 * Lit le corps de la requête HTTP en streaming et tente de le parser en JSON.
 * On stream chunk par chunk plutôt que de tout bufferiser d'un coup pour
 * pouvoir couper dès que la limite de taille est dépassée — évite les attaques
 * par payloads géants qui satureraient la mémoire.
 */
async function readBody(req: IncomingMessage, maxSize: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;

    req.setEncoding('utf8');

    // Flag séparé plutôt qu'un early return, sinon Node continue d'émettre des
    // événements 'data' même après le reject — le listener doit rester actif.
    let tooLarge = false;
    req.on('data', (chunk: string) => {
      /* v8 ignore next */
      if (tooLarge) return;
      size += Buffer.byteLength(chunk, 'utf8');
      if (size > maxSize) {
        tooLarge = true;
        reject(new BodyTooLargeError());
        return;
      }
      raw += chunk;
    });

    req.on('end', () => {
      // Corps vide = pas de body du tout (GET, DELETE sans payload…)
      if (!raw) { resolve(undefined); return; }
      try {
        resolve(JSON.parse(raw));
      } catch {
        // Pas du JSON valide : on renvoie la chaîne brute, le controller décidera
        resolve(raw);
      }
    });

    req.on('error', reject);
  });
}

// Erreur typée pour distinguer le cas "trop grand" des autres erreurs I/O
class BodyTooLargeError extends Error {
  constructor() { super('Request body too large'); }
}

// ─── Utilitaires réseau ───────────────────────────────────────────────────────

/**
 * Récupère l'IP réelle du client en tenant compte des proxies inverses.
 * Derrière un load balancer, `remoteAddress` pointe sur le proxy, pas le client —
 * d'où la priorité donnée à X-Forwarded-For (premier élément = client original).
 */
function getIp(req: IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for'];
  /* v8 ignore next 2 */
  if (typeof forwarded === 'string') return forwarded.split(',')[0]?.trim() ?? '';
  return req.socket.remoteAddress ?? '';
}

// ─── Envoi de la réponse ──────────────────────────────────────────────────────

/**
 * Traduit un objet `FrameworkResponse` en vraie réponse HTTP Node.js.
 * Centralise ici l'ajout des en-têtes de sécurité pour qu'aucun controller
 * ne puisse les oublier — ils sont toujours injectés en premier.
 */
function sendFrameworkResponse(
  res: ServerResponse,
  fr: FrameworkResponse,
  securityHeaders: Record<string, string>,
): void {
  // Headers de sécurité en premier, les headers de la réponse peuvent les surcharger si besoin
  for (const [k, v] of Object.entries(securityHeaders)) {
    res.setHeader(k, v);
  }

  if (fr.headers) {
    for (const [k, v] of Object.entries(fr.headers)) {
      res.setHeader(k, v);
    }
  }

  // Réponse vide : 204 No Content ou 304 Not Modified par exemple
  if (fr.format === 'empty') {
    res.writeHead(fr.status);
    res.end();
    return;
  }

  // Formats textuels — on force UTF-8 explicitement pour éviter les surprises
  if (fr.format === 'text' || fr.format === 'html' || fr.format === 'xml') {
    const contentType =
      fr.format === 'html' ? 'text/html; charset=utf-8'
      : fr.format === 'xml' ? 'application/xml; charset=utf-8'
      : 'text/plain; charset=utf-8';
    res.writeHead(fr.status, { 'Content-Type': contentType });
    res.end(fr.body);
    return;
  }

  // JSON (format par défaut) — on sérialise null plutôt que undefined pour rester conforme
  const body = JSON.stringify(fr.body ?? null);
  res.writeHead(fr.status, { 'Content-Type': 'application/json' });
  res.end(body);
}

// ─── Chaîne de middlewares ────────────────────────────────────────────────────

/**
 * Exécute les middlewares dans l'ordre puis appelle le controller final.
 * Inspiré du pattern onion d'Express/Koa : chaque middleware peut court-circuiter
 * la chaîne en ne appelant pas `next()` — pratique pour auth, rate-limit, etc.
 */
async function runMiddlewareChain(
  middlewares: Middleware[],
  ctx: Context,
  handler: () => Promise<FrameworkResponse>,
): Promise<FrameworkResponse> {
  let resolved: FrameworkResponse | undefined;

  // Récursion par index plutôt que par shift() pour ne pas muter le tableau
  const execute = async (index: number): Promise<void> => {
    if (index === middlewares.length) {
      resolved = await handler();
      return;
    }
    await middlewares[index](ctx, () => execute(index + 1));
  };

  await execute(0);

  /* v8 ignore next */
  if (!resolved) throw new Error('No response returned from controller chain');
  return resolved;
}

// ─── Kernel principal ─────────────────────────────────────────────────────────

/**
 * Crée le kernel HTTP : le cœur du framework qui orchestre routing, middlewares,
 * parsing et envoi des réponses. Retourne un objet avec `start` et `stop` pour
 * pouvoir démarrer/arrêter proprement dans les tests ou les scripts.
 */
export function createKernel(options: KernelOptions): {
  start(): Promise<Server>;
  stop(): Promise<void>;
} {
  const { config } = options;
  let server: Server | undefined;

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    /* v8 ignore next 2 */
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const method = req.method ?? 'GET';
    const outcome = matchRoute(method, url.pathname);

    if (outcome.kind === 'not-found') {
      sendFrameworkResponse(res, {
        status: 404,
        body: { error: 'Not Found', code: 'NOT_FOUND' },
      }, config.securityHeaders);
      return;
    }

    // La route existe mais pas avec cette méthode — on expose les méthodes autorisées
    // dans l'en-tête Allow comme l'exige la spec HTTP/1.1 (RFC 7231)
    if (outcome.kind === 'method-not-allowed') {
      res.setHeader('Allow', outcome.allow.join(', '));
      sendFrameworkResponse(res, {
        status: 405,
        body: { error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' },
      }, config.securityHeaders);
      return;
    }

    const { entry, params } = outcome;

    let body: unknown;
    try {
      body = await readBody(req, config.uploadMaxSize);
    } catch (err) {
      /* v8 ignore next */
      if (!(err instanceof BodyTooLargeError)) throw err;
      sendFrameworkResponse(res, {
        status: 413,
        body: { error: 'Payload Too Large', code: 'PAYLOAD_TOO_LARGE' },
      }, config.securityHeaders);
      return;
    }

    // Construction du contexte partagé entre tous les middlewares et le controller
    const ctx: Context = {
      request: req,
      response: res,
      params,
      query: url.searchParams,
      body,
      user: undefined,          // rempli par requireAuth si la route est protégée
      route: { name: entry.name, version: entry.version },
      ip: getIp(req),
    };

    // On wrappe res dans un Proxy pour détecter si un middleware a déjà envoyé la
    // réponse directement (cas des 401/403 court-circuités) — sans ça on risque
    // un double-send qui fait crasher Node avec "Cannot set headers after they are sent"
    let responseSent = false;
    const originalEnd = res.end.bind(res);
    const guardedRes = new Proxy(res, {
      get(target, prop) {
        if (prop === 'end') {
          return (...args: unknown[]) => {
            if (responseSent) return target;
            responseSent = true;
            return (originalEnd as (...a: unknown[]) => unknown)(...args);
          };
        }
        return Reflect.get(target, prop);
      },
    });

    const middlewareCtx = { ...ctx, response: guardedRes as ServerResponse };
    try {
      const fr = await runMiddlewareChain(
        entry.middlewares,
        middlewareCtx,
        () => Promise.resolve(entry.controller(middlewareCtx)),
      );
      // Si un middleware a déjà envoyé la réponse, on ne la renvoie pas une deuxième fois
      if (!responseSent) {
        sendFrameworkResponse(res, fr, config.securityHeaders);
      }
    } catch (err) {
      if (!responseSent) {
        // En prod, on cache le message d'erreur interne pour ne pas leaker d'infos sensibles
        const isProd = process.env.NODE_ENV === 'production';
        sendFrameworkResponse(res, {
          status: 500,
          body: {
            error: isProd ? 'Internal Server Error' : String(err instanceof Error ? err.message : err),
            code: 'INTERNAL_ERROR',
          },
        }, config.securityHeaders);
      }
    }
  }

  return {
    /** Démarre le serveur HTTP et branche les signaux SIGINT/SIGTERM pour un arrêt propre. */
    start() {
      return new Promise((resolve) => {
        server = createServer((req, res) => {
          handleRequest(req, res).catch(() => {
            // Filet de sécurité de dernier recours — ne devrait jamais arriver
            /* v8 ignore next */
            if (!res.headersSent) res.end();
          });
        });

        server.listen(config.port, config.host, () => {
          console.log(`[kernel] Listening on http://${config.host}:${config.port}`);
          resolve(server!);
        });

        /* v8 ignore next 10 */
        // Fermeture gracieuse : on attend que les connexions actives se terminent
        // avant de fermer le pool DB — évite de couper des requêtes en vol
        const shutdown = (signal: string) => {
          console.log(`\n[kernel] ${signal} — shutting down…`);
          server?.close(async () => {
            await closePool();
            console.log('[kernel] Server closed');
            process.exit(0);
          });
        };

        process.on('SIGINT', () => shutdown('SIGINT'));
        process.on('SIGTERM', () => shutdown('SIGTERM'));
      });
    },

    /** Arrête le serveur proprement — utile en tests pour libérer le port. */
    stop() {
      return new Promise((resolve, reject) => {
        /* v8 ignore next */
        if (!server) { resolve(); return; }
        server.close((err) => {
          /* v8 ignore next */
          if (err) reject(err);
          else resolve();
        });
      });
    },
  };
}
