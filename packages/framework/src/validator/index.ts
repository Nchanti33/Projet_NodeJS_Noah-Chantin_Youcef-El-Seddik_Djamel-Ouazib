// ─── Validateur de schéma JSON — typage fort bout en bout ─────────────────
// Le but ici est d'avoir un validateur runtime qui infère aussi le type
// TypeScript statiquement. Pas question de déclarer deux fois la structure
// (une fois en TS, une fois en schéma de validation) — ça diverge toujours.
//
// Exemple d'usage :
//   const bodySchema = schema({ name: v.string({ minLen: 1 }), age: v.int({ min: 0 }) });
//   const result = bodySchema.validate(req.body);
//   if (!result.ok) return { status: 422, body: result.errors };
//   const { name, age } = result.data; // typé correctement

import type { FrameworkResponse } from '../types.ts';

// ─── Définitions des types de champs ──────────────────────────────────────
// Chaque type de champ a ses propres options de validation.
// Le flag `optional` est géré au niveau du type pour que l'inférence TS
// produise `field?: type` au lieu de `field: type` dans l'objet résultat.

type StringSchema  = { type: 'string';  minLen?: number; maxLen?: number; regex?: RegExp; optional?: boolean };
type IntSchema     = { type: 'int';     min?: number;    max?: number;    optional?: boolean };
type DecimalSchema = { type: 'decimal'; min?: number;    max?: number;    optional?: boolean };
type BooleanSchema = { type: 'boolean'; optional?: boolean };
type EnumSchema    = { type: 'enum';    values: readonly string[];         optional?: boolean };
type ArraySchema   = { type: 'array';   items: FieldSchema; minLen?: number; maxLen?: number; optional?: boolean };
type ObjectSchema  = { type: 'object';  fields: SchemaMap;                 optional?: boolean };

type FieldSchema =
  | StringSchema
  | IntSchema
  | DecimalSchema
  | BooleanSchema
  | EnumSchema
  | ArraySchema
  | ObjectSchema;

type SchemaMap = Record<string, FieldSchema>;

// ─── Inférence de type TypeScript depuis le schéma ────────────────────────
// C'est la partie magique : on calcule le type TS correspondant à un champ
// à la compilation, ce qui donne des types précis sans redondance.

type InferField<F extends FieldSchema> =
  F extends StringSchema  ? (F extends { optional: true } ? string | undefined  : string)
  : F extends IntSchema   ? (F extends { optional: true } ? number | undefined  : number)
  : F extends DecimalSchema ? (F extends { optional: true } ? number | undefined : number)
  : F extends BooleanSchema ? (F extends { optional: true } ? boolean | undefined : boolean)
  : F extends EnumSchema  ? (F extends { optional: true } ? F['values'][number] | undefined : F['values'][number])
  : F extends ArraySchema ? (F extends { optional: true } ? Array<InferField<F['items']>> | undefined : Array<InferField<F['items']>>)
  : F extends ObjectSchema ? (F extends { optional: true } ? InferObject<F['fields']> | undefined : InferObject<F['fields']>)
  : never;

// Sépare les champs obligatoires (clés normales) et optionnels (clés avec ?)
// en utilisant les conditional types — les deux sont fusionnés avec &
type InferObject<S extends SchemaMap> = {
  [K in keyof S as S[K] extends { optional: true } ? never : K]: InferField<S[K]>;
} & {
  [K in keyof S as S[K] extends { optional: true } ? K : never]?: InferField<S[K]>;
};

type ValidationError = { field: string; message: string };

// ─── Logique de validation récursive ──────────────────────────────────────

