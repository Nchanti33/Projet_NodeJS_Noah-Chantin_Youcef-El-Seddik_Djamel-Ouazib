import type { Config } from '../types.ts';

// ─── Helpers de lecture d'environnement ───

// Ces trois fonctions centralisent toute la lecture des variables d'env.
// L'objectif : crasher tôt et clairement si quelque chose manque,
// plutôt que de découvrir à l'exécution qu'une valeur est undefined.

function require(key: string): string {
  const val = process.env[key];
  if (val === undefined || val === '') {
    throw new Error(`[config] Missing required environment variable: ${key}`);
  }
  return val;
}

function optional(key: string, fallback: string): string {
  return process.env[key] ?? fallback;
}

function optionalInt(key: string, fallback: number): number {
  const val = process.env[key];
  if (val === undefined || val === '') return fallback;
  const n = parseInt(val, 10);
  // On refuse silencieusement une valeur non numérique — mieux vaut planter au démarrage.
  if (isNaN(n)) throw new Error(`[config] ${key} must be an integer, got: "${val}"`);
  return n;
}

function optionalBool(key: string, fallback: boolean): boolean {
  const val = process.env[key];
  if (val === undefined || val === '') return fallback;
  if (val === 'true') return true;
  if (val === 'false') return false;
  // On n'accepte pas "1", "yes", etc. — strict pour éviter les ambiguïtés entre envs.
  throw new Error(`[config] ${key} must be "true" or "false", got: "${val}"`);
}

// ─── Chargement et validation de la configuration ───

/**
 * Lit toutes les variables d'environnement, valide les contraintes critiques
 * et retourne un objet `Config` prêt à l'emploi.
 *
 * À appeler une seule fois au démarrage du serveur. Si une variable obligatoire
 * manque ou qu'une valeur est hors limites, le processus lève une erreur immédiatement —
 * c'est intentionnel : mieux vaut refuser de démarrer que tourner en mode dégradé.
 */
export function loadConfig(): Config {
  const jwtSecret = require('JWT_SECRET');

  // Un secret trop court est probablement un placeholder de dev qui a glissé en prod.
  if (jwtSecret.length < 32) {
    throw new Error('[config] JWT_SECRET must be at least 32 characters');
  }

  const bcryptCost = optionalInt('BCRYPT_COST', 12);
  // En dessous de 4 bcrypt lève une erreur interne ; au dessus de 31 c'est inutilisable en pratique.
  if (bcryptCost < 4 || bcryptCost > 31) {
    throw new Error('[config] BCRYPT_COST must be between 4 and 31');
  }

  const uploadMaxSize = optionalInt('UPLOAD_MAX_SIZE', 10 * 1024 * 1024); // 10 Mo par défaut
  if (uploadMaxSize <= 0) {
    throw new Error('[config] UPLOAD_MAX_SIZE must be positive');
  }

  const rateLimitMax = optionalInt('RATE_LIMIT_MAX', 100);
  const rateLimitWindow = optionalInt('RATE_LIMIT_WINDOW_MS', 60_000); // 1 minute

  // Les origines CORS arrivent en CSV dans l'env, on nettoie les espaces parasites.
  const corsOrigins = optional('CORS_ORIGINS', '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean); // élimine les entrées vides si la variable est "" ou "  "

  const uploadAllowedTypes = optional('UPLOAD_ALLOWED_TYPES', 'image/jpeg,image/png,image/webp')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    host: optional('HOST', '127.0.0.1'),
    port: optionalInt('PORT', 3000),
    database: require('DATABASE_URL'),
    jwtSecret,
    jwtExpiresIn: optional('JWT_EXPIRES_IN', '7d'),
    bcryptCost,
    corsEnabled: optionalBool('CORS_ENABLED', false),
    corsOrigins,
    uploadDir: optional('UPLOAD_DIR', './uploads'),
    uploadMaxSize,
    uploadAllowedTypes,
    // Headers de sécurité codés en dur — ils ne varient pas selon l'environnement.
    // X-XSS-Protection à "0" car les navigateurs modernes n'en ont plus besoin
    // et l'activer peut introduire des vulnérabilités sur d'anciens IE.
    securityHeaders: {
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'X-XSS-Protection': '0',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    },
    rateLimit: { max: rateLimitMax, windowMs: rateLimitWindow },
    apiVersion: optional('API_VERSION', 'v1'),
  };
}
