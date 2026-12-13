import type { Controller, Middleware } from '../types.ts';
import { compilePattern, matchPattern, generateUrl } from './pattern.ts';
import type { CompiledPattern } from './pattern.ts';

// ─── Structures de données ────────────────────────────────────────────────────

/** Une route telle qu'elle est stockée après enregistrement. */
export interface RouteEntry {
  method: string;
  pattern: CompiledPattern;
  controller: Controller;
  middlewares: Middleware[];
  name: string;   // vide tant que .name() n'a pas été appelé
  version: string;
}

/** Ce que retourne le matching en cas de succès. */
export interface MatchResult {
  entry: RouteEntry;
  params: Record<string, string>;
}

// Trois cas possibles à l'issue d'une recherche de route
type MatchOutcome =
  | { kind: 'match'; entry: RouteEntry; params: Record<string, string> }
  | { kind: 'not-found' }
  | { kind: 'method-not-allowed'; allow: string[] }; // HTTP 405 avec header Allow

// ─── État du registre ─────────────────────────────────────────────────────────
//
// État module-level délibérément — on veut un singleton global pour tout le
// process, sans avoir à passer un objet registre en paramètre partout.
// clearRegistry() permet de repartir de zéro entre les tests.

let routes: RouteEntry[] = [];
const namedRoutes = new Map<string, RouteEntry>();

// ─── Mutation du registre ─────────────────────────────────────────────────────

/** Ajoute une route à la liste. L'ordre d'insertion compte pour la priorité statique/dynamique. */
export function addRoute(entry: RouteEntry): void {
  routes.push(entry);
}

/**
 * Associe un nom lisible à une route pour pouvoir reconstruire son URL plus
 * tard. Les doublons sont rejetés — un nom ambigu causerait des bugs discrets.
 */
export function registerName(name: string, entry: RouteEntry): void {
  if (namedRoutes.has(name)) {
    throw new Error(`Duplicate route name: "${name}"`);
  }
  namedRoutes.set(name, entry);
  entry.name = name;
}

/** Remet le registre à zéro — indispensable entre les suites de tests pour éviter les interférences. */
export function clearRegistry(): void {
  routes = [];
  namedRoutes.clear();
}

// ─── Résolution de route ──────────────────────────────────────────────────────

/**
 * Cherche la route correspondant à une méthode HTTP et un chemin donnés.
 *
 * Stratégie : les routes statiques sont testées en premier. Si l'URL
 * correspond à une route statique mais avec la mauvaise méthode, on renvoie
 * directement 405 sans aller voir les routes dynamiques — c'est le comportement
 * attendu par la spec HTTP et ça évite des faux positifs.
 */
export function matchRoute(method: string, pathname: string): MatchOutcome {
  const pathParts = pathname.split('/').filter(Boolean);

  // Passe 1 — routes statiques (aucun paramètre dynamique)
  const staticMatches: RouteEntry[] = [];
  for (const entry of routes) {
    if (!entry.pattern.isStatic) continue;
    const params = matchPattern(entry.pattern, pathParts);
    if (params === null) continue;
    if (entry.method === method) return { kind: 'match', entry, params };
    // L'URL correspond mais pas la méthode — on mémorise pour le 405
    staticMatches.push(entry);
  }

  if (staticMatches.length > 0) {
    const allow = [...new Set(staticMatches.map((e) => e.method))];
    return { kind: 'method-not-allowed', allow };
  }

  // Passe 2 — routes dynamiques (params, wildcards…)
  const dynamicMatches: RouteEntry[] = [];
  for (const entry of routes) {
    if (entry.pattern.isStatic) continue;
    const params = matchPattern(entry.pattern, pathParts);
    if (params === null) continue;
    if (entry.method === method) return { kind: 'match', entry, params };
    dynamicMatches.push(entry);
  }

  if (dynamicMatches.length > 0) {
    const allow = [...new Set(dynamicMatches.map((e) => e.method))];
    return { kind: 'method-not-allowed', allow };
  }

  return { kind: 'not-found' };
}

// ─── Utilitaires ──────────────────────────────────────────────────────────────

/**
 * Reconstruit l'URL d'une route à partir de son nom symbolique et des valeurs
 * de paramètres. Pratique pour les redirections sans coder les chemins en dur.
 */
export function urlForName(name: string, values: Record<string, string> = {}): string {
  const entry = namedRoutes.get(name);
  if (!entry) throw new Error(`Unknown route name: "${name}"`);
  const path = generateUrl(entry.pattern, values);
  return path;
}

/**
 * Compile un chemin complet en pattern. Le "/" par défaut évite de stocker
 * une chaîne vide si le préfixe de groupe absorbe tout le chemin.
 */
export function buildCompiledPattern(fullPath: string): CompiledPattern {
  return compilePattern(fullPath || '/');
}
