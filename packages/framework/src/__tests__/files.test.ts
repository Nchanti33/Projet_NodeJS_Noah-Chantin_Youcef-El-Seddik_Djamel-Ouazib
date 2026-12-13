// Tests pour resolveInside — on vérifie que la fonction empêche bien toute
// tentative de sortir du répertoire autorisé, que ce soit via "../..", un chemin
// absolu ou des combinaisons plus tordues. C'est la brique de sécurité de base
// pour tout ce qui touche aux fichiers uploadés.

import { describe, it, expect } from 'vitest';
import { resolveInside, UploadError } from '../files/index.ts';
import { resolve } from 'node:path';

// ─── resolveInside ───────────────────────────────────────────────────────────

describe('resolveInside', () => {
  const baseDir = '/uploads';

  // Cas nominal : un nom de fichier simple doit être résolu proprement
  it('resolves a simple filename', () => {
    const result = resolveInside(baseDir, 'abc123.jpg');
    expect(result).toBe(resolve(baseDir, 'abc123.jpg'));
  });

  // Attaque classique par traversal — on remonte deux niveaux pour atteindre /etc/passwd
  it('throws on path traversal via ../..', () => {
    expect(() => resolveInside(baseDir, '../../etc/passwd')).toThrow(UploadError);
  });

  // Variante avec un chemin absolu directement dans le nom de fichier
  it('throws on path traversal via absolute path in filename', () => {
    expect(() => resolveInside(baseDir, '/etc/passwd')).toThrow(UploadError);
  });

  // Traversal caché dans un sous-dossier — plus subtil mais tout aussi dangereux
  it('throws on subdirectory traversal', () => {
    expect(() => resolveInside(baseDir, 'subdir/../../../etc/passwd')).toThrow(UploadError);
  });

  // On s'assure qu'un fichier avec extension passe sans problème
  it('allows filename with extension', () => {
    const result = resolveInside(baseDir, 'abc123def456.webp');
    expect(result).toContain('abc123def456.webp');
  });
});
