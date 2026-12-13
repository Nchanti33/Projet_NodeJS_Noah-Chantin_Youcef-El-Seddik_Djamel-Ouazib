// ─── Gestion des fichiers uploadés et servis ──────────────────────────────
// Ce module gère deux cas distincts :
//   1. Upload entrant  — réception du stream HTTP, vérification du type et de
//      la taille, écriture sur disque avec un nom aléatoire.
//   2. Téléchargement  — lecture et envoi en streaming d'un fichier stocké.
//
// La sécurité est la priorité ici. On renomme chaque fichier uploadé avec
// des bytes aléatoires pour éviter les conflits et les devinettes d'URL.
// On valide systématiquement les chemins pour prévenir la path traversal.

import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { join, resolve, extname, basename, relative, isAbsolute } from 'node:path';
import { randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';

// ─── Erreur typée pour les uploads ────────────────────────────────────────

export class UploadError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

// ─── Utilitaires de sécurité ───────────────────────────────────────────────

/**
 * Résout un chemin de fichier en s'assurant qu'il reste bien dans `dir`.
 * Protège contre les attaques path traversal du type "../../etc/passwd".
 * Lève une UploadError si le chemin calculé sort du répertoire racine.
 */
export function resolveInside(dir: string, filename: string): string {
  const safeDir = resolve(dir);
  const safe = resolve(safeDir, filename);
  const rel = relative(safeDir, safe);
  // Un chemin relatif qui commence par ".." ou qui est absolu => sortie du dossier
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new UploadError('Path traversal attempt detected', 'PATH_TRAVERSAL');
  }
  return safe;
}

// Génère un nom de fichier aléatoire en conservant l'extension originale.
// 16 octets = 32 caractères hex — assez pour éviter toute collision en pratique.
function generateFilename(originalExt: string): string {
  const bytes = randomBytes(16).toString('hex');
  return `${bytes}${originalExt}`;
}

// ─── Types publics ─────────────────────────────────────────────────────────

export interface UploadOptions {
  uploadDir: string;     // répertoire de destination (créé si absent)
  maxSize: number;       // taille max en octets
  allowedTypes: string[]; // content-types acceptés (ex: ['image/jpeg', 'image/png'])
}

export interface UploadResult {
  filename: string;      // nom généré sur le disque (aléatoire)
  originalName: string;  // nom d'origine envoyé par le client via X-Filename
  size: number;          // taille effective en octets après écriture
  mimeType: string;      // content-type déclaré par le client
}

// ─── Upload ────────────────────────────────────────────────────────────────

/**
 * Reçoit et stocke un fichier uploadé depuis une requête HTTP brute.
 *
 * Le body de la requête est streamé directement vers le disque — on ne charge
 * jamais le fichier entier en mémoire, ce qui permet de gérer des fichiers volumineux.
 * La taille est vérifiée en cours de stream pour couper tôt si nécessaire.
 *
 * Le nom original est lu depuis le header `X-Filename` (URL-encodé).
 */
export async function handleUpload(
  req: IncomingMessage,
  opts: UploadOptions,
): Promise<UploadResult> {
  const contentType = req.headers['content-type'] ?? '';

  // Vérification du type MIME avant d'écrire quoi que ce soit sur disque
  if (!opts.allowedTypes.some((t) => contentType.includes(t))) {
    throw new UploadError(
      `File type not allowed. Allowed: ${opts.allowedTypes.join(', ')}`,
      'INVALID_FILE_TYPE',
    );
  }

  // Le client envoie le nom d'origine dans un header custom — on le décode
  // pour gérer les caractères spéciaux et accents dans les noms de fichiers
  const originalName = decodeURIComponent(req.headers['x-filename'] as string ?? 'upload');
  const ext = extname(originalName) || '';
  const filename = generateFilename(ext);

  // mkdir récursif — pas d'erreur si le dossier existe déjà
  await mkdir(opts.uploadDir, { recursive: true });

  const dest = resolveInside(opts.uploadDir, filename);
  const writeStream = createWriteStream(dest);

  let size = 0;
  // Générateur async qui compte les octets reçus et coupe si ça dépasse maxSize.
  // On utilise un générateur plutôt qu'un Transform stream pour rester lisible.
  const sizeCheck = async function* (source: AsyncIterable<Buffer>) {
    for await (const chunk of source) {
      size += chunk.length;
      if (size > opts.maxSize) {
        throw new UploadError(
          `File too large. Maximum size: ${opts.maxSize} bytes`,
          'FILE_TOO_LARGE',
        );
      }
      yield chunk;
    }
  };

  // pipeline gère automatiquement la destruction des streams en cas d'erreur
  await pipeline(req as AsyncIterable<Buffer>, sizeCheck, writeStream);

  return { filename, originalName, size, mimeType: contentType };
}

// ─── Téléchargement ────────────────────────────────────────────────────────

/**
 * Envoie un fichier stocké en réponse HTTP avec les bons headers.
 *
 * Le fichier est streamé directement depuis le disque vers le socket HTTP —
 * même logique que pour l'upload : pas de chargement en mémoire entier.
 * Content-Type est déduit de l'extension. 404 JSON si le fichier n'existe pas.
 */
export async function serveFile(
  res: ServerResponse,
  uploadDir: string,
  filename: string,
): Promise<void> {
  // On valide le chemin avant tout stat pour prévenir la path traversal
  const filePath = resolveInside(uploadDir, filename);

  let fileStat: Awaited<ReturnType<typeof stat>>;
  try {
    fileStat = await stat(filePath);
  } catch {
    // stat lève une erreur si le fichier n'existe pas — on renvoie un 404 propre
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'File not found', code: 'FILE_NOT_FOUND' }));
    return;
  }

  // Vérification supplémentaire : on refuse de servir un dossier
  if (!fileStat.isFile()) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'File not found', code: 'FILE_NOT_FOUND' }));
    return;
  }

  // Map d'extension → Content-Type. application/octet-stream en fallback
  // force le navigateur à proposer un téléchargement plutôt qu'afficher
  const ext = extname(filename).toLowerCase();
  const mimeTypes: Record<string, string> = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.pdf': 'application/pdf',
    '.txt': 'text/plain',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
  };
  const contentType = mimeTypes[ext] ?? 'application/octet-stream';

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': String(fileStat.size),
    // Cache côté client 1h — les fichiers uploadés ne changent jamais (noms uniques)
    'Cache-Control': 'private, max-age=3600',
  });

  const readStream = createReadStream(filePath);
  // pipeline stream le fichier vers la réponse HTTP et gère les erreurs proprement
  await pipeline(readStream, res);
}

// Re-export de join pour que les consommateurs n'aient pas à importer node:path
export { join as joinPath };
