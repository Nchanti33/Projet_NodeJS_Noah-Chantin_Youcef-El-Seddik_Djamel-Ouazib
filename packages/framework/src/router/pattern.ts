// ─── Types de segments ───────────────────────────────────────────────────────
//
// Un pattern comme "/users/{id}/files/{name*}" est découpé en segments
// typés. On préfère une union discriminée plutôt qu'un objet générique avec
// des champs optionnels : le compilateur nous force à traiter chaque cas.

export type Segment =
  | { type: 'literal'; value: string }   // segment fixe, ex: "users"
  | { type: 'param'; name: string }       // paramètre simple, ex: {id}
  | { type: 'param-ext'; name: string; ext: string } // param avec extension forcée, ex: {file}.json
  | { type: 'wildcard'; name: string };   // capture tout ce qui reste, ex: {rest*}

/** Résultat de la compilation d'un pattern d'URL. */
export interface CompiledPattern {
  segments: Segment[];
  /** Vrai si le pattern ne contient aucun segment dynamique — sert à prioriser la recherche. */
  isStatic: boolean;
  raw: string;
}

// ─── Compilation ─────────────────────────────────────────────────────────────

/**
 * Transforme un pattern textuel (ex: "/api/users/{id}") en une structure
 * exploitable. L'appel est fait une seule fois à l'enregistrement de la route,
 * pas à chaque requête — donc on peut se permettre d'être exhaustif ici.
 */
export function compilePattern(pattern: string): CompiledPattern {
  const parts = pattern.split('/').filter(Boolean);
  const segments: Segment[] = [];
  let isStatic = true;

  for (const part of parts) {
    // {rest*} — le wildcard doit être le dernier segment utile du pattern
    if (part.startsWith('{') && part.endsWith('*}')) {
      const name = part.slice(1, -2);
      if (!name) throw new Error(`Invalid wildcard segment in pattern: ${pattern}`);
      segments.push({ type: 'wildcard', name });
      isStatic = false;
    } else {
      // {file}.json — paramètre suivi d'une extension littérale
      const extMatch = /^\{([^}]+)\}(\.[a-zA-Z0-9]+)$/.exec(part);
      if (extMatch) {
        const name = extMatch[1];
        const ext = extMatch[2];
        /* v8 ignore next */
        if (!name) throw new Error(`Invalid param-ext segment in pattern: ${pattern}`);
        segments.push({ type: 'param-ext', name, ext });
        isStatic = false;
      } else if (part.startsWith('{') && part.endsWith('}')) {
        // {id} — paramètre simple, un seul segment de chemin
        const name = part.slice(1, -1);
        if (!name) throw new Error(`Empty param name in pattern: ${pattern}`);
        segments.push({ type: 'param', name });
        isStatic = false;
      } else {
        segments.push({ type: 'literal', value: part });
      }
    }
  }

  return { segments, isStatic, raw: pattern };
}

// ─── Matching ─────────────────────────────────────────────────────────────────

/**
 * Tente de faire correspondre un chemin (déjà découpé en parts) contre un
 * pattern compilé. Retourne les paramètres extraits en cas de succès, ou
 * `null` si ça ne colle pas.
 *
 * Les valeurs sont décodées (decodeURIComponent) ici pour que le reste du
 * framework n'ait jamais à le faire lui-même.
 */
export function matchPattern(
  compiled: CompiledPattern,
  pathParts: string[],
): Record<string, string> | null {
  const { segments } = compiled;
  const params: Record<string, string> = {};
  let si = 0; // index dans les segments du pattern
  let pi = 0; // index dans les parts du chemin

  while (si < segments.length) {
    const seg = segments[si];

    if (seg.type === 'wildcard') {
      // Avale tout ce qui reste — même une chaîne vide si l'URL s'arrête là
      const rest = pathParts.slice(pi).map(decodeURIComponent).join('/');
      params[seg.name] = rest;
      si++;
      pi = pathParts.length;
      break;
    }

    // Le pattern attend encore un segment mais l'URL est finie
    if (pi >= pathParts.length) return null;

    const part = pathParts[pi];

    if (seg.type === 'literal') {
      if (part !== seg.value) return null;
    } else if (seg.type === 'param') {
      /* v8 ignore next */
      if (!part) return null;
      params[seg.name] = decodeURIComponent(part);
    } else if (seg.type === 'param-ext') {
      // Le segment doit se terminer par l'extension définie dans le pattern
      if (!part.endsWith(seg.ext)) return null;
      const value = part.slice(0, -seg.ext.length);
      if (!value) return null; // ex: ".json" sans nom avant — invalide
      params[seg.name] = decodeURIComponent(value);
    }

    si++;
    pi++;
  }

  // S'il reste des segments dans l'URL non consommés, c'est un non-match
  if (pi !== pathParts.length) return null;

  return params;
}

// ─── Génération d'URL ─────────────────────────────────────────────────────────

/**
 * Reconstruit une URL à partir d'un pattern compilé et d'un dictionnaire de
 * valeurs. Utile pour les redirections ou la génération de liens sans avoir
 * à bricoler des chaînes à la main.
 *
 * Lance une erreur si un paramètre requis est absent — mieux vaut planter tôt
 * que de produire une URL silencieusement incorrecte.
 */
export function generateUrl(
  compiled: CompiledPattern,
  values: Record<string, string>,
): string {
  const parts: string[] = [];

  for (const seg of compiled.segments) {
    if (seg.type === 'literal') {
      parts.push(seg.value);
    } else if (seg.type === 'param') {
      const val = values[seg.name];
      if (val === undefined) {
        throw new Error(`Missing parameter "${seg.name}" for pattern "${compiled.raw}"`);
      }
      parts.push(encodeURIComponent(val));
    } else if (seg.type === 'param-ext') {
      const val = values[seg.name];
      if (val === undefined) {
        throw new Error(`Missing parameter "${seg.name}" for pattern "${compiled.raw}"`);
      }
      // On encode uniquement le nom, pas l'extension — elle fait partie de l'URL littérale
      parts.push(encodeURIComponent(val) + seg.ext);
    } else if (seg.type === 'wildcard') {
      const val = values[seg.name];
      if (val === undefined) {
        throw new Error(`Missing parameter "${seg.name}" for pattern "${compiled.raw}"`);
      }
      // Le wildcard est inséré brut : c'est à l'appelant de pré-encoder si besoin
      parts.push(val);
    }
  }

  return '/' + parts.join('/');
}
