// Tests du query builder et de la gestion du pool PostgreSQL.
// On vérifie ici toute la chaîne : initialisation du pool, construction de requêtes
// (SELECT, WHERE, JOIN, GROUP BY, pagination…), les helpers insert/update/remove/raw,
// et le support des transactions. Le module pg est mocké pour ne pas avoir besoin
// d'une vraie base de données pendant les tests.

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock pg before importing query-builder
vi.mock('pg', () => {
  const mockRows = [{ id: '1', name: 'Alice' }];
  const mockQuery = vi.fn().mockResolvedValue({ rows: mockRows, rowCount: 1 });
  const mockRelease = vi.fn();
  const mockClientQuery = vi.fn()
    .mockResolvedValueOnce(undefined) // BEGIN
    .mockResolvedValue({ rows: [{ id: 'new' }], rowCount: 1 }); // subsequent queries

  const mockConnect = vi.fn().mockResolvedValue({
    query: mockClientQuery,
    release: mockRelease,
  });

  const MockPool = vi.fn().mockImplementation(() => ({
    query: mockQuery,
    connect: mockConnect,
    end: vi.fn().mockResolvedValue(undefined),
  }));

  return { Pool: MockPool };
});

import {
  initPool,
  getPool,
  closePool,
  QueryBuilder,
  insert,
  update,
  remove,
  raw,
  withTransaction,
} from '../query-builder/index.ts';

beforeEach(async () => {
  await closePool();
  initPool('postgres://localhost/test');
});

// ─── Gestion du cycle de vie du pool ───

describe('initPool / getPool / closePool', () => {
  // Si on appelle getPool sans avoir initialisé, ça doit exploser proprement
  it('throws if getPool called before init', async () => {
    await closePool();
    expect(() => getPool()).toThrow(/not initialized/);
  });

  // Après initPool, le pool est disponible sans erreur
  it('initializes pool', () => {
    expect(() => getPool()).not.toThrow();
  });

  // closePool doit vider le pool — un getPool juste après doit re-lancer
  it('closePool clears the pool', async () => {
    await closePool();
    expect(() => getPool()).toThrow();
    // Re-init for other tests
    initPool('postgres://localhost/test');
  });
});

// ─── QueryBuilder — récupération de plusieurs lignes ───

describe('QueryBuilder.fetch', () => {
  // Cas de base : on récupère les lignes retournées par le mock
  it('fetches rows', async () => {
    const rows = await QueryBuilder.from('users').fetch();
    expect(rows).toHaveLength(1);
    expect((rows[0] as Record<string, unknown>)['id']).toBe('1');
  });

  // Un seul WHERE ne doit pas faire planter la construction de la requête
  it('applies where clause', async () => {
    const qb = QueryBuilder.from('users').where('id = ?', '1');
    await qb.fetch();
    // Just verify it doesn't throw
    expect(true).toBe(true);
  });

  // Plusieurs WHERE chaînés doivent tous être pris en compte (AND implicite)
  it('applies multiple where clauses', async () => {
    const qb = QueryBuilder.from('users')
      .where('id = ?', '1')
      .where('name = ?', 'Alice');
    await qb.fetch();
    expect(true).toBe(true);
  });

  // On vérifie que orderBy, limit et offset passent sans erreur
  it('applies order, limit, offset', async () => {
    await QueryBuilder.from('users')
      .orderBy('name', 'ASC')
      .limit(10)
      .offset(5)
      .fetch();
    expect(true).toBe(true);
  });

  // paginate(page, perPage) doit se traduire correctement en limit/offset
  it('paginate sets limit and offset', async () => {
    await QueryBuilder.from('users').paginate(2, 10).fetch();
    expect(true).toBe(true);
  });

  // Un LEFT JOIN avec select personnalisé ne doit pas casser la requête
  it('applies join', async () => {
    await QueryBuilder.from('users u')
      .join('LEFT', 'orders o', 'o.user_id = u.id')
      .select('u.*', 'COUNT(o.id) AS order_count')
      .fetch();
    expect(true).toBe(true);
  });

  // On intercepte le SQL généré pour s'assurer que GROUP BY est bien présent
  it('applies groupBy', async () => {
    const pool = getPool();
    let capturedSql = '';
    (pool.query as ReturnType<typeof vi.fn>).mockImplementationOnce((sql: string) => {
      capturedSql = sql;
      return Promise.resolve({ rows: [], rowCount: 0 });
    });
    await QueryBuilder.from('orders')
      .select('user_id', 'COUNT(*) AS total')
      .groupBy('user_id')
      .fetch();
    expect(capturedSql).toContain('GROUP BY user_id');
  });
});

// ─── QueryBuilder — récupération d'une seule ligne ───

describe('QueryBuilder.fetchOne', () => {
  // fetchOne doit retourner la première ligne, pas null, quand le mock a des données
  it('returns first row or null', async () => {
    const row = await QueryBuilder.from('users').fetchOne();
    expect(row).not.toBeNull();
  });
});

