// Tests du module de sécurité : JWT, hachage de mots de passe et extraction du Bearer token.
// On couvre les cas nominaux mais surtout les cas d'échec — c'est là que les bugs de sécu
// se cachent en général. Les tests bcrypt tournent avec un coût de 4 pour rester rapides
// en CI sans sacrifier la couverture fonctionnelle.

import { describe, it, expect } from 'vitest';
import { signToken, verifyToken, hashPassword, comparePassword, extractBearerToken } from '../security/index.ts';

const SECRET = 'a-very-long-jwt-secret-key-for-testing-purposes-32chars';

// ─── Génération et vérification de tokens JWT ───

describe('signToken / verifyToken', () => {
  // Cas de base : on signe un token et on le vérifie avec le même secret — le payload doit ressortir intact
  it('signs and verifies a token', () => {
    const token = signToken({ sub: 'user-123', role: 'user' }, SECRET, '1h');
    const payload = verifyToken(token, SECRET);
    expect(payload.sub).toBe('user-123');
    expect(payload.role).toBe('user');
  });

  // Un token complètement bidon doit lever une exception — pas question de laisser passer ça
  it('throws for invalid token', () => {
    expect(() => verifyToken('invalid.token.here', SECRET)).toThrow();
  });

  // Même token valide mais vérifié avec le mauvais secret : doit échouer aussi
  it('throws for wrong secret', () => {
    const token = signToken({ sub: 'user-123' }, SECRET, '1h');
    expect(() => verifyToken(token, 'wrong-secret')).toThrow();
  });
});

// ─── Hachage et comparaison de mots de passe ───

describe('hashPassword / comparePassword', () => {
  // On hache un mot de passe et on s'assure que le hash est différent, puis qu'il est vérifiable
  it('hashes and validates a password', async () => {
    const hash = await hashPassword('my-password', 4);
    expect(hash).not.toBe('my-password');
    expect(await comparePassword('my-password', hash)).toBe(true);
  });

  // Un mauvais mot de passe ne doit jamais matcher un hash qui ne lui appartient pas
  it('rejects wrong password', async () => {
    const hash = await hashPassword('correct', 4);
    expect(await comparePassword('wrong', hash)).toBe(false);
  });
});

// ─── Extraction du Bearer token depuis le header Authorization ───

describe('extractBearerToken', () => {
  // Header bien formé avec le préfixe "Bearer " — on extrait juste la partie token
  it('extracts token from valid header', () => {
    expect(extractBearerToken('Bearer my.jwt.token')).toBe('my.jwt.token');
  });

  // Pas de header du tout (undefined) — on retourne null proprement sans planter
  it('returns null for missing header', () => {
    expect(extractBearerToken(undefined)).toBeNull();
  });

  // Un header Basic Auth n'est pas un Bearer — on ne doit pas tenter de l'interpréter
  it('returns null for non-bearer header', () => {
    expect(extractBearerToken('Basic abc123')).toBeNull();
  });

  // Un tableau à la place d'une string : cas bizarre mais ça peut arriver avec certains parsers HTTP
  it('returns null for array header', () => {
    expect(extractBearerToken(['Bearer token'])).toBeNull();
  });

  // "Bearer " suivi de rien — le token est vide, c'est invalide
  it('returns null for empty bearer', () => {
    expect(extractBearerToken('Bearer ')).toBeNull();
  });
});
