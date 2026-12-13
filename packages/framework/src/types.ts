import type { IncomingMessage, ServerResponse } from 'node:http';

// ─── Configuration globale du framework ───

/**
 * Tout ce dont le framework a besoin pour démarrer : serveur, base de données,
 * sécurité, CORS, uploads et rate limiting. Chargé une seule fois au boot
 * depuis les variables d'environnement via `loadConfig`.
 */
export interface Config {
  host: string;
  port: number;
  database: string;
  jwtSecret: string;
  /** Durée de vie des tokens, ex. "7d", "2h". Format accepté par jsonwebtoken. */
  jwtExpiresIn: string;
  /** Facteur de coût bcrypt — plus élevé = plus lent = plus sûr, mais ça se paye à l'enregistrement. */
  bcryptCost: number;
  corsEnabled: boolean;
  /** Liste des origines autorisées. Vide = aucune origine n'est whitelistée côté CORS. */
  corsOrigins: string[];
  uploadDir: string;
  /** Taille maximale en octets. Par défaut 10 Mo dans loadConfig. */
  uploadMaxSize: number;
  uploadAllowedTypes: string[];
  /** Headers de sécurité injectés sur chaque réponse (CSP, X-Frame-Options, etc.). */
  securityHeaders: Record<string, string>;
  rateLimit: { max: number; windowMs: number };
  apiVersion: string;
}

// ─── Primitives métier ───

/**
 * Représentation minimale de l'utilisateur authentifié, attachée au contexte
 * après validation du JWT. On ne stocke que ce qu'on vérifie partout : id et rôle.
 */
export interface User {
  id: string;
  role: string;
}

/** Métadonnées de la route matchée — utile pour les logs et l'audit. */
export interface RouteInfo {
  name: string;
  version: string;
}

// ─── Contexte de requête ───

/**
 * Objet central transmis à chaque middleware et contrôleur.
 * C'est l'unique source de vérité pour tout ce qui touche à une requête :
 * on évite de passer les objets Node bruts en argument partout.
 */
export interface Context {
  /** Requête Node brute — utile pour accéder aux headers bas niveau ou au stream. */
  request: IncomingMessage;
  response: ServerResponse;
  /** Segments dynamiques de l'URL, ex. { id: "42" } pour /users/:id. */
  params: Record<string, string>;
  /** Query string parsée — préférable à parser soi-même depuis request.url. */
  query: URLSearchParams;
  /** Body désérialisé par le kernel avant d'arriver ici. `unknown` car on valide plus loin. */
  body: unknown;
  /** Absent si la route est publique ou si le token est invalide. */
  user: User | undefined;
  /** Absent avant que le routeur n'ait matché la requête. */
  route: RouteInfo | undefined;
  ip: string;
}

// ─── Contrat de réponse ───

/**
 * Union discriminée sur `format` pour forcer la cohérence entre le type de body
 * et l'encodage. JSON est le défaut implicite ; `empty` évite d'envoyer un body
 * inutile sur les 204/304.
 */
export type FrameworkResponse =
  | { status: number; headers?: Record<string, string>; body?: unknown; format?: 'json' }
  | { status: number; headers?: Record<string, string>; body: string; format: 'text' | 'html' | 'xml' }
  | { status: number; headers?: Record<string, string>; format: 'empty' };

// ─── Types fonctionnels ───

/** Fonction de traitement finale d'une route. Doit toujours retourner une réponse. */
export type Controller = (ctx: Context) => Promise<FrameworkResponse> | FrameworkResponse;

/** Appelée par un middleware pour passer la main au suivant dans la chaîne. */
export type Next = () => Promise<void>;

/**
 * Bloc de logique intercalé avant/après un contrôleur.
 * La convention : on appelle `next()` pour continuer, on ne l'appelle pas pour court-circuiter.
 */
export type Middleware = (ctx: Context, next: Next) => Promise<void>;
