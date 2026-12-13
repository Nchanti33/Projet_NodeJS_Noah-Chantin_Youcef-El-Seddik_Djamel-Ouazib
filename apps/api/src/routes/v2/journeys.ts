// ─── Routes journeys (v2) ─────────────────────────────────────────────────────
// V2 enrichit la réponse de la liste des journeys avec des données agrégées que
// le client ne peut pas calculer sans faire N requêtes supplémentaires :
// nombre de steps, nombre de membres, et username du propriétaire.
//
// On utilise des JOINs + COUNT(DISTINCT) plutôt que des sous-requêtes séparées
// pour tout récupérer en une seule passe. Les COUNT reviennent en string depuis
// SQLite/PG selon le driver, d'où le parseInt à la fin.
//
// getJourneyV2 va encore plus loin : un seul appel HTTP retourne la journey,
// ses steps ordonnées, et les commentaires de chaque step. Idéal pour le rendu
// d'une page détail qui avait besoin de 1 + N + N² requêtes en v1.

import { QueryBuilder } from '@nodejs-platform/framework';
import type { Controller } from '@nodejs-platform/framework';

// ─── Types internes ───────────────────────────────────────────────────────────

type Journey = { id: string; owner_id: string; title: string; description: string | null; cover_image: string | null; tags: string[]; visibility: string; created_at: string; updated_at: string };
type Step = { id: string; journey_id: string; author_id: string; title: string; content: string | null; location: string | null; latitude: number | null; longitude: number | null; step_date: string | null; image: string | null; position: number; created_at: string; updated_at: string };
type Comment = { id: string; step_id: string; author_id: string; content: string; created_at: string; updated_at: string };

// ─── Types pour la liste avec stats ──────────────────────────────────────────

// step_count et member_count sont des strings — les fonctions d'agrégation SQL
// retournent des strings dans la plupart des drivers Node.js
type JourneyWithStats = {
  id: string;
  owner_id: string;
  title: string;
  description: string | null;
  cover_image: string | null;
  tags: string[];
  visibility: string;
  created_at: string;
  updated_at: string;
  step_count: string;
  member_count: string;
  owner_username: string;
};

// ─── Controllers ─────────────────────────────────────────────────────────────

/**
 * Liste les journeys accessibles avec statistiques agrégées et info du propriétaire.
 * Remplace avantageusement la v1 pour les vues liste côté client, qui n'ont plus
 * besoin de faire des requêtes supplémentaires pour afficher les compteurs.
 *
 * Le filtre optionnel `visibility` permet aux clients de n'afficher que les
 * journeys publiques (ex : page d'exploration) ou privées (espace personnel).
 */
