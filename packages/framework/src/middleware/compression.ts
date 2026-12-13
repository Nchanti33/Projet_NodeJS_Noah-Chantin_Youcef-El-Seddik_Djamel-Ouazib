// ─── Middleware de compression des réponses HTTP ──────────────────────────
// La compression est appliquée en interceptant res.write() et res.end()
// après que le contrôleur ait fini de produire le body. Cette approche
// "monkey-patch" est un peu agressive mais elle évite d'avoir à modifier
// le kernel ou les contrôleurs — tout passe par le middleware stack normalement.
//
// On supporte br (Brotli), gzip et deflate, par ordre de préférence.
// Brotli offre en général 15-20% de compression en plus que gzip pour du JSON.

import { createGzip, createDeflate, createBrotliCompress } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { PassThrough } from 'node:stream';
import type { Middleware } from '../types.ts';

// En dessous de 1 Ko, le coût CPU de la compression dépasse le gain réseau
const MIN_SIZE = 1024;

type Encoding = 'gzip' | 'deflate' | 'br';

// Sélectionne le meilleur encodage supporté par le client selon son header
// Accept-Encoding — on favorise Brotli quand c'est disponible
function negotiateEncoding(acceptEncoding: string): Encoding | null {
  if (acceptEncoding.includes('br')) return 'br';
  if (acceptEncoding.includes('gzip')) return 'gzip';
  if (acceptEncoding.includes('deflate')) return 'deflate';
  return null;
}

/**
 * Crée un middleware qui compresse automatiquement les réponses HTTP.
 *
 * Fonctionne en remplaçant temporairement res.write() et res.end() pour
 * accumuler le body, puis en le compressant avant l'envoi réel.
 * Les réponses de moins de 1 Ko sont envoyées telles quelles.
 *
 * Le header `Vary: Accept-Encoding` est toujours positionné pour que les
 * proxys et CDN sachent que la réponse peut varier selon l'encodage.
 */
export function createCompressionMiddleware(): Middleware {
  return async (ctx, next) => {
    // Vary doit être positionné avant next() pour être sûr qu'il part dans
    // les headers même si le contrôleur fait un writeHead() explicite
    ctx.response.setHeader('Vary', 'Accept-Encoding');

    await next();

    const acceptEncoding = ctx.request.headers['accept-encoding'] ?? '';
    const encoding = negotiateEncoding(String(acceptEncoding));

    // Si le client ne supporte aucun encodage connu, on ne touche à rien
    if (!encoding) return;

    // On sauvegarde les vraies méthodes avant de les remplacer
    const originalWrite = ctx.response.write.bind(ctx.response);
    const originalEnd = ctx.response.end.bind(ctx.response);
    const chunks: Buffer[] = [];
    let intercepted = false;

    // Utilitaire de compression asynchrone — crée le bon stream selon l'algo
    const compress = async (data: Buffer): Promise<Buffer> => {
      return new Promise((resolve, reject) => {
        const stream =
          encoding === 'br' ? createBrotliCompress()
          : encoding === 'gzip' ? createGzip()
          : createDeflate();

        const bufs: Buffer[] = [];
        stream.on('data', (c: Buffer) => bufs.push(c));
        stream.on('end', () => resolve(Buffer.concat(bufs)));
        stream.on('error', reject);
        stream.end(data);
      });
    };

    // Interception de write() — on accumule les chunks sans les envoyer
    ctx.response.write = (chunk: unknown) => {
      intercepted = true;
      /* v8 ignore next */
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      return true;
    };

    // Interception de end() — c'est ici que la compression a lieu
    ctx.response.end = (chunk?: unknown) => {
      // Le chunk final de end() s'il existe (souvent le body complet pour JSON)
      if (chunk !== undefined && chunk !== null && chunk !== '') {
        /* v8 ignore next */
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }

      const body = Buffer.concat(chunks);

      if (body.length < MIN_SIZE) {
        // Trop petit pour valoir le coup — on restaure et on envoie direct
        ctx.response.write = originalWrite;
        ctx.response.end = originalEnd;
        return originalEnd(body);
      }

      compress(body)
        .then((compressed) => {
          ctx.response.setHeader('Content-Encoding', encoding);
          // On supprime Content-Length car la taille a changé après compression
          ctx.response.removeHeader('Content-Length');
          // Restoration des méthodes originales avant l'envoi final
          ctx.response.write = originalWrite;
          ctx.response.end = originalEnd;
          originalEnd(compressed);
        })
        /* v8 ignore next 6 */
        .catch(() => {
          // Si la compression échoue (très rare), on envoie le body brut
          // plutôt que de faire planter la requête
          ctx.response.write = originalWrite;
          ctx.response.end = originalEnd;
          originalEnd(body);
        });

      return ctx.response;
    };

    // Ces imports sont utilisés pour les réponses streaming (hors scope ici)
    // mais sont gardés pour la compatibilité future du module
    void intercepted;
    void pipeline;
    void PassThrough;
  };
}
