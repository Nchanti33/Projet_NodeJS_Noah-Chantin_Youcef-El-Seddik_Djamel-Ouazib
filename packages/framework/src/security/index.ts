import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';

// ─── Tokens JWT ───

/**
 * Payload minimal attendu dans tous les tokens de l'application.
 * `sub` est la convention JWT standard pour l'identifiant du sujet (l'userId ici).
 * L'index signature permet d'embarquer des claims supplémentaires (rôle, tenant, etc.)
 * sans casser le typage.
 */
export interface TokenPayload {
  sub: string;
  [key: string]: unknown;
}

/**
 * Génère un token signé. `expiresIn` suit le format de jsonwebtoken : "7d", "2h", "30m"…
 * On cast en `SignOptions` car le type de la lib n'accepte pas directement `{ expiresIn: string }`.
 */
export function signToken(payload: TokenPayload, secret: string, expiresIn: string): string {
  return jwt.sign(payload, secret, { expiresIn } as jwt.SignOptions);
}

/**
 * Vérifie la signature et l'expiration d'un token, puis retourne son payload.
 * Lance une erreur si le token est invalide, expiré ou malformé — à intercepter
 * dans le middleware d'auth pour renvoyer un 401 propre.
 */
export function verifyToken(token: string, secret: string): TokenPayload {
  const decoded = jwt.verify(token, secret);
  // jwt.verify peut retourner une string si le payload est un JWT "compact" non-objet —
  // on s'assure qu'on a bien un objet avec `sub` avant de caster.
  if (typeof decoded !== 'object' || decoded === null || !('sub' in decoded)) {
    throw new Error('Invalid token payload');
  }
  return decoded as TokenPayload;
}

// ─── Mots de passe ───

/**
 * Hache un mot de passe avec bcrypt. `cost` correspond au `bcryptCost` de la config —
 * on le passe explicitement plutôt que de lire la config ici pour garder cette
 * fonction testable sans setup d'environnement.
 */
export async function hashPassword(plain: string, cost: number): Promise<string> {
  return bcrypt.hash(plain, cost);
}

/**
 * Compare un mot de passe en clair à son hash stocké.
 * bcrypt gère lui-même l'extraction du sel depuis le hash — pas besoin de le stocker séparément.
 */
export async function comparePassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

// ─── Extraction du token depuis les headers ───

/**
 * Extrait le token brut depuis le header `Authorization: Bearer <token>`.
 * Retourne `null` si le header est absent, multi-valué (cas inhabituel en HTTP/1.1)
 * ou ne commence pas par "Bearer ".
 *
 * On retourne null plutôt que de lancer une erreur : c'est au middleware d'auth
 * de décider si l'absence de token est une erreur ou juste une route publique.
 */
export function extractBearerToken(authHeader: string | string[] | undefined): string | null {
  if (!authHeader || Array.isArray(authHeader)) return null;
  if (!authHeader.startsWith('Bearer ')) return null;
  // slice(7) retire le préfixe "Bearer " — on retourne null plutôt qu'une string vide.
  return authHeader.slice(7) || null;
}
