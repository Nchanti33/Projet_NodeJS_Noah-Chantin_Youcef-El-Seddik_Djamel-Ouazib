// ─── Contrats publics du framework ───
// Types fondamentaux exposés aux consommateurs du package. On n'exporte pas
// les types internes (registry, kernel internals…) pour garder la surface publique petite.
export type { Config, Context, FrameworkResponse, Controller, Middleware, Next } from './types.ts';

// ─── Routeur ───
// API principale pour déclarer des routes et des middlewares globaux.
// `clearRegistry` est surtout utile en tests pour repartir d'un état vierge.
export { createRouter, useGlobal, clearGlobalMiddlewares, getGlobalMiddlewares, setDefaultVersion } from './router/index.ts';
export { clearRegistry } from './router/registry.ts';

// ─── Bootstrap ───
// `loadConfig` lit l'environnement ; `createKernel` monte le serveur HTTP à partir de cette config.
export { loadConfig } from './config/index.ts';
export { createKernel } from './kernel/index.ts';
export type { KernelOptions } from './kernel/index.ts';

// ─── Middlewares intégrés ───
// Prêts à l'emploi, à brancher via `useGlobal` ou directement sur une route.
export { createLoggingMiddleware } from './middleware/logging.ts';
export { createRateLimitMiddleware, RateLimiter } from './middleware/rate-limit.ts';
export { createCompressionMiddleware } from './middleware/compression.ts';
export { createCorsMiddleware } from './middleware/cors.ts';

// ─── Validation de schémas ───
// `schema` et `v` permettent de décrire la forme attendue d'un body ou de params.
// `isFrameworkResponse` sert à discriminer ce qu'un contrôleur a retourné.
export { schema, v, isFrameworkResponse } from './validator/index.ts';
export type { Schema } from './validator/index.ts';

// ─── Sécurité ───
// JWT et bcrypt encapsulés — on n'expose pas les libs directement pour pouvoir
// les remplacer sans toucher au code applicatif.
export { signToken, verifyToken, hashPassword, comparePassword, extractBearerToken } from './security/index.ts';
export type { TokenPayload } from './security/index.ts';

// ─── Accès base de données ───
// Query builder maison + gestion du pool de connexions. `withTransaction` gère
// le commit/rollback automatiquement.
export { QueryBuilder, insert, update, remove, withTransaction, initPool, getPool, closePool } from './query-builder/index.ts';

// ─── Gestion des fichiers ───
// Upload multipart et service de fichiers statiques. `resolveInside` protège contre
// les path traversal en s'assurant que le chemin résolu reste dans le répertoire cible.
export { handleUpload, serveFile, resolveInside, UploadError } from './files/index.ts';
export type { UploadOptions, UploadResult } from './files/index.ts';
