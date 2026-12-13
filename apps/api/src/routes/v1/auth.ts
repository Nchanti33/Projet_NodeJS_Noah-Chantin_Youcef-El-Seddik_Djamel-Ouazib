// ─── Routes d'authentification (v1) ──────────────────────────────────────────
// Register, login et profil. On utilise une factory function plutôt que des
// exports directs parce que les controllers ont besoin de la config (jwtSecret,
// bcryptCost…) qui n'est connue qu'au démarrage, pas au chargement du module.

import {
  schema, v, isFrameworkResponse,
  hashPassword, comparePassword, signToken,
  QueryBuilder, insert,
} from '@nodejs-platform/framework';
import type { Controller } from '@nodejs-platform/framework';
import type { Config } from '@nodejs-platform/framework';

// ─── Schémas de validation ────────────────────────────────────────────────────

// Regex email minimaliste — on vérifie surtout la présence du @ et du domaine,
// pas la validité complète RFC 5321 qui serait inutilement complexe ici
const registerSchema = schema({
  email: v.string({ minLen: 3, maxLen: 254, regex: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ }),
  // Usernames alphanumériques + tirets/underscores — pas d'espaces ni de caractères spéciaux
  username: v.string({ minLen: 2, maxLen: 50, regex: /^[a-zA-Z0-9_-]+$/ }),
  password: v.string({ minLen: 8, maxLen: 128 }),
});

// Pour le login, on valide uniquement la présence — le message d'erreur détaillé
// serait une fuite d'information (indiquer si c'est l'email ou le mdp qui est faux)
const loginSchema = schema({
  email: v.string({ minLen: 1 }),
  password: v.string({ minLen: 1 }),
});

// ─── Controllers ─────────────────────────────────────────────────────────────

/**
 * Factory qui instancie les trois controllers d'auth en capturant la config.
 * Retourne un objet plutôt que des exports séparés pour garder jwtSecret
 * et bcryptCost dans la closure sans les passer en paramètre à chaque appel.
 */
export function makeAuthRoutes(config: Config) {
  /**
   * Crée un nouveau compte. On vérifie l'unicité de l'email ET du username
   * en une seule requête pour limiter les allers-retours DB.
   * En cas de conflit, on renvoie un message volontairement vague — pas question
   * d'indiquer si c'est l'email ou le username qui est déjà pris.
   */
  const register: Controller = async (ctx) => {
    const result = registerSchema.validateOrFail(ctx.body);
    if (isFrameworkResponse(result)) return result;
    const { email, username, password } = result.data;

    // Une seule requête pour les deux cas de doublon
    const existing = await QueryBuilder.from<{ id: string }>('users')
      .where('email = ? OR username = ?', email, username)
      .fetchOne();

    if (existing) {
      // Message générique volontaire — on ne dit pas lequel des deux est pris
      return { status: 400, body: { error: 'Registration failed', code: 'BAD_REQUEST' } };
    }

    const hashed = await hashPassword(password, config.bcryptCost);
    const user = await insert<{ id: string; email: string; username: string; role: string }>('users', {
      email,
      username,
      password: hashed,
    });

    // On signe et retourne le token directement — l'utilisateur est connecté dès l'inscription
    const token = signToken(
      { sub: user.id, role: user.role },
      config.jwtSecret,
      config.jwtExpiresIn,
    );

    return {
      status: 201,
      body: { token, user: { id: user.id, email: user.email, username: user.username, role: user.role } },
    };
  };

  /**
   * Authentifie un utilisateur par email + mot de passe.
   * Protection timing-safe : on hash toujours un mot de passe (réel ou factice)
   * pour que la durée de réponse soit identique que l'utilisateur existe ou non.
   * Sans ça, un attaquant peut énumérer les emails valides par différence de temps.
   */
  const login: Controller = async (ctx) => {
    const result = loginSchema.validateOrFail(ctx.body);
    if (isFrameworkResponse(result)) return result;
    const { email, password } = result.data;

    const user = await QueryBuilder.from<{ id: string; email: string; username: string; role: string; password: string }>('users')
      .where('email = ?', email)
      .fetchOne();

    // Hash invalide utilisé quand l'utilisateur n'existe pas — même durée de traitement
    const dummyHash = '$2a$12$invalidhashusedfortimingprotectiononly000000000000000000';
    const valid = await comparePassword(password, user ? user.password : dummyHash);
    if (!user || !valid) {
      // Message unique quel que soit le cas — pas de fuite "email inconnu" vs "mauvais mdp"
      return { status: 401, body: { error: 'Invalid credentials', code: 'UNAUTHORIZED' } };
    }

    const token = signToken(
      { sub: user.id, role: user.role },
      config.jwtSecret,
      config.jwtExpiresIn,
    );

    return {
      status: 200,
      body: { token, user: { id: user.id, email: user.email, username: user.username, role: user.role } },
    };
  };

  /**
   * Retourne le profil de l'utilisateur actuellement connecté.
   * ctx.user est garanti non-null ici car requireAuth est branché sur cette route.
   */
  const me: Controller = async (ctx) => {
    const user = await QueryBuilder.from<{ id: string; email: string; username: string; role: string; created_at: string }>('users')
      .select('id', 'email', 'username', 'role', 'created_at')
      .where('id = ?', ctx.user!.id)
      .fetchOne();

    // Peu probable (suppression de compte entre l'émission du token et la requête)
    // mais on gère quand même pour rester cohérent
    if (!user) return { status: 404, body: { error: 'User not found', code: 'NOT_FOUND' } };
    return { status: 200, body: user };
  };

  return { register, login, me };
}
