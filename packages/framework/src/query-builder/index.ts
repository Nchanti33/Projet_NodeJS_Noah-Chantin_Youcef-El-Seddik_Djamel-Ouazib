// ─── Query builder SQL pour PostgreSQL ────────────────────────────────────
// Un wrapper léger autour de `pg` qui permet de construire des requêtes SELECT
// de façon fluide sans écrire de SQL à la main. Pour les INSERT/UPDATE/DELETE
// on a des fonctions standalone plutôt qu'une API fluent — elles sont
// plus simples à utiliser et couvrent 95% des cas.
//
// La gestion du pool est centralisée ici : initPool() est appelé au démarrage
// de l'app, getPool() partout ailleurs. Pas de connexion globale baladée.

import { Pool, type PoolClient, type QueryResult } from 'pg';

// Pool singleton — undefined tant que initPool() n'a pas été appelé
let pool: Pool | undefined;

// ─── Gestion du pool de connexions ────────────────────────────────────────

/**
 * Initialise le pool de connexions PostgreSQL.
 * Doit être appelé une seule fois au démarrage, avant toute requête.
 */
export function initPool(connectionString: string): Pool {
  pool = new Pool({ connectionString });
  return pool;
}

/**
 * Retourne le pool initialisé.
 * Lève une erreur explicite si initPool() n'a pas encore été appelé —
 * plus utile qu'un crash cryptique dans les profondeurs de pg.
 */
export function getPool(): Pool {
  if (!pool) throw new Error('[query-builder] Pool not initialized — call initPool() first');
  return pool;
}

/**
 * Ferme proprement toutes les connexions du pool.
 * À appeler lors du graceful shutdown pour ne pas laisser des connexions
 * ouvertes côté PostgreSQL après l'arrêt du process.
 */
export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = undefined; // reset pour permettre une réinitialisation dans les tests
  }
}

// ─── Types internes du builder ─────────────────────────────────────────────

type OrderDir = 'ASC' | 'DESC';
type JoinType = 'INNER' | 'LEFT' | 'RIGHT';

interface JoinClause {
  type: JoinType;
  table: string;
  on: string;  // condition ON brute, ex: "users.id = orders.user_id"
}

interface OrderClause {
  column: string;
  dir: OrderDir;
}

// ─── QueryBuilder fluent ───────────────────────────────────────────────────

/**
 * Builder fluent pour construire et exécuter des requêtes SELECT.
 * Chaque méthode retourne `this` pour permettre le chaînage.
 *
 * Usage type :
 *   const users = await QueryBuilder.from<User>('users')
 *     .select('id', 'name', 'email')
 *     .where('active = ?', true)
 *     .orderBy('name')
 *     .paginate(1, 20)
 *     .fetch();
 */
export class QueryBuilder<T = Record<string, unknown>> {
  private _table = '';
  private _select: string[] = ['*'];
  private _joins: JoinClause[] = [];
  private _conditions: string[] = [];
  private _params: unknown[] = [];
  private _order: OrderClause[] = [];
  private _groupByColumns: string[] = [];
  private _limitVal: number | undefined;
  private _offsetVal: number | undefined;
  // Permet d'utiliser un client transactionnel à la place du pool par défaut
  private _client: PoolClient | Pool | undefined;

  /** Point d'entrée principal — définit la table cible. */
  static from<T = Record<string, unknown>>(table: string): QueryBuilder<T> {
    const qb = new QueryBuilder<T>();
    qb._table = table;
    return qb;
  }

  /**
   * Injecte un client spécifique (pool ou client transactionnel).
   * Utile dans withTransaction() pour que le builder participe à la transaction.
   */
  useClient(client: PoolClient | Pool): this {
    this._client = client;
    return this;
  }

  /** Définit les colonnes à sélectionner. Par défaut : '*'. */
  select(...columns: string[]): this {
    this._select = columns;
    return this;
  }

  /** Ajoute une clause JOIN. `on` est passé brut dans le SQL. */
  join(type: JoinType, table: string, on: string): this {
    this._joins.push({ type, table, on });
    return this;
  }

