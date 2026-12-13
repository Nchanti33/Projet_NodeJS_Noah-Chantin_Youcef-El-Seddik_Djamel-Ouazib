// Tests de chargement de la configuration depuis les variables d'environnement.
// On vérifie que loadConfig lit correctement les variables, applique les bonnes
// conversions de type, et refuse de démarrer si des valeurs critiques manquent
// ou sont invalides. Chaque test repart d'un environnement propre pour éviter
// les interférences entre cas.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { loadConfig } from '../config/index.ts';

const BASE_ENV = {
  HOST: 'localhost',
  PORT: '3000',
  DATABASE_URL: 'postgres://localhost/test',
  JWT_SECRET: 'a-very-long-secret-key-at-least-32-chars-long',
  JWT_EXPIRES_IN: '7d',
  BCRYPT_COST: '10',
  CORS_ENABLED: 'true',
  CORS_ORIGINS: 'https://example.com',
  UPLOAD_DIR: './uploads',
  UPLOAD_MAX_SIZE: '5242880',
  UPLOAD_ALLOWED_TYPES: 'image/jpeg,image/png',
  RATE_LIMIT_MAX: '100',
  RATE_LIMIT_WINDOW_MS: '60000',
  API_VERSION: 'v1',
};

function setEnv(env: Record<string, string>) {
  for (const [key, val] of Object.entries(env)) {
    process.env[key] = val;
  }
}

function clearEnv() {
  for (const key of Object.keys(BASE_ENV)) {
    delete process.env[key];
  }
}

beforeEach(() => {
  clearEnv();
});

afterEach(() => {
  clearEnv();
});

// ─── Chargement de la configuration ───

describe('loadConfig', () => {
  // Cas nominal : toutes les variables sont présentes et correctes, on vérifie
  // que les types sont bien convertis (PORT en number, CORS_ORIGINS en tableau, etc.)
  it('loads valid config', () => {
    setEnv(BASE_ENV);
    const config = loadConfig();
    expect(config.host).toBe('localhost');
    expect(config.port).toBe(3000);
    expect(config.jwtExpiresIn).toBe('7d');
    expect(config.corsEnabled).toBe(true);
    expect(config.corsOrigins).toEqual(['https://example.com']);
    expect(config.rateLimit).toEqual({ max: 100, windowMs: 60000 });
  });

  // DATABASE_URL vide c'est rédhibitoire — pas question de démarrer sans base de données
  it('throws for missing DATABASE_URL', () => {
    setEnv({ ...BASE_ENV, DATABASE_URL: '' });
    expect(() => loadConfig()).toThrow(/DATABASE_URL/);
  });

  // JWT_SECRET absent : impossible de signer des tokens, on lève une erreur explicite
  it('throws for missing JWT_SECRET', () => {
    const env = { ...BASE_ENV };
    delete (env as Record<string, string>)['JWT_SECRET'];
    setEnv(env);
    expect(() => loadConfig()).toThrow(/JWT_SECRET/);
  });

  // JWT_SECRET trop court : une clé de 5 caractères ne suffit pas pour être sûre
  it('throws for JWT_SECRET shorter than 32 chars', () => {
    setEnv({ ...BASE_ENV, JWT_SECRET: 'short' });
    expect(() => loadConfig()).toThrow(/JWT_SECRET/);
  });

  // Un coût bcrypt de 100 c'est délibérément absurde — ça bloquerait le serveur des minutes
  it('throws for invalid BCRYPT_COST', () => {
    setEnv({ ...BASE_ENV, BCRYPT_COST: '100' });
    expect(() => loadConfig()).toThrow(/BCRYPT_COST/);
  });

  // Les headers de sécurité doivent être présents par défaut, sans configuration manuelle
  it('provides default security headers', () => {
    setEnv(BASE_ENV);
    const config = loadConfig();
    expect(config.securityHeaders['X-Content-Type-Options']).toBe('nosniff');
    expect(config.securityHeaders['X-Frame-Options']).toBe('DENY');
  });

  // CORS_ORIGINS peut contenir plusieurs domaines séparés par des virgules — on vérifie le split
  it('parses multiple CORS origins', () => {
    setEnv({ ...BASE_ENV, CORS_ORIGINS: 'https://a.com,https://b.com' });
    const config = loadConfig();
    expect(config.corsOrigins).toEqual(['https://a.com', 'https://b.com']);
  });
});
