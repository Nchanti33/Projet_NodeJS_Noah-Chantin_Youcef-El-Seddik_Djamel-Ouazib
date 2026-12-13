// Tests du module de validation de schémas.
// On vérifie que le validator fait bien son boulot : types, contraintes, champs optionnels,
// objets imbriqués, tableaux, et le comportement de validateOrFail qui renvoie directement
// une FrameworkResponse 422 en cas d'erreur. L'idée c'est de couvrir tous les cas
// limites avant que ça parte en prod.

import { describe, it, expect } from 'vitest';
import { schema, v, isFrameworkResponse } from '../validator/index.ts';

// ─── Validation de schéma de base ───

describe('schema validation', () => {
  const userSchema = schema({
    email: v.string({ minLen: 3, maxLen: 254, regex: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ }),
    age: v.int({ min: 0, max: 150 }),
    score: v.decimal({ min: 0, optional: true }),
    active: v.boolean(),
    role: v.enum(['admin', 'user'] as const),
  });

  // Cas nominal : tout est valide, on s'assure que les données ressortent correctement
  it('validates a valid input', () => {
    const result = userSchema.validate({
      email: 'test@example.com',
      age: 25,
      active: true,
      role: 'user',
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.email).toBe('test@example.com');
      expect(result.data.age).toBe(25);
      expect(result.data.active).toBe(true);
      expect(result.data.role).toBe('user');
    }
  });

  // Les clés qui ne font pas partie du schéma doivent être silencieusement supprimées
  it('strips unknown keys', () => {
    const result = userSchema.validate({
      email: 'test@example.com',
      age: 25,
      active: true,
      role: 'user',
      unknownField: 'should be stripped',
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect('unknownField' in result.data).toBe(false);
    }
  });

  // Si des champs obligatoires manquent, on attend des erreurs pour chacun d'eux
  it('returns errors for missing required fields', () => {
    const result = userSchema.validate({ email: 'test@example.com' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const fields = result.errors.map((e) => e.field);
      expect(fields).toContain('age');
      expect(fields).toContain('active');
      expect(fields).toContain('role');
    }
  });

  // Une string d'un seul caractère ne passe pas la contrainte minLen: 3
  it('validates string minLen', () => {
    const result = userSchema.validate({ email: 'a', age: 25, active: true, role: 'user' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.field === 'email')).toBe(true);
    }
  });

  // Une chaîne qui ne ressemble pas à un email doit être rejetée par le regex
  it('validates string regex', () => {
    const result = userSchema.validate({ email: 'notanemail', age: 25, active: true, role: 'user' });
    expect(result.ok).toBe(false);
  });

  // Un float ne doit pas passer pour un int — 1.5 c'est pas un entier
  it('validates int type', () => {
    const result = userSchema.validate({ email: 'a@b.c', age: 1.5, active: true, role: 'user' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.field === 'age')).toBe(true);
    }
  });

  // Un âge négatif est hors de la plage autorisée (min: 0)
  it('validates int range', () => {
    const result = userSchema.validate({ email: 'a@b.c', age: -1, active: true, role: 'user' });
    expect(result.ok).toBe(false);
  });

  // 'moderator' ne fait pas partie de l'enum, donc ça doit échouer
  it('validates enum values', () => {
    const result = userSchema.validate({ email: 'a@b.c', age: 20, active: true, role: 'moderator' });
    expect(result.ok).toBe(false);
  });

  // Le champ score est optionnel, l'omettre complètement doit rester valide
  it('allows optional fields to be absent', () => {
    const result = userSchema.validate({ email: 'a@b.c', age: 20, active: true, role: 'user' });
    expect(result.ok).toBe(true);
  });

  // On passe null à la place d'un objet — le validator doit s'en rendre compte proprement
  it('rejects non-object input', () => {
    const result = userSchema.validate(null);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors[0]?.field).toBe('');
    }
  });
});

// ─── Objets imbriqués ───

describe('nested schema', () => {
  const addressSchema = schema({
    street: v.string({ minLen: 1 }),
    city: v.string({ minLen: 1 }),
    coords: v.object({
      lat: v.decimal({ min: -90, max: 90 }),
      lng: v.decimal({ min: -180, max: 180 }),
    }, { optional: true }),
  });

  // Sans coords (champ optionnel), l'adresse de base doit passer sans souci
  it('validates nested objects', () => {
    const result = addressSchema.validate({ street: '1 Main St', city: 'Paris' });
    expect(result.ok).toBe(true);
  });

  // Une latitude de 200 est clairement hors bornes — l'erreur doit pointer coords.lat
  it('validates nested object fields', () => {
    const result = addressSchema.validate({
      street: '1 Main St',
      city: 'Paris',
      coords: { lat: 200, lng: 0 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.field === 'coords.lat')).toBe(true);
    }
  });
});

// ─── Tableaux ───

describe('array schema', () => {
  const listSchema = schema({
    tags: v.array(v.string({ minLen: 1, maxLen: 50 }), { minLen: 1, maxLen: 10 }),
  });

  // Tableau de strings valides, tout dans les clous
  it('validates valid array', () => {
    const result = listSchema.validate({ tags: ['travel', 'food'] });
    expect(result.ok).toBe(true);
  });

  // Les éléments du tableau doivent être des strings, pas des nombres
  it('validates array item type', () => {
    const result = listSchema.validate({ tags: [1, 2, 3] });
    expect(result.ok).toBe(false);
  });

  // Un tableau vide ne respecte pas la contrainte minLen: 1
  it('validates array min length', () => {
    const result = listSchema.validate({ tags: [] });
    expect(result.ok).toBe(false);
  });
});

// ─── validateOrFail ───

describe('validateOrFail', () => {
  const s = schema({ name: v.string({ minLen: 1 }) });

  // Quand tout va bien, on récupère directement les données typées, pas une FrameworkResponse
  it('returns data on success', () => {
    const result = s.validateOrFail({ name: 'Alice' });
    expect(isFrameworkResponse(result)).toBe(false);
    if (!isFrameworkResponse(result)) {
      expect(result.data.name).toBe('Alice');
    }
  });

  // En cas d'échec, validateOrFail doit court-circuiter et renvoyer une réponse 422
  it('returns 422 FrameworkResponse on failure', () => {
    const result = s.validateOrFail({});
    expect(isFrameworkResponse(result)).toBe(true);
    if (isFrameworkResponse(result)) {
      expect(result.status).toBe(422);
    }
  });
});