export const listJourneysV2: Controller = async (ctx) => {
  const userId = ctx.user!.id;
  const page = parseInt(ctx.query.get('page') ?? '1', 10) || 1;
  const perPage = Math.min(parseInt(ctx.query.get('per_page') ?? '20', 10) || 20, 100);
  const visibility = ctx.query.get('visibility');

  // Alias 'j' pour éviter l'ambiguïté des colonnes dans les JOINs
  let qb = QueryBuilder.from<JourneyWithStats>('journeys j')
    .select(
      'j.id', 'j.owner_id', 'j.title', 'j.description', 'j.cover_image', 'j.tags', 'j.visibility',
      'j.created_at', 'j.updated_at',
      'COUNT(DISTINCT s.id) AS step_count',         // DISTINCT car les autres JOIN peuvent dupliquer les rows
      'COUNT(DISTINCT jm.user_id) AS member_count', // idem
      'u.username AS owner_username',
    )
    .join('LEFT', 'steps s', 's.journey_id = j.id')           // LEFT pour garder les journeys sans steps
    .join('LEFT', 'journey_members jm', 'jm.journey_id = j.id') // LEFT pour les journeys sans membres
    .join('INNER', 'users u', 'u.id = j.owner_id')             // INNER car toute journey a un propriétaire
    .where('j.deleted_at IS NULL')  // on exclut les carnets supprimés logiquement
    .where(
      '(j.owner_id = ? OR j.visibility = ? OR j.id IN (SELECT journey_id FROM journey_members WHERE user_id = ?))',
      userId, 'public', userId,
    )
    // GROUP BY obligatoire avec les COUNT — toutes les colonnes non-agrégées doivent y figurer
    .groupBy('j.id', 'j.owner_id', 'j.title', 'j.description', 'j.cover_image', 'j.tags', 'j.visibility', 'j.created_at', 'j.updated_at', 'u.username');

  // Filtre optionnel par visibilité — appliqué après le GROUP BY de base
  if (visibility === 'public' || visibility === 'private') {
    qb = qb.where('j.visibility = ?', visibility);
  }

  // Count séparé pour la pagination — pas de JOIN (le LEFT JOIN gonflerait le count
  // si un carnet a plusieurs membres), la subquery IN suffit pour vérifier l'accès
  const total = await QueryBuilder.from<JourneyWithStats>('journeys j')
    .where('j.deleted_at IS NULL')
    .where(
      '(j.owner_id = ? OR j.visibility = ? OR j.id IN (SELECT journey_id FROM journey_members WHERE user_id = ?))',
      userId, 'public', userId,
    )
    .count();

  const journeys = await qb
    .orderBy('j.created_at', 'DESC')
    .paginate(page, perPage)
    .fetch();

  return {
    status: 200,
    body: {
      data: journeys.map((j) => ({
        ...j,
        // On convertit en number ici pour que l'API retourne bien des entiers, pas des strings
        step_count: parseInt(j.step_count, 10),
        member_count: parseInt(j.member_count, 10),
      })),
      total,
      page,
      per_page: perPage,
    },
  };
};

/**
 * Retourne le détail complet d'une journey en un seul appel HTTP :
 * la journey + ses steps ordonnées + les commentaires de chaque step.
 * En v1 il fallait 1 + N + N² requêtes HTTP pour obtenir le même résultat.
 * L'accès suit la même logique que v1 : public, propriétaire ou membre.
 */
export const getJourneyV2: Controller = async (ctx) => {
  const userId = ctx.user!.id;
  const journeyId = ctx.params['id']!;

  // Vérification d'accès — même logique que canAccess en v1
  const journey = await QueryBuilder.from<Journey>('journeys')
    .where('id = ?', journeyId)
    .where('deleted_at IS NULL')  // cohérence avec la liste — les supprimés sont invisibles
    .fetchOne();

  if (!journey) return { status: 404, body: { error: 'Journey not found', code: 'NOT_FOUND' } };

  if (journey.visibility !== 'public' && journey.owner_id !== userId) {
    const member = await QueryBuilder.from('journey_members')
      .where('journey_id = ? AND user_id = ?', journeyId, userId)
      .fetchOne();
    if (!member) return { status: 404, body: { error: 'Journey not found', code: 'NOT_FOUND' } };
  }

  // Récupère les steps dans l'ordre de visite défini par position
  const steps = await QueryBuilder.from<Step>('steps')
    .where('journey_id = ?', journeyId)
    .orderBy('position', 'ASC')
    .fetch();

  // Pour chaque step, récupère ses commentaires du plus ancien au plus récent
  const stepsWithComments = await Promise.all(
    steps.map(async (step) => {
      const comments = await QueryBuilder.from<Comment>('comments')
        .where('step_id = ?', step.id)
        .orderBy('created_at', 'ASC')
        .fetch();
      return { ...step, comments };
    }),
  );

  // Récupère l'username du propriétaire pour l'affichage
  const owner = await QueryBuilder.from<{ username: string }>('users')
    .select('username')
    .where('id = ?', journey.owner_id)
    .fetchOne();

  return {
    status: 200,
    body: {
      ...journey,
      owner_username: owner?.username ?? null,
      steps: stepsWithComments,
    },
  };
};