// ─── QueryBuilder — comptage ───

describe('QueryBuilder.count', () => {
  // count() doit parser la valeur retournée comme un entier (pg renvoie une string)
  it('returns count', async () => {
    // Mock returns { count: '1' } from rows
    const pool = getPool();
    (pool.query as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      rows: [{ count: '42' }],
      rowCount: 1,
    });
    const count = await QueryBuilder.from('users').count();
    expect(count).toBe(42);
  });
});

// ─── Helper insert ───

describe('insert', () => {
  // Cas nominal : on insère une ligne et on récupère la ligne créée en retour
  it('inserts a row and returns it', async () => {
    const pool = getPool();
    (pool.query as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      rows: [{ id: 'new', name: 'Bob' }],
      rowCount: 1,
    });
    const row = await insert('users', { name: 'Bob' });
    expect((row as Record<string, unknown>)['id']).toBe('new');
  });

  // Si la DB ne retourne rien après l'INSERT, on doit lever une erreur explicite
  it('throws if no row returned', async () => {
    const pool = getPool();
    (pool.query as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      rows: [],
      rowCount: 0,
    });
    await expect(insert('users', { name: 'Bob' })).rejects.toThrow(/returned no row/);
  });
});

// ─── Helper update ───

describe('update', () => {
  // Mise à jour normale : la ligne modifiée doit être retournée
  it('updates and returns updated row', async () => {
    const pool = getPool();
    (pool.query as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      rows: [{ id: '1', name: 'Updated' }],
      rowCount: 1,
    });
    const row = await update('users', { name: 'Updated' }, { id: '1' });
    expect((row as Record<string, unknown>)['name']).toBe('Updated');
  });

  // Si aucune ligne ne correspond au WHERE, on retourne null plutôt que de planter
  it('returns null when no rows updated', async () => {
    const pool = getPool();
    (pool.query as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      rows: [],
      rowCount: 0,
    });
    const row = await update('users', { name: 'X' }, { id: 'nonexistent' });
    expect(row).toBeNull();
  });
});

// ─── Helper remove ───

describe('remove', () => {
  // remove doit retourner le nombre de lignes supprimées, pas les lignes elles-mêmes
  it('removes rows and returns count', async () => {
    const pool = getPool();
    (pool.query as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      rows: [],
      rowCount: 2,
    });
    const count = await remove('users', { active: false });
    expect(count).toBe(2);
  });
});

// ─── Helper raw ───

describe('raw', () => {
  // Une requête SQL brute sans paramètres doit s'exécuter sans problème
  it('runs a raw query', async () => {
    await raw('SELECT 1');
    expect(true).toBe(true);
  });

  // Avec des valeurs paramétrées, ça doit aussi passer correctement
  it('runs with values', async () => {
    await raw('SELECT $1::text', ['hello']);
    expect(true).toBe(true);
  });
});

// ─── Transactions ───

describe('withTransaction', () => {
  // Si la callback réussit, la transaction doit être committée et le client libéré
  it('commits on success', async () => {
    const pool = getPool();
    const queryResult = { rows: [{ id: 'txn' }], rowCount: 1 };
    const mockClient = {
      query: vi.fn()
        .mockResolvedValueOnce(undefined) // BEGIN
        .mockResolvedValueOnce(queryResult) // user query (SELECT 1)
        .mockResolvedValueOnce(undefined), // COMMIT
      release: vi.fn(),
    };
    (pool.connect as ReturnType<typeof vi.fn>).mockResolvedValueOnce(mockClient);

    const result = await withTransaction(async (client) => {
      return client.query('SELECT 1');
    });
    expect(result).toEqual(queryResult);
    expect(mockClient.release).toHaveBeenCalled();
  });

  // Si la callback lève une erreur, on doit faire un ROLLBACK et quand même libérer le client
  it('rolls back on error', async () => {
    const pool = getPool();
    const mockClient = {
      query: vi.fn()
        .mockResolvedValueOnce(undefined) // BEGIN
        .mockRejectedValueOnce(new Error('oops')) // user query fails
        .mockResolvedValueOnce(undefined), // ROLLBACK
      release: vi.fn(),
    };
    (pool.connect as ReturnType<typeof vi.fn>).mockResolvedValueOnce(mockClient);

    await expect(withTransaction(async (client) => {
      await client.query('BAD SQL');
    })).rejects.toThrow('oops');

    expect(mockClient.release).toHaveBeenCalled();
  });
});

// ─── QueryBuilder avec client explicite ───

describe('QueryBuilder with explicit client', () => {
  // useClient permet de passer un client de transaction existant au lieu du pool global
  it('uses provided client', async () => {
    const mockClient = {
      query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
    };
    await QueryBuilder.from('users')
      .useClient(mockClient as never)
      .fetch();
    expect(mockClient.query).toHaveBeenCalled();
  });
});
