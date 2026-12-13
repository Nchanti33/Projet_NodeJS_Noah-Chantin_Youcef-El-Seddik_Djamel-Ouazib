// ─── Routes journeys (v1) ─────────────────────────────────────────────────────
// CRUD complet sur les carnets de voyage + gestion des membres.
// La logique d'accès repose sur deux niveaux : visibilité (public/privé)
// et appartenance (owner ou membre). On centralise ça dans canAccess/canEdit.
//
// La suppression est logique (deleted_at) : on garde l'historique en base
// et on exclut les carnets supprimés de toutes les requêtes de lecture.

import {
  schema, v, isFrameworkResponse,
  QueryBuilder, insert, update, remove,
} from '@nodejs-platform/framework';
import type { Controller } from '@nodejs-platform/framework';

// ─── Schémas de validation ────────────────────────────────────────────────────

const createSchema = schema({
  title: v.string({ minLen: 1, maxLen: 200 }),
  description: v.string({ maxLen: 2000, optional: true }),
  // Privé par défaut — l'utilisateur doit explicitement rendre public
  visibility: v.enum(['private', 'public'] as const, { optional: true }),
});

const updateSchema = schema({
  title: v.string({ minLen: 1, maxLen: 200, optional: true }),
  description: v.string({ maxLen: 2000, optional: true }),
  visibility: v.enum(['private', 'public'] as const, { optional: true }),
});

// ─── Types ────────────────────────────────────────────────────────────────────

