// Complément aux tests de config : on se concentre ici sur les valeurs par défaut
// et les cas d'erreurs sur des variables optionnelles mal formatées.
// Le fichier config.test.ts couvre le cas nominal avec toutes les vars définies ;
// ici on part du strict minimum (DATABASE_URL + JWT_SECRET) pour vérifier que
// les defaults s'appliquent bien et que les validations de format tiennent la route.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { loadConfig } from '../config/index.ts';

const BASE_ENV = {
  DATABASE_URL: 'postgres://localhost/test',
  JWT_SECRET: 'a-very-long-secret-key-at-least-32-chars-long',
};

function setEnv(env: Record<string, string>) {
  for (const [key, val] of Object.entries(env)) {
    process.env[key] = val;
  }
}

function clearEnv() {
  const keys = [
    'HOST', 'PORT', 'DATABASE_URL', 'JWT_SECRET', 'JWT_EXPIRES_IN',
    'BCRYPT_COST', 'CORS_ENABLED', 'CORS_ORIGINS', 'UPLOAD_DIR',
    'UPLOAD_MAX_SIZE', 'UPLOAD_ALLOWED_TYPES', 'RATE_LIMIT_MAX',
    'RATE_LIMIT_WINDOW_MS', 'API_VERSION',
  ];
  for (const key of keys) delete process.env[key];
}

beforeEach(() => clearEnv());
afterEach(() => clearEnv());

// ─── Valeurs par défaut et validations de format ───

describe('loadConfig defaults', () => {
  // Avec seulement les deux vars obligatoires, toutes les autres doivent tomber sur leurs defaults
  it('uses defaults when optional vars are absent', () => {
    setEnv(BASE_ENV);
    const c = loadConfig();
    expect(c.host).toBe('127.0.0.1');
    expect(c.port).toBe(3000);
    expect(c.bcryptCost).toBe(12);
    expect(c.corsEnabled).toBe(false);
    expect(c.jwtExpiresIn).toBe('7d');
    expect(c.apiVersion).toBe('v1');
  });

  // PORT doit être un nombre — 'abc' ne peut pas être parsé, on attend une erreur claire
  it('throws for PORT that is not a number', () => {
    setEnv({ ...BASE_ENV, PORT: 'abc' });
    expect(() => loadConfig()).toThrow(/PORT/);
  });

  // Même chose pour BCRYPT_COST : si c'est pas un entier valide, on rejette tout de suite
  it('throws for BCRYPT_COST that is not a number', () => {
    setEnv({ ...BASE_ENV, BCRYPT_COST: 'abc' });
    expect(() => loadConfig()).toThrow(/BCRYPT_COST/);
  });

  // Un coût de 3 est trop faible pour bcrypt — en dessous de 4, le hash serait trivial à casser
  it('throws for BCRYPT_COST too low (< 4)', () => {
    setEnv({ ...BASE_ENV, BCRYPT_COST: '3' });
    expect(() => loadConfig()).toThrow(/BCRYPT_COST/);
  });

  // Une taille max d'upload à 0 n'a pas de sens — on s'assure que la validation bloque ça
  it('throws for UPLOAD_MAX_SIZE <= 0', () => {
    setEnv({ ...BASE_ENV, UPLOAD_MAX_SIZE: '0' });
    expect(() => loadConfig()).toThrow(/UPLOAD_MAX_SIZE/);
  });

  // CORS_ENABLED n'accepte que 'true' ou 'false' en toutes lettres — 'yes' doit être refusé
  it('throws for CORS_ENABLED not true/false', () => {
    setEnv({ ...BASE_ENV, CORS_ENABLED: 'yes' });
    expect(() => loadConfig()).toThrow(/CORS_ENABLED/);
  });

  // 'false' est une valeur légale pour CORS_ENABLED, même si c'est la valeur par défaut
  it('accepts CORS_ENABLED=false', () => {
    setEnv({ ...BASE_ENV, CORS_ENABLED: 'false' });
    const c = loadConfig();
    expect(c.corsEnabled).toBe(false);
  });

  // Sans UPLOAD_ALLOWED_TYPES, le framework doit quand même avoir une liste par défaut utilisable
  it('uses UPLOAD_ALLOWED_TYPES default when absent', () => {
    setEnv(BASE_ENV);
    const c = loadConfig();
    expect(c.uploadAllowedTypes).toContain('image/jpeg');
  });
});
