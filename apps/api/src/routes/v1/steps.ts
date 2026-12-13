// ─── Routes steps (v1) ───────────────────────────────────────────────────────
// Gestion des étapes d'un carnet de voyage : CRUD + upload/récupération d'image.
// Les steps sont toujours dans le contexte d'une journey — on vérifie l'accès
// à la journey avant de toucher à n'importe quelle step.
//
// Comme les controllers ont besoin de config.uploadDir et config.uploadAllowedTypes,
// on utilise une factory function (makeStepRoutes) plutôt que des exports directs.

import {
  schema, v, isFrameworkResponse,
  QueryBuilder, insert, update, remove,
  handleUpload, serveFile,
} from '@nodejs-platform/framework';
import type { Controller } from '@nodejs-platform/framework';
import type { Config } from '@nodejs-platform/framework';

// ─── Types ────────────────────────────────────────────────────────────────────

type Step = {
  id: string;
  journey_id: string;
  author_id: string;
  title: string;
  content: string | null;
  location: string | null;
  latitude: number | null;
  longitude: number | null;
  step_date: string | null;
  image: string | null;
  position: number;    // ordre d'affichage dans la journey, géré manuellement
  created_at: string;
  updated_at: string;
};

// Version allégée de Journey — on n'a besoin que de l'accès et du propriétaire
type Journey = { id: string; owner_id: string; visibility: string };

// ─── Helpers d'autorisation ───────────────────────────────────────────────────

/**
 * Vérifie si l'utilisateur peut accéder à la journey parente d'une step.
 * Même logique que côté journeys : public, propriétaire ou membre invité.
 * On vérifie toujours la journey en premier — si elle n'existe pas, les steps
 * n'existent pas non plus du point de vue de l'API.
 */
async function getAccessibleJourney(journeyId: string, userId: string): Promise<Journey | null> {
  // Les steps d'une journey supprimée logiquement ne sont plus accessibles
  const journey = await QueryBuilder.from<Journey>('journeys')
    .where('id = ?', journeyId)
    .where('deleted_at IS NULL')
    .fetchOne();
  if (!journey) return null;
  if (journey.visibility === 'public') return journey;
  if (journey.owner_id === userId) return journey;
  const member = await QueryBuilder.from('journey_members')
    .where('journey_id = ? AND user_id = ?', journeyId, userId)
    .fetchOne();
  return member ? journey : null;
}

/**
 * Vérifie si l'utilisateur peut modifier la journey (et donc ses steps).
 * Propriétaire ou membre éditeur.
 */
async function canEditJourney(journey: Journey, userId: string): Promise<boolean> {
  if (journey.owner_id === userId) return true;
  const member = await QueryBuilder.from<{ role: string }>('journey_members')
    .where('journey_id = ? AND user_id = ?', journey.id, userId)
    .fetchOne();
  return member?.role === 'editor';
}

// ─── Schémas de validation ────────────────────────────────────────────────────

const createSchema = schema({
  title: v.string({ minLen: 1, maxLen: 200 }),
  content: v.string({ maxLen: 5000, optional: true }),
  location: v.string({ maxLen: 200, optional: true }),      // nom de lieu libre
  latitude: v.decimal({ min: -90, max: 90, optional: true }),
  longitude: v.decimal({ min: -180, max: 180, optional: true }),
  step_date: v.string({ optional: true }),                  // date ISO, pas de valeur par défaut
  position: v.int({ min: 0, optional: true }),
});

const updateSchema = schema({
  title: v.string({ minLen: 1, maxLen: 200, optional: true }),
  content: v.string({ maxLen: 5000, optional: true }),
  location: v.string({ maxLen: 200, optional: true }),
  latitude: v.decimal({ min: -90, max: 90, optional: true }),
  longitude: v.decimal({ min: -180, max: 180, optional: true }),
  step_date: v.string({ optional: true }),
  position: v.int({ min: 0, optional: true }),
});

// ─── Controllers ─────────────────────────────────────────────────────────────