type Journey = {
  id: string;
  owner_id: string;
  title: string;
  description: string | null;
  cover_image: string | null;
  visibility: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

// Vue réduite retournée par la liste — le sujet demande uniquement ces champs
// plus le nombre d'étapes calculé à la volée par sous-requête corrélée.
type JourneyListItem = {
  id: string;
  title: string;
  description: string | null;
  created_at: string;
  step_count: string; // COUNT retourne une string côté pg — parsé en int à la sortie
};

// ─── Helpers d'autorisation ───────────────────────────────────────────────────

/**
 * Vérifie si un utilisateur peut lire une journey non supprimée.
 * Accès autorisé si : journey publique, propriétaire, ou membre explicite.
 * Retourne la journey pour éviter une seconde requête dans le controller.
 */
async function canAccess(journeyId: string, userId: string): Promise<Journey | null> {
  const journey = await QueryBuilder.from<Journey>('journeys')
    .where('id = ?', journeyId)
    .where('deleted_at IS NULL')  // on ignore les carnets supprimés logiquement
    .fetchOne();
  if (!journey) return null;
  if (journey.visibility === 'public') return journey;
  if (journey.owner_id === userId) return journey;
  // Dernière option : l'utilisateur est membre invité
  const member = await QueryBuilder.from('journey_members')
    .where('journey_id = ? AND user_id = ?', journeyId, userId)
    .fetchOne();
  return member ? journey : null;
}

/**
 * Vérifie si un utilisateur peut modifier une journey (écriture).
 * Seuls le propriétaire et les membres avec le rôle 'editor' peuvent écrire.
 */
async function canEdit(journey: Journey, userId: string): Promise<boolean> {
  if (journey.owner_id === userId) return true;
  const member = await QueryBuilder.from<{ role: string }>('journey_members')
    .where('journey_id = ? AND user_id = ?', journey.id, userId)
    .fetchOne();
  return member?.role === 'editor';
}

// ─── Controllers ─────────────────────────────────────────────────────────────

/**
 * Liste toutes les journeys accessibles par l'utilisateur connecté.
 * Réponse réduite : id, titre, description, date, nb étapes — pas les champs
 * internes (owner_id, cover_image, etc.) qui sont réservés à la v2 et au détail.
 *
 * Query params supportés :
 *   - page / per_page  : pagination classique
 *   - author_id        : filtre sur le propriétaire de la journey
 *   - visibility       : 'public' | 'private'
 *   - search           : recherche ILIKE sur le titre ET la description
 *   - sort_by          : 'date' (défaut) | 'step_count' | 'comment_count'
 */
export const listJourneys: Controller = async (ctx) => {
  const userId = ctx.user!.id;
  const page = parseInt(ctx.query.get('page') ?? '1', 10) || 1;
  // On plafonne à 100 pour éviter les requêtes qui rapatrieraient tout d'un coup
  const perPage = Math.min(parseInt(ctx.query.get('per_page') ?? '20', 10) || 20, 100);

  // ── Lecture des filtres optionnels ──────────────────────────────────────────
  const authorId   = ctx.query.get('author_id')   ?? null;
  const visibility = ctx.query.get('visibility')  ?? null;
  const search     = ctx.query.get('search')      ?? null;
  // Valeurs acceptées pour sort_by — toute autre valeur retombe sur 'date'
  const rawSortBy  = ctx.query.get('sort_by')     ?? 'date';
  const sortBy     = (['date', 'step_count', 'comment_count'] as const).includes(
    rawSortBy as 'date' | 'step_count' | 'comment_count',
  )
    ? (rawSortBy as 'date' | 'step_count' | 'comment_count')
    : 'date';

  // ── Construction du QueryBuilder principal ──────────────────────────────────
  // On sélectionne uniquement les champs v1 + le nb d'étapes via sous-requête corrélée.
  // La sous-requête est sûre : journey_id vient de la ligne courante, pas du client.
  const qb = QueryBuilder.from<JourneyListItem>('journeys')
    .select(
      'id',
      'title',
      'description',
      'created_at',
      '(SELECT COUNT(*) FROM steps WHERE steps.journey_id = journeys.id) AS step_count',
    )
    // Exclure les carnets supprimés logiquement
    .where('deleted_at IS NULL')
    // Condition d'accès : propriétaire, journey publique, ou membre invité
    .where(
      '(owner_id = ? OR visibility = ? OR id IN (SELECT journey_id FROM journey_members WHERE user_id = ?))',
      userId, 'public', userId,
    );

  // Filtre optionnel : restreindre aux journeys d'un auteur spécifique
  if (authorId !== null) {
    qb.where('owner_id = ?', authorId);
  }

  // Filtre optionnel : restreindre par visibilité (public ou private)
  if (visibility === 'public' || visibility === 'private') {
    qb.where('visibility = ?', visibility);
  }

  // Filtre optionnel : recherche insensible à la casse sur titre et description
  // Le joker % est concaténé côté JS avant d'être transmis comme paramètre lié,
  // aucune valeur utilisateur n'est interpolée directement dans le SQL.
  if (search !== null) {
    const like = `%${search}%`;
    qb.where('(title ILIKE ? OR description ILIKE ?)', like, like);
  }

  // ── Sélection de l'ordre de tri ─────────────────────────────────────────────
  if (sortBy === 'step_count') {
    // Sous-requête corrélée : nombre d'étapes rattachées à chaque journey
    qb.orderBy(
      '(SELECT COUNT(*) FROM steps WHERE steps.journey_id = journeys.id)',
      'DESC',
    );
  } else if (sortBy === 'comment_count') {
    // Sous-requête corrélée : commentaires visibles (non supprimés) sur toutes les étapes
    qb.orderBy(
      '(SELECT COUNT(*) FROM comments c JOIN steps s ON c.step_id = s.id WHERE s.journey_id = journeys.id AND c.deleted_at IS NULL)',
      'DESC',
    );
  } else {
    // Tri par défaut : date de création décroissante (plus récent en premier)
    qb.orderBy('created_at', 'DESC');
  }

  // ── QueryBuilder de count — mêmes filtres, sans SELECT ni ORDER BY ──────────
  const countQb = QueryBuilder.from<Journey>('journeys')
    .where('deleted_at IS NULL')
    .where(
      '(owner_id = ? OR visibility = ? OR id IN (SELECT journey_id FROM journey_members WHERE user_id = ?))',
      userId, 'public', userId,
    );

  if (authorId !== null) countQb.where('owner_id = ?', authorId);
  if (visibility === 'public' || visibility === 'private') countQb.where('visibility = ?', visibility);
  if (search !== null) {
    const like = `%${search}%`;
    countQb.where('(title ILIKE ? OR description ILIKE ?)', like, like);
  }

  const total = await countQb.count();
  const journeys = await qb.paginate(page, perPage).fetch();

  return {
    status: 200,
    body: {
      data: journeys.map((j) => ({ ...j, step_count: parseInt(j.step_count, 10) })),
      total,
      page,
      per_page: perPage,
    },
  };
};

/**
 * Récupère le détail complet d'une journey (tous les champs).
 * On délègue à canAccess qui filtre déjà les supprimés logiquement.
 */
export const getJourney: Controller = async (ctx) => {
  const journey = await canAccess(ctx.params['id']!, ctx.user!.id);
  if (!journey) return { status: 404, body: { error: 'Journey not found', code: 'NOT_FOUND' } };
  return { status: 200, body: journey };
};

/**
 * Crée une nouvelle journey. L'utilisateur connecté en devient automatiquement
 * le propriétaire via owner_id. Visibilité privée par défaut.
 */
export const createJourney: Controller = async (ctx) => {
  const result = createSchema.validateOrFail(ctx.body);
  if (isFrameworkResponse(result)) return result;
  const { title, description, visibility } = result.data;

  const journey = await insert<Journey>('journeys', {
    owner_id: ctx.user!.id,
    title,
    description: description ?? null,
    visibility: visibility ?? 'private',  // privé si non précisé
  });

  return { status: 201, body: journey };
};

/**
 * Met à jour une journey. Seuls le propriétaire et les éditeurs peuvent modifier.
 * On ne touche pas à updated_at si aucun champ n'a changé.
 */
export const updateJourney: Controller = async (ctx) => {
  const journey = await QueryBuilder.from<Journey>('journeys')
    .where('id = ?', ctx.params['id']!)
    .where('deleted_at IS NULL')  // inutile de modifier un carnet supprimé
    .fetchOne();

  if (!journey) return { status: 404, body: { error: 'Journey not found', code: 'NOT_FOUND' } };

  const editable = await canEdit(journey, ctx.user!.id);
  if (!editable) return { status: 403, body: { error: 'Forbidden', code: 'FORBIDDEN' } };

  const result = updateSchema.validateOrFail(ctx.body);
  if (isFrameworkResponse(result)) return result;
  const changes = result.data as Record<string, unknown>;

  // Corps vide ou tous les champs absents — on retourne l'état actuel sans écrire en DB
  if (Object.keys(changes).length === 0) return { status: 200, body: journey };

  changes['updated_at'] = new Date().toISOString();
  const updated = await update<Journey>('journeys', changes, { id: journey.id });
  return { status: 200, body: updated };
};

/**
 * Suppression logique d'une journey : on pose deleted_at plutôt que de supprimer la ligne.
 * L'historique reste consultable en base si besoin d'audit.
 * Réservé au propriétaire uniquement — les éditeurs ne peuvent pas supprimer.
 */
export const deleteJourney: Controller = async (ctx) => {
  const journey = await QueryBuilder.from<Journey>('journeys')
    .where('id = ?', ctx.params['id']!)
    .where('deleted_at IS NULL')  // 404 si déjà supprimé — idempotence visible côté client
    .fetchOne();

  if (!journey) return { status: 404, body: { error: 'Journey not found', code: 'NOT_FOUND' } };
  // Contrairement à canEdit, la suppression est réservée au seul propriétaire
  if (journey.owner_id !== ctx.user!.id) {
    return { status: 403, body: { error: 'Forbidden', code: 'FORBIDDEN' } };
  }

  // Suppression logique — on date le moment de suppression sans effacer la ligne
  await update('journeys', { deleted_at: new Date().toISOString() }, { id: journey.id });
  return { status: 204, format: 'empty' };
};

// ─── Gestion des membres ──────────────────────────────────────────────────────

/**
 * Invite un utilisateur existant à rejoindre une journey.
 * Seul le propriétaire peut gérer les membres.
 */
export const addMember: Controller = async (ctx) => {
  const journey = await QueryBuilder.from<Journey>('journeys')
    .where('id = ?', ctx.params['id']!)
    .where('deleted_at IS NULL')
    .fetchOne();

  if (!journey) return { status: 404, body: { error: 'Journey not found', code: 'NOT_FOUND' } };
  if (journey.owner_id !== ctx.user!.id) {
    return { status: 403, body: { error: 'Forbidden', code: 'FORBIDDEN' } };
  }

  // Schéma local — pas besoin de le définir en haut du fichier, utilisé une seule fois
  const bodySchema = schema({
    user_id: v.string({ minLen: 1 }),
    role: v.enum(['viewer', 'editor'] as const, { optional: true }),
  });
  const result = bodySchema.validateOrFail(ctx.body);
  if (isFrameworkResponse(result)) return result;

  const { user_id, role } = result.data;

  // Vérification d'existence avant insertion pour un message d'erreur lisible
  const userExists = await QueryBuilder.from('users').where('id = ?', user_id).fetchOne();
  if (!userExists) return { status: 404, body: { error: 'User not found', code: 'NOT_FOUND' } };

  // Anti-doublons — 409 plutôt que 200 silencieux
  const existing = await QueryBuilder.from('journey_members')
    .where('journey_id = ? AND user_id = ?', journey.id, user_id)
    .fetchOne();
  if (existing) return { status: 409, body: { error: 'User is already a member', code: 'CONFLICT' } };

  await insert('journey_members', { journey_id: journey.id, user_id, role: role ?? 'viewer' });
  return { status: 201, body: { journey_id: journey.id, user_id, role: role ?? 'viewer' } };
};

/**
 * Retire un membre d'une journey. Seul le propriétaire peut exclure quelqu'un.
 * Les membres de journey_members sont supprimés physiquement — pas de soft delete
 * ici car l'appartenance n'a pas de valeur historique.
 */
export const removeMember: Controller = async (ctx) => {
  const journey = await QueryBuilder.from<Journey>('journeys')
    .where('id = ?', ctx.params['id']!)
    .where('deleted_at IS NULL')
    .fetchOne();

  if (!journey) return { status: 404, body: { error: 'Journey not found', code: 'NOT_FOUND' } };
  if (journey.owner_id !== ctx.user!.id) {
    return { status: 403, body: { error: 'Forbidden', code: 'FORBIDDEN' } };
  }

  await remove('journey_members', { journey_id: journey.id, user_id: ctx.params['userId']! });
  return { status: 204, format: 'empty' };
};