  /**
   * Ajoute une condition WHERE avec paramètres liés.
   * Utilise `?` comme placeholder dans la condition — ils sont remplacés par
   * `$1`, `$2`, etc. en tenant compte des paramètres déjà enregistrés,
   * ce qui permet d'enchaîner plusieurs .where() sans collision d'index.
   */
  where(condition: string, ...values: unknown[]): this {
    const startIndex = this._params.length + 1;
    let i = 0;
    // Remplacement de '?' par '$N' avec un index croissant global
    const resolved = condition.replace(/\?/g, () => `$${startIndex + i++}`);
    this._conditions.push(resolved);
    this._params.push(...values);
    return this;
  }

  /** Ajoute une clause GROUP BY. */
  groupBy(...columns: string[]): this {
    this._groupByColumns.push(...columns);
    return this;
  }

  /** Ajoute un critère de tri. Par défaut ASC. */
  orderBy(column: string, dir: OrderDir = 'ASC'): this {
    this._order.push({ column, dir });
    return this;
  }

  limit(n: number): this {
    this._limitVal = n;
    return this;
  }

  offset(n: number): this {
    this._offsetVal = n;
    return this;
  }

  /**
   * Raccourci pour paginer les résultats.
   * `page` commence à 1 (page 1 = offset 0).
   */
  paginate(page: number, perPage: number): this {
    this._limitVal = perPage;
    this._offsetVal = (page - 1) * perPage;
    return this;
  }

  // Assemble le SQL final à partir de toutes les clauses accumulées
  private buildSelect(): { text: string; values: unknown[] } {
    const cols = this._select.join(', ');
    let sql = `SELECT ${cols} FROM ${this._table}`;
    for (const j of this._joins) sql += ` ${j.type} JOIN ${j.table} ON ${j.on}`;
    if (this._conditions.length > 0) sql += ` WHERE ${this._conditions.join(' AND ')}`;
    if (this._groupByColumns.length > 0) sql += ` GROUP BY ${this._groupByColumns.join(', ')}`;
    if (this._order.length > 0) sql += ` ORDER BY ${this._order.map((o) => `${o.column} ${o.dir}`).join(', ')}`;
    if (this._limitVal !== undefined) sql += ` LIMIT ${this._limitVal}`;
    if (this._offsetVal !== undefined) sql += ` OFFSET ${this._offsetVal}`;
    return { text: sql, values: this._params };
  }

  /** Exécute la requête et retourne tous les résultats. */
  async fetch(): Promise<T[]> {
    const { text, values } = this.buildSelect();
    const client = this._client ?? getPool();
    const result = await client.query(text, values);
    return result.rows as T[];
  }

  /** Exécute la requête avec LIMIT 1 et retourne le premier résultat ou null. */
  async fetchOne(): Promise<T | null> {
    const rows = await this.limit(1).fetch();
    /* v8 ignore next */
    return rows[0] ?? null;
  }

  /**
   * Exécute un COUNT(*) en ignorant ORDER BY, LIMIT et OFFSET.
   * Modifie temporairement le select interne puis le restaure — pas très élégant
   * mais ça évite de dupliquer toute la logique de buildSelect().
   */
  async count(): Promise<number> {
    const original = this._select;
    this._select = ['COUNT(*) AS count'];
    // LIMIT et OFFSET n'ont pas de sens sur un COUNT — on les ignore
    this._limitVal = undefined;
    this._offsetVal = undefined;
    const { text, values } = this.buildSelect();
    this._select = original; // restore pour ne pas corrompre l'état du builder
    const client = this._client ?? getPool();
    const result = await client.query<{ count: string }>(text, values);
    // PostgreSQL renvoie COUNT comme string — parseInt nécessaire
    /* v8 ignore next */
    return parseInt(result.rows[0]?.count ?? '0', 10);
  }
}

// ─── Fonctions CRUD standalone ─────────────────────────────────────────────

/**
 * Insère une ligne dans une table et retourne la ligne créée.
 * Utilise RETURNING * pour récupérer les valeurs générées (id, timestamps, etc.)
 * Lève une erreur si la requête ne retourne aucune ligne (ne devrait pas arriver).
 */