/**
 * Factory qui ferme sur config pour accéder à uploadDir, uploadMaxSize et
 * uploadAllowedTypes dans les controllers d'upload sans les passer en paramètre.
 */
export function makeStepRoutes(config: Config) {
  /** Liste toutes les steps d'une journey, triées par position pour respecter l'ordre défini. */
  const listSteps: Controller = async (ctx) => {
    const journey = await getAccessibleJourney(ctx.params['journeyId']!, ctx.user!.id);
    if (!journey) return { status: 404, body: { error: 'Journey not found', code: 'NOT_FOUND' } };

    const steps = await QueryBuilder.from<Step>('steps')
      .where('journey_id = ?', journey.id)
      .orderBy('position', 'ASC')   // ordre de visite, pas chronologique
      .fetch();

    return { status: 200, body: steps };
  };

  /** Récupère une step précise. On joint la vérification journey_id dans le WHERE pour éviter
   *  d'exposer des steps d'autres journeys si quelqu'un devine un ID. */
  const getStep: Controller = async (ctx) => {
    const journey = await getAccessibleJourney(ctx.params['journeyId']!, ctx.user!.id);
    if (!journey) return { status: 404, body: { error: 'Journey not found', code: 'NOT_FOUND' } };

    const step = await QueryBuilder.from<Step>('steps')
      .where('id = ? AND journey_id = ?', ctx.params['id']!, journey.id)
      .fetchOne();

    if (!step) return { status: 404, body: { error: 'Step not found', code: 'NOT_FOUND' } };
    return { status: 200, body: step };
  };

  /**
   * Crée une nouvelle étape dans la journey. L'auteur est l'utilisateur connecté —
   * on le stocke séparément du propriétaire de la journey pour savoir qui a écrit quoi
   * dans le cas d'une journey collaborative.
   */
  const createStep: Controller = async (ctx) => {
    const journey = await getAccessibleJourney(ctx.params['journeyId']!, ctx.user!.id);
    if (!journey) return { status: 404, body: { error: 'Journey not found', code: 'NOT_FOUND' } };

    const editable = await canEditJourney(journey, ctx.user!.id);
    if (!editable) return { status: 403, body: { error: 'Forbidden', code: 'FORBIDDEN' } };

    const result = createSchema.validateOrFail(ctx.body);
    if (isFrameworkResponse(result)) return result;
    const { title, content, location, latitude, longitude, step_date, position } = result.data;

    const step = await insert<Step>('steps', {
      journey_id: journey.id,
      author_id: ctx.user!.id,
      title,
      content: content ?? null,
      location: location ?? null,
      latitude: latitude ?? null,
      longitude: longitude ?? null,
      step_date: step_date ?? null,
      position: position ?? 0,  // en fin de liste par défaut, le client peut réordonner ensuite
    });

    return { status: 201, body: step };
  };

  /** Met à jour une step. Vérifie à la fois l'accès à la journey et les droits d'écriture. */
  const updateStep: Controller = async (ctx) => {
    const journey = await getAccessibleJourney(ctx.params['journeyId']!, ctx.user!.id);
    if (!journey) return { status: 404, body: { error: 'Journey not found', code: 'NOT_FOUND' } };

    const step = await QueryBuilder.from<Step>('steps')
      .where('id = ? AND journey_id = ?', ctx.params['id']!, journey.id)
      .fetchOne();
    if (!step) return { status: 404, body: { error: 'Step not found', code: 'NOT_FOUND' } };

    const editable = await canEditJourney(journey, ctx.user!.id);
    if (!editable) return { status: 403, body: { error: 'Forbidden', code: 'FORBIDDEN' } };

    const result = updateSchema.validateOrFail(ctx.body);
    if (isFrameworkResponse(result)) return result;
    const changes = result.data as Record<string, unknown>;

    // Pas de changements réels dans le body — on évite une écriture inutile en DB
    if (Object.keys(changes).length === 0) return { status: 200, body: step };
    changes['updated_at'] = new Date().toISOString();

    const updated = await update<Step>('steps', changes, { id: step.id });
    return { status: 200, body: updated };
  };

  /** Supprime une step. Droits d'écriture suffisants (pas besoin d'être propriétaire). */
  const deleteStep: Controller = async (ctx) => {
    const journey = await getAccessibleJourney(ctx.params['journeyId']!, ctx.user!.id);
    if (!journey) return { status: 404, body: { error: 'Journey not found', code: 'NOT_FOUND' } };

    const step = await QueryBuilder.from<Step>('steps')
      .where('id = ? AND journey_id = ?', ctx.params['id']!, journey.id)
      .fetchOne();
    if (!step) return { status: 404, body: { error: 'Step not found', code: 'NOT_FOUND' } };

    const editable = await canEditJourney(journey, ctx.user!.id);
    if (!editable) return { status: 403, body: { error: 'Forbidden', code: 'FORBIDDEN' } };

    await remove('steps', { id: step.id });
    return { status: 204, format: 'empty' };
  };

  /**
   * Upload une image pour une step. Le fichier est reçu en multipart/form-data.
   * On délègue la validation de taille et de type MIME à handleUpload — le framework
   * rejette proprement avec les codes FILE_TOO_LARGE et INVALID_FILE_TYPE qu'on
   * convertit en 413/415 HTTP.
   */
  const uploadStepImage: Controller = async (ctx) => {
    const journey = await getAccessibleJourney(ctx.params['journeyId']!, ctx.user!.id);
    if (!journey) return { status: 404, body: { error: 'Journey not found', code: 'NOT_FOUND' } };

    const step = await QueryBuilder.from<Step>('steps')
      .where('id = ? AND journey_id = ?', ctx.params['id']!, journey.id)
      .fetchOne();
    if (!step) return { status: 404, body: { error: 'Step not found', code: 'NOT_FOUND' } };

    const editable = await canEditJourney(journey, ctx.user!.id);
    if (!editable) return { status: 403, body: { error: 'Forbidden', code: 'FORBIDDEN' } };

    try {
      const upload = await handleUpload(ctx.request, {
        uploadDir: config.uploadDir,
        maxSize: config.uploadMaxSize,
        allowedTypes: config.uploadAllowedTypes,
      });

      // On écrase l'ancienne image sans la supprimer du disque — à améliorer si
      // le stockage devient un problème (ajouter un job de nettoyage)
      await update('steps', { image: upload.filename, updated_at: new Date().toISOString() }, { id: step.id });
      return { status: 200, body: { filename: upload.filename } };
    } catch (err) {
      const e = err as { code?: string; message?: string };
      if (e.code === 'FILE_TOO_LARGE') return { status: 413, body: { error: e.message, code: e.code } };
      if (e.code === 'INVALID_FILE_TYPE') return { status: 415, body: { error: e.message, code: e.code } };
      throw err;  // erreur inattendue — on laisse le kernel la gérer en 500
    }
  };

  /**
   * Sert le fichier image d'une step directement depuis le disque.
   * serveFile gère les en-têtes Content-Type et les range requests.
   * On retourne format: 'empty' parce que serveFile a déjà écrit dans res.
   */
  const getStepImage: Controller = async (ctx) => {
    const journey = await getAccessibleJourney(ctx.params['journeyId']!, ctx.user!.id);
    if (!journey) return { status: 404, body: { error: 'Journey not found', code: 'NOT_FOUND' } };

    const step = await QueryBuilder.from<Step>('steps')
      .where('id = ? AND journey_id = ?', ctx.params['id']!, journey.id)
      .fetchOne();
    // Deux cas de 404 distincts : step introuvable ou step sans image uploadée
    if (!step || !step.image) return { status: 404, body: { error: 'Image not found', code: 'NOT_FOUND' } };

    await serveFile(ctx.response, config.uploadDir, step.image);
    return { status: 200, format: 'empty' };
  };

  return { listSteps, getStep, createStep, updateStep, deleteStep, uploadStepImage, getStepImage };
}