// Valide un champ individuel selon son schéma et retourne la liste d'erreurs.
// Le paramètre `path` permet de construire des messages d'erreur lisibles
// pour les structures imbriquées (ex: "address.city", "tags[0]")
function validateField(value: unknown, schema: FieldSchema, path: string): ValidationError[] {
  if (value === undefined || value === null) {
    if (schema.optional) return [];
    return [{ field: path, message: 'required' }];
  }

  switch (schema.type) {
    case 'string': {
      if (typeof value !== 'string') return [{ field: path, message: 'must be a string' }];
      if (schema.minLen !== undefined && value.length < schema.minLen)
        return [{ field: path, message: `minimum length is ${schema.minLen}` }];
      if (schema.maxLen !== undefined && value.length > schema.maxLen)
        return [{ field: path, message: `maximum length is ${schema.maxLen}` }];
      if (schema.regex !== undefined && !schema.regex.test(value))
        return [{ field: path, message: `does not match required pattern` }];
      return [];
    }

    case 'int': {
      // Number.isInteger rejette les floats (1.5) et NaN — exactement ce qu'on veut
      if (typeof value !== 'number' || !Number.isInteger(value))
        return [{ field: path, message: 'must be an integer' }];
      if (schema.min !== undefined && value < schema.min)
        return [{ field: path, message: `minimum value is ${schema.min}` }];
      if (schema.max !== undefined && value > schema.max)
        return [{ field: path, message: `maximum value is ${schema.max}` }];
      return [];
    }

    case 'decimal': {
      // isFinite exclut NaN et Infinity qui sont techniquement des `number` en JS
      if (typeof value !== 'number' || !isFinite(value))
        return [{ field: path, message: 'must be a number' }];
      if (schema.min !== undefined && value < schema.min)
        return [{ field: path, message: `minimum value is ${schema.min}` }];
      if (schema.max !== undefined && value > schema.max)
        return [{ field: path, message: `maximum value is ${schema.max}` }];
      return [];
    }

    case 'boolean': {
      if (typeof value !== 'boolean') return [{ field: path, message: 'must be a boolean' }];
      return [];
    }

    case 'enum': {
      // On cast en readonly string[] car includes() ne l'accepte pas directement
      if (typeof value !== 'string' || !(schema.values as readonly string[]).includes(value))
        return [{ field: path, message: `must be one of: ${schema.values.join(', ')}` }];
      return [];
    }

    case 'array': {
      if (!Array.isArray(value)) return [{ field: path, message: 'must be an array' }];
      if (schema.minLen !== undefined && value.length < schema.minLen)
        return [{ field: path, message: `minimum length is ${schema.minLen}` }];
      if (schema.maxLen !== undefined && value.length > schema.maxLen)
        return [{ field: path, message: `maximum length is ${schema.maxLen}` }];
      // Validation récursive de chaque élément — le path devient "field[0]", "field[1]", etc.
      return value.flatMap((item, i) => validateField(item, schema.items, `${path}[${i}]`));
    }

    case 'object': {
      // Array.isArray check nécessaire car typeof [] === 'object' en JS
      if (typeof value !== 'object' || Array.isArray(value))
        return [{ field: path, message: 'must be an object' }];
      const obj = value as Record<string, unknown>;
      return Object.entries(schema.fields).flatMap(([key, fieldSchema]) =>
        /* v8 ignore next */
        validateField(obj[key], fieldSchema, path ? `${path}.${key}` : key),
      );
    }
  }
}

// Reconstruit un objet propre ne contenant que les champs définis dans le schéma.
// Ça sert à "stripper" les propriétés inconnues du body entrant — principe
// du whitelist : on ne garde que ce qu'on connaît explicitement.
function extractField(value: unknown, schema: FieldSchema): unknown {
  if (value === undefined || value === null) return undefined;

  if (schema.type === 'object' && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const [key, fieldSchema] of Object.entries(schema.fields)) {
      const extracted = extractField(obj[key], fieldSchema);
      if (extracted !== undefined) result[key] = extracted;
    }
    return result;
  }

  if (schema.type === 'array' && Array.isArray(value)) {
    return value.map((item) => extractField(item, schema.items));
  }

  return value;
}

// ─── Classe Schema ─────────────────────────────────────────────────────────

/**
 * Représente un schéma de validation pour un objet JSON.
 * Instancier via la fonction `schema()` plutôt qu'avec `new Schema()` directement.
 */
export class Schema<S extends SchemaMap> {
  private readonly fields: S;
  constructor(fields: S) {
    this.fields = fields;
  }

