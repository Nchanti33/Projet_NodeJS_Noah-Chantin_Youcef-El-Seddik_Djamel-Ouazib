// ─── Client base de données ───────────────────────────────────────────────────
// Ce fichier sert de point d'entrée unique pour tout ce qui touche à la DB.
// On réexporte getPool et closePool depuis le framework pour que le reste de
// l'appli n'ait jamais besoin d'importer directement depuis @nodejs-platform/framework —
// ça facilite un éventuel changement d'ORM sans toucher à tous les fichiers.

import { initPool, getPool, closePool } from '@nodejs-platform/framework';

export { getPool, closePool };

/**
 * Initialise le pool de connexions PostgreSQL avec la chaîne de connexion
 * issue de la config (DATABASE_URL en pratique). À appeler une seule fois
 * au démarrage, avant de traiter la première requête HTTP.
 */
export function setupDatabase(connectionString: string): void {
  initPool(connectionString);
}
