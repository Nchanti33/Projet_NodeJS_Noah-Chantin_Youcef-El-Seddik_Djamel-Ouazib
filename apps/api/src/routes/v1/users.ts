// ─── Routes utilisateurs (v1) ─────────────────────────────────────────────────
// Mise à jour du profil et upload d'avatar. On a besoin de la config (uploadDir,
// uploadMaxSize, uploadAllowedTypes) donc on passe par une factory function.
// Le logout est stateless (JWT) — rien à faire côté serveur, donc un simple
// controller exporté directement suffit sans factory.

import {
  schema, v, isFrameworkResponse,
  QueryBuilder, update,
  handleUpload,
} from '@nodejs-platform/framework';
import type { Controller } from '@nodejs-platform/framework';
import type { Config } from '@nodejs-platform/framework';

// ─── Type DB ──────────────────────────────────────────────────────────────────

type User = {
  id: string;
  email: string;
  username: string;
  display_name: string | null;
  avatar_path: string | null;
  role: string;
  created_at: string;
};

// Colonnes renvoyées au client — le hash du mot de passe ne doit jamais quitter le serveur
const PUBLIC_COLS = ['id', 'email', 'username', 'display_name', 'avatar_path', 'role', 'created_at'] as const;

// ─── Schéma de validation ─────────────────────────────────────────────────────

// Les deux champs sont optionnels — on accepte un body partiel.
// Un body vide passera la validation : on renverra juste le profil inchangé.
const updateProfileSchema = schema({
  // Même règle de format que pour le username à l'inscription — alphanumérique + tirets/underscores
  username: v.string({ minLen: 2, maxLen: 50, regex: /^[a-zA-Z0-9_-]+$/, optional: true }),
  display_name: v.string({ minLen: 1, maxLen: 100, optional: true }),
});

// ─── Controllers (factory) ────────────────────────────────────────────────────

/**
 * Factory qui instancie les controllers users en capturant la config.
 * Nécessaire pour uploadDir, uploadMaxSize et uploadAllowedTypes qu'on
 * ne connaît qu'au démarrage de l'application, pas au chargement du module.
 */
export function makeUserRoutes(config: Config) {
  /**
   * Met à jour le profil de l'utilisateur connecté.
   * Accepte username et/ou display_name — les deux sont optionnels.
   * L'ID vient toujours du token JWT (ctx.user!.id), jamais du body.
   */
  const updateProfile: Controller = async (ctx) => {
    const result = updateProfileSchema.validateOrFail(ctx.body);
    if (isFrameworkResponse(result)) return result;
    const changes = result.data as { username?: string; display_name?: string };

    // Body vide ou ne contenant que des champs inconnus — rien à changer
    if (Object.keys(changes).length === 0) {
      const user = await QueryBuilder.from<User>('users')
        .select('id', 'email', 'username', 'display_name', 'avatar_path', 'role', 'created_at')
        .where('id = ?', ctx.user!.id)
        .fetchOne();
      if (!user) return { status: 404, body: { error: 'User not found', code: 'NOT_FOUND' } };
      return { status: 200, body: user };
    }

    // Si le username change, on vérifie qu'il n'est pas déjà pris par quelqu'un d'autre.
    // Message volontairement vague — pas question de confirmer l'existence d'un compte.
    if (changes.username !== undefined) {
      const taken = await QueryBuilder.from<{ id: string }>('users')
        .select('id')
        .where('username = ? AND id != ?', changes.username, ctx.user!.id)
        .fetchOne();
      if (taken) {
        return { status: 409, body: { error: 'Username already taken', code: 'CONFLICT' } };
      }
    }

    // On relit après update avec SELECT explicite pour ne pas retourner le hash
    await update<User>(
      'users',
      { ...changes, updated_at: new Date().toISOString() },
      { id: ctx.user!.id },
    );

    const updated = await QueryBuilder.from<User>('users')
      .select(...PUBLIC_COLS)
      .where('id = ?', ctx.user!.id)
      .fetchOne();

    return { status: 200, body: updated };
  };

  /**
   * Upload l'avatar de l'utilisateur connecté.
   * Le fichier est streamé vers le disque via handleUpload — jamais chargé en mémoire.
   * On écrase l'ancienne référence dans la DB sans supprimer l'ancien fichier du disque
   * (un job de nettoyage pourrait s'en charger plus tard si le stockage devient un souci).
   */
  const uploadAvatar: Controller = async (ctx) => {
    try {
      const upload = await handleUpload(ctx.request, {
        uploadDir: config.uploadDir,
        maxSize: config.uploadMaxSize,
        allowedTypes: config.uploadAllowedTypes,
      });

      await update('users', { avatar_path: upload.filename }, { id: ctx.user!.id });

      return { status: 200, body: { avatar_path: upload.filename } };
    } catch (err) {
      const e = err as { code?: string; message?: string };
      if (e.code === 'FILE_TOO_LARGE')   return { status: 413, body: { error: e.message, code: e.code } };
      if (e.code === 'INVALID_FILE_TYPE') return { status: 415, body: { error: e.message, code: e.code } };
      throw err;  // erreur inattendue — le kernel la transformera en 500
    }
  };

  return { updateProfile, uploadAvatar };
}

// ─── Logout ───────────────────────────────────────────────────────────────────

/**
 * Logout stateless — les JWT n'ont pas d'état côté serveur.
 * On se contente de confirmer au client que la déconnexion est "prise en compte".
 * C'est au client de supprimer le token de son storage.
 * Pas besoin de config → export direct, pas de factory.
 */
export const logout: Controller = async () => {
  return { status: 200, body: { message: 'Logged out' } };
};