  /**
   * Valide l'objet `input` contre le schéma.
   * Retourne soit `{ ok: true, data }` avec les données typées et strippées,
   * soit `{ ok: false, errors }` avec la liste de tous les champs invalides.
   * On collecte toutes les erreurs d'un coup plutôt que de s'arrêter à la première.
   */
  validate(input: unknown): { ok: true; data: InferObject<S> } | { ok: false; errors: ValidationError[] } {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      return { ok: false, errors: [{ field: '', message: 'body must be an object' }] };
    }

    const obj = input as Record<string, unknown>;
    const errors: ValidationError[] = [];

    for (const [key, schema] of Object.entries(this.fields)) {
      errors.push(...validateField(obj[key], schema, key));
    }

    if (errors.length > 0) return { ok: false, errors };

    // Extraction — on reconstruit l'objet sans les champs non déclarés
    const data: Record<string, unknown> = {};
    for (const [key, schema] of Object.entries(this.fields)) {
      const extracted = extractField(obj[key], schema);
      if (extracted !== undefined) data[key] = extracted;
    }

    return { ok: true, data: data as InferObject<S> };
  }

  /**
   * Version "fail-fast" de validate() : retourne directement une FrameworkResponse
   * 422 en cas d'erreur, prête à être renvoyée par le contrôleur.
   * Simplifie le code des contrôleurs qui peuvent faire un `return` direct.
   */
  validateOrFail(input: unknown): { data: InferObject<S> } | FrameworkResponse {
    const result = this.validate(input);
    if (result.ok) return { data: result.data };
    return {
      status: 422,
      body: { error: 'Validation Error', code: 'VALIDATION_ERROR', fields: result.errors },
    };
  }
}

// ─── API publique ──────────────────────────────────────────────────────────

/**
 * Crée une instance de Schema à partir d'une map de champs.
 * Point d'entrée principal pour définir un schéma de validation.
 */
export function schema<S extends SchemaMap>(fields: S): Schema<S> {
  return new Schema(fields);
}

/**
 * Type guard pour distinguer une FrameworkResponse d'un objet de données.
 * Utile dans les contrôleurs pour savoir si validateOrFail a renvoyé une erreur.
 */
export function isFrameworkResponse(value: unknown): value is FrameworkResponse {
  // Une FrameworkResponse a toujours `status` mais jamais `data` — c'est le contrat
  return typeof value === 'object' && value !== null && 'status' in value && !('data' in value);
}

/**
 * Helpers de construction des schémas de champs.
 * Usage : `v.string({ minLen: 1 })`, `v.int({ min: 0, max: 100 })`, etc.
 * Chaque méthode retourne un objet FieldSchema correctement typé.
 */
export const v = {
  string(opts: Omit<StringSchema, 'type'> = {}): StringSchema {
    return { type: 'string', ...opts };
  },
  int(opts: Omit<IntSchema, 'type'> = {}): IntSchema {
    return { type: 'int', ...opts };
  },
  decimal(opts: Omit<DecimalSchema, 'type'> = {}): DecimalSchema {
    return { type: 'decimal', ...opts };
  },
  boolean(opts: Omit<BooleanSchema, 'type'> = {}): BooleanSchema {
    return { type: 'boolean', ...opts };
  },
  // Le `const T` ici est crucial pour que TS infère le tuple littéral des valeurs
  // ex: v.enum(['admin', 'user'] as const) → type inféré = 'admin' | 'user'
  enum<const T extends readonly string[]>(values: T, opts: Omit<EnumSchema, 'type' | 'values'> = {}): EnumSchema & { values: T } {
    return { type: 'enum', values, ...opts };
  },
  array(items: FieldSchema, opts: Omit<ArraySchema, 'type' | 'items'> = {}): ArraySchema {
    return { type: 'array', items, ...opts };
  },
  object<S extends SchemaMap>(fields: S, opts: Omit<ObjectSchema, 'type' | 'fields'> = {}): ObjectSchema & { fields: S } {
    return { type: 'object', fields, ...opts };
  },
};