export async function insert<T = Record<string, unknown>>(
  table: string,
  data: Record<string, unknown>,
  client?: PoolClient | Pool,
): Promise<T> {
  const keys = Object.keys(data);
  const values = Object.values(data);
  // On construit les placeholders $1, $2, ... en fonction du nombre de colonnes
  const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
  const cols = keys.join(', ');
  const sql = `INSERT INTO ${table} (${cols}) VALUES (${placeholders}) RETURNING *`;
  const executor = client ?? getPool();
  const result = await executor.query(sql, values);
  const row = result.rows[0] as T | undefined;
  if (!row) throw new Error(`[query-builder] INSERT into ${table} returned no row`);
  return row;
}

/**
 * Met à jour des lignes correspondant aux `conditions` et retourne la première
 * ligne modifiée (ou null si aucune). Utilise RETURNING * comme insert().
 *
 * Les valeurs de `data` sont placées avant celles de `conditions` dans le tableau
 * des paramètres — l'indexation des placeholders tient compte de ça.
 */
export async function update<T = Record<string, unknown>>(
  table: string,
  data: Record<string, unknown>,
  conditions: Record<string, unknown>,
  client?: PoolClient | Pool,
): Promise<T | null> {
  const setCols = Object.keys(data);
  const condCols = Object.keys(conditions);
  const values: unknown[] = [...Object.values(data), ...Object.values(conditions)];
  // SET col1 = $1, col2 = $2 ...
  const setClause = setCols.map((k, i) => `${k} = $${i + 1}`).join(', ');
  // WHERE cond1 = $N+1, cond2 = $N+2 ... (N = nombre de colonnes dans SET)
  const whereClause = condCols.map((k, i) => `${k} = $${setCols.length + i + 1}`).join(' AND ');
  const sql = `UPDATE ${table} SET ${setClause} WHERE ${whereClause} RETURNING *`;
  const executor = client ?? getPool();
  const result = await executor.query(sql, values);
  return (result.rows[0] as T | undefined) ?? null;
}

/**
 * Supprime les lignes correspondant aux `conditions` et retourne le nombre
 * de lignes affectées. Les conditions sont combinées avec AND.
 */
export async function remove(
  table: string,
  conditions: Record<string, unknown>,
  client?: PoolClient | Pool,
): Promise<number> {
  const cols = Object.keys(conditions);
  const values = Object.values(conditions);
  const whereClause = cols.map((k, i) => `${k} = $${i + 1}`).join(' AND ');
  const sql = `DELETE FROM ${table} WHERE ${whereClause}`;
  const executor = client ?? getPool();
  const result = await executor.query(sql, values);
  /* v8 ignore next */
  return result.rowCount ?? 0;
}

// ─── Transaction ───────────────────────────────────────────────────────────

/**
 * Exécute une fonction dans une transaction PostgreSQL.
 * BEGIN / COMMIT automatiques, ROLLBACK en cas d'erreur.
 * Le client transactionnel est passé à `fn` — il doit être transmis à toutes
 * les opérations DB qui font partie de la transaction (via .useClient() ou
 * le paramètre `client` des fonctions insert/update/remove).
 *
 * Le client est toujours relâché dans le finally pour éviter les fuites de
 * connexions même si fn() lève une erreur.
 */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  /* v8 ignore next */
  } finally {
    client.release();
  }
}

// ─── Requête brute ─────────────────────────────────────────────────────────

/**
 * Exécute du SQL arbitraire avec des paramètres liés.
 * À utiliser quand le QueryBuilder ne suffit pas (sous-requêtes complexes,
 * CTEs, fonctions window, etc.). Retourne le QueryResult complet de pg.
 */
export async function raw<T = Record<string, unknown>>(
  sql: string,
  values: unknown[] = [],
  client?: PoolClient | Pool,
): Promise<{ rows: T[]; rowCount: number | null }> {
  const executor = client ?? getPool();
  const result = await executor.query(sql, values);
  return { rows: result.rows as T[], rowCount: result.rowCount };
}
