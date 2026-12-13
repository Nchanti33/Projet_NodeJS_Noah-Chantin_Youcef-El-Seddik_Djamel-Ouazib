// ─── Routes commentaires (v1) ─────────────────────────────────────────────────
// Les commentaires sont toujours rattachés à une step, elle-même rattachée à une
// journey. Avant de lire ou écrire un commentaire, on remonte la chaîne complète
// pour vérifier que l'utilisateur a bien accès à la journey parente.
//
// Contrairement aux steps, l'édition et la suppression sont réservées à l'auteur
// du commentaire lui-même — les éditeurs de la journey n'ont pas ce droit.

import {
  schema, v, isFrameworkResponse,
  QueryBuilder, insert, update,
} from '@nodejs-platform/framework';
import type { Controller } from '@nodejs-platform/framework';
import { broadcastToJourney } from '../../ws/index.ts';

// ─── Types ────────────────────────────────────────────────────────────────────

type Comment = {
  id: string;
  step_id: string;
  author_id: string;
  content: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

// Versions allégées — on n'a besoin que des champs nécessaires aux vérifications d'accès
type Step = { id: string; journey_id: string };
type Journey = { id: string; owner_id: string; visibility: string };

// ─── Helper d'accès ───────────────────────────────────────────────────────────

/**
 * Vérifie l'accès depuis la journey jusqu'à la step en deux requêtes.
 * On remonte la hiérarchie : si la journey n'est pas accessible, la step ne l'est pas non plus.
 * Retourne la step si tout est OK, null sinon — le controller renvoie 404 dans les deux cas
 * pour ne pas révéler si la journey existe mais est privée.
 */
async function getAccessibleStep(
  stepId: string,
  journeyId: string,
  userId: string,
): Promise<Step | null> {
  // On exclut les journeys supprimées logiquement — leurs steps ne sont plus accessibles
  const journey = await QueryBuilder.from<Journey>('journeys')
    .where('id = ?', journeyId)
    .where('deleted_at IS NULL')
    .fetchOne();
  if (!journey) return null;
  // Pour une journey privée, on vérifie si l'utilisateur est propriétaire ou membre
  if (journey.visibility !== 'public' && journey.owner_id !== userId) {
    const member = await QueryBuilder.from('journey_members')
      .where('journey_id = ? AND user_id = ?', journeyId, userId)
      .fetchOne();
    if (!member) return null;
  }
  // Journey accessible — on vérifie maintenant que la step appartient bien à cette journey
  return QueryBuilder.from<Step>('steps')
    .where('id = ? AND journey_id = ?', stepId, journeyId)
    .fetchOne();
}

// ─── Schémas de validation ────────────────────────────────────────────────────

// Même schéma pour create et update — le contenu est toujours obligatoire,
// pas de mise à jour partielle sur un commentaire
const createSchema = schema({ content: v.string({ minLen: 1, maxLen: 2000 }) });
const updateSchema = schema({ content: v.string({ minLen: 1, maxLen: 2000 }) });

// ─── Controllers ─────────────────────────────────────────────────────────────

/**
 * Liste tous les commentaires d'une step, dans l'ordre chronologique (les plus anciens d'abord)
 * pour reconstituer le fil de discussion naturellement.
 */
export const listComments: Controller = async (ctx) => {
  const step = await getAccessibleStep(
    ctx.params['stepId']!,
    ctx.params['journeyId']!,
    ctx.user!.id,
  );
  if (!step) return { status: 404, body: { error: 'Step not found', code: 'NOT_FOUND' } };

  const page = parseInt(ctx.query.get('page') ?? '1', 10) || 1;
  const perPage = Math.min(parseInt(ctx.query.get('per_page') ?? '20', 10) || 20, 100);

  const total = await QueryBuilder.from<Comment>('comments')
    .where('step_id = ?', step.id)
    .where('deleted_at IS NULL')  // on exclut les commentaires supprimés logiquement
    .count();

  const comments = await QueryBuilder.from<Comment>('comments')
    .where('step_id = ?', step.id)
    .where('deleted_at IS NULL')
    .orderBy('created_at', 'ASC')   // ordre chronologique — du plus ancien au plus récent
    .paginate(page, perPage)
    .fetch();

  return { status: 200, body: { data: comments, total, page, per_page: perPage } };
};

/**
 * Poste un commentaire sur une step. Tout utilisateur ayant accès à la journey
 * peut commenter — pas besoin d'être éditeur, les viewers aussi peuvent réagir.
 */
export const createComment: Controller = async (ctx) => {
  const step = await getAccessibleStep(
    ctx.params['stepId']!,
    ctx.params['journeyId']!,
    ctx.user!.id,
  );
  if (!step) return { status: 404, body: { error: 'Step not found', code: 'NOT_FOUND' } };

  const result = createSchema.validateOrFail(ctx.body);
  if (isFrameworkResponse(result)) return result;

  const comment = await insert<Comment>('comments', {
    step_id: step.id,
    author_id: ctx.user!.id,  // l'auteur est l'utilisateur qui fait la requête
    content: result.data.content,
  });

  // Notification temps réel — les clients abonnés à cette journey reçoivent
  // le nouveau commentaire sans avoir à poller l'API
  broadcastToJourney(step.journey_id, {
    type: 'new_comment',
    journey_id: step.journey_id,
    step_id: step.id,
    comment,
  });

  return { status: 201, body: comment };
};

/**
 * Modifie le contenu d'un commentaire. Réservé à l'auteur uniquement —
 * même le propriétaire de la journey ne peut pas éditer les commentaires des autres.
 */
export const updateComment: Controller = async (ctx) => {
  const step = await getAccessibleStep(
    ctx.params['stepId']!,
    ctx.params['journeyId']!,
    ctx.user!.id,
  );
  if (!step) return { status: 404, body: { error: 'Step not found', code: 'NOT_FOUND' } };

  const comment = await QueryBuilder.from<Comment>('comments')
    .where('id = ? AND step_id = ?', ctx.params['id']!, step.id)
    .where('deleted_at IS NULL')  // on ne peut pas modifier un commentaire supprimé
    .fetchOne();

  if (!comment) return { status: 404, body: { error: 'Comment not found', code: 'NOT_FOUND' } };
  // Vérification d'authorship stricte — pas de droit d'éditeur ici
  if (comment.author_id !== ctx.user!.id) {
    return { status: 403, body: { error: 'Forbidden', code: 'FORBIDDEN' } };
  }

  const result = updateSchema.validateOrFail(ctx.body);
  if (isFrameworkResponse(result)) return result;

  const updated = await update<Comment>('comments', {
    content: result.data.content,
    updated_at: new Date().toISOString(),
  }, { id: comment.id });

  return { status: 200, body: updated };
};

/**
 * Supprime un commentaire. Même logique que l'édition : auteur uniquement.
 * On pourrait envisager de laisser aussi le propriétaire de la journey supprimer
 * des commentaires (modération), mais ce n'est pas le cas pour l'instant.
 */
export const deleteComment: Controller = async (ctx) => {
  const step = await getAccessibleStep(
    ctx.params['stepId']!,
    ctx.params['journeyId']!,
    ctx.user!.id,
  );
  if (!step) return { status: 404, body: { error: 'Step not found', code: 'NOT_FOUND' } };

  const comment = await QueryBuilder.from<Comment>('comments')
    .where('id = ? AND step_id = ?', ctx.params['id']!, step.id)
    .where('deleted_at IS NULL')  // 404 si déjà supprimé
    .fetchOne();

  if (!comment) return { status: 404, body: { error: 'Comment not found', code: 'NOT_FOUND' } };
  if (comment.author_id !== ctx.user!.id) {
    return { status: 403, body: { error: 'Forbidden', code: 'FORBIDDEN' } };
  }

  // Suppression logique — l'historique des échanges a de la valeur dans un carnet partagé
  await update('comments', { deleted_at: new Date().toISOString() }, { id: comment.id });
  return { status: 204, format: 'empty' };
};
