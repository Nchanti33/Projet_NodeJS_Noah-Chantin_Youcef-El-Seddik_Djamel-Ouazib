import type { Controller, Middleware } from '../types.ts';
import {
  addRoute,
  registerName,
  clearRegistry,
  matchRoute,
  urlForName,
  buildCompiledPattern,
} from './registry.ts';

export { clearRegistry, matchRoute, urlForName };
export type { MatchResult } from './registry.ts';

// ─── Options de groupe ────────────────────────────────────────────────────────

interface GroupOptions {
  prefix?: string;      // préfixe d'URL ajouté à toutes les routes du groupe
  middlewares?: Middleware[];
  name?: string;        // préfixe de nommage, ex: "admin." pour "admin.users.list"
}

// L'état hérité lors de la construction d'un sous-routeur via group() ou version()
interface RouterState {
  prefix: string;
  middlewares: Middleware[];
  namePrefix: string;
  version: string;
}

// ─── Middlewares globaux ──────────────────────────────────────────────────────
//
// Appliqués à toutes les routes sans exception — typiquement pour le logging,
// la gestion des CORS ou l'authentification de base.

const globalMiddlewares: Middleware[] = [];
let defaultVersion = '';

/** Définit le préfixe de version utilisé quand aucun bloc .version() n'est actif. */
export function setDefaultVersion(version: string): void {
  defaultVersion = version;
}

/** Enregistre un middleware qui sera exécuté sur chaque requête, quelle que soit la route. */
export function useGlobal(middleware: Middleware): void {
  globalMiddlewares.push(middleware);
}

/** Retourne la liste courante des middlewares globaux (lecture seule). */
export function getGlobalMiddlewares(): readonly Middleware[] {
  return globalMiddlewares;
}

/** Vide les middlewares globaux — utile en tests pour repartir d'un état propre. */
export function clearGlobalMiddlewares(): void {
  globalMiddlewares.length = 0;
}

// ─── Enregistrement interne d'une route ──────────────────────────────────────

// Ce handle est retourné par chaque méthode HTTP pour permettre le chaînage
// optionnel .name("mon.nom") juste après la déclaration de la route.
interface RouteHandle {
  name(routeName: string): void;
}

/**
 * Construit l'entrée complète pour une route et l'insère dans le registre.
 * C'est ici que le chemin final est assemblé à partir de la version, du
 * préfixe de groupe et du chemin local — puis normalisé pour supprimer les
 * doubles slashes qui pourraient apparaître aux jonctions.
 */
function registerRouteEntry(
  state: RouterState,
  method: string,
  path: string,
  controller: Controller,
  routeMiddlewares: Middleware[],
): RouteHandle {
  const version = state.version || defaultVersion;

  // Si une version est active, elle préfixe tout le chemin ("/v1/api/users")
  const rawPath = version
    ? `/${version}${state.prefix}${path}`
    : `${state.prefix}${path}`;

  // Les jonctions de préfixes peuvent créer des "//" — on nettoie ici une fois pour toutes
  const normalised = rawPath.replace(/\/+/g, '/') || '/';
  const pattern = buildCompiledPattern(normalised);

  const entry = {
    method,
    pattern,
    controller,
    // L'ordre compte : globaux → groupe → route — cohérent avec l'exécution en oignon
    middlewares: [...globalMiddlewares, ...state.middlewares, ...routeMiddlewares],
    name: '',
    version,
  };

  addRoute(entry);

  return {
    name(routeName: string) {
      // Le préfixe de nommage du groupe est préfixé automatiquement
      const fullName = state.namePrefix + routeName;
      registerName(fullName, entry);
    },
  };
}

// ─── Interface publique du routeur ────────────────────────────────────────────

export interface Router {
  get(path: string, controller: Controller, ...middlewares: Middleware[]): RouteHandle;
  post(path: string, controller: Controller, ...middlewares: Middleware[]): RouteHandle;
  put(path: string, controller: Controller, ...middlewares: Middleware[]): RouteHandle;
  patch(path: string, controller: Controller, ...middlewares: Middleware[]): RouteHandle;
  delete(path: string, controller: Controller, ...middlewares: Middleware[]): RouteHandle;
  group(opts: GroupOptions, fn: (r: Router) => void): void;
  version(v: string | undefined, fn: (r: Router) => void): void;
  url(name: string, params?: Record<string, string>): string;
}

// ─── Création du routeur ──────────────────────────────────────────────────────

/**
 * Fabrique un routeur portant un état interne donné. On utilise une factory
 * récursive plutôt qu'une classe pour que group() et version() puissent
 * produire des instances enfants sans exposer l'état au code utilisateur.
 */
function createRouterWithState(state: RouterState): Router {
  // Petit raccourci interne pour éviter de répéter state à chaque appel
  function add(method: string, path: string, controller: Controller, mw: Middleware[]) {
    return registerRouteEntry(state, method, path, controller, mw);
  }

  return {
    get: (p, c, ...mw) => add('GET', p, c, mw),
    post: (p, c, ...mw) => add('POST', p, c, mw),
    put: (p, c, ...mw) => add('PUT', p, c, mw),
    patch: (p, c, ...mw) => add('PATCH', p, c, mw),
    delete: (p, c, ...mw) => add('DELETE', p, c, mw),

    group(opts, fn) {
      const child: RouterState = {
        // On normalise déjà ici pour éviter d'accumuler des slashes à chaque niveau d'imbrication
        prefix: `${state.prefix}${opts.prefix ?? ''}`.replace(/\/+/g, '/'),
        middlewares: [...state.middlewares, ...(opts.middlewares ?? [])],
        namePrefix: state.namePrefix + (opts.name ?? ''),
        version: state.version, // la version du parent est héritée
      };
      fn(createRouterWithState(child));
    },

    version(v, fn) {
      const ver = v ?? defaultVersion;
      const child: RouterState = {
        ...state,
        version: ver,
        // On ajoute un "." pour que les noms composés soient lisibles : "v1.users.list"
        namePrefix: `${state.namePrefix}${ver}.`,
      };
      fn(createRouterWithState(child));
    },

    url: (name, params) => urlForName(name, params),
  };
}

/**
 * Crée un routeur racine avec un état vierge. C'est le point d'entrée normal
 * pour l'utilisateur du framework.
 */
export function createRouter(): Router {
  return createRouterWithState({
    prefix: '',
    middlewares: [],
    namePrefix: '',
    version: '',
  });
}
