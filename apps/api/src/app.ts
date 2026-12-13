// ─── Composition de l'application ────────────────────────────────────────────
// Tout le câblage des routes et middlewares globaux passe par ici.
// C'est intentionnellement séparé de main.ts pour pouvoir instancier le router
// dans les tests sans démarrer de vrai serveur HTTP.

import {
  createRouter,
  useGlobal,
  createLoggingMiddleware,
  createRateLimitMiddleware,
  createCompressionMiddleware,
  createCorsMiddleware,
} from '@nodejs-platform/framework';
import type { Config } from '@nodejs-platform/framework';
import { requireAuth } from './middleware/auth.ts';
import { makeAuthRoutes } from './routes/v1/auth.ts';
import {
  listJourneys,
  getJourney,
  createJourney,
  updateJourney,
  deleteJourney,
  addMember,
  removeMember,
} from './routes/v1/journeys.ts';
import { makeStepRoutes } from './routes/v1/steps.ts';
import {
  listComments,
  createComment,
  updateComment,
  deleteComment,
} from './routes/v1/comments.ts';
import { makeUserRoutes, logout } from './routes/v1/users.ts';
import { listJourneysV2, getJourneyV2 } from './routes/v2/journeys.ts';
import { getMetrics } from './routes/metrics.ts';

/**
 * Enregistre les middlewares globaux et toutes les routes de l'API.
 * Les middlewares globaux s'appliquent à chaque requête quelle que soit la route —
 * l'ordre compte : logging d'abord pour tout capturer, rate-limit ensuite pour
 * bloquer tôt, puis compression et CORS.
 */
export function buildRouter(config: Config) {
  // Middlewares globaux — appliqués à toutes les requêtes, dans cet ordre précis
  useGlobal(createLoggingMiddleware());
  useGlobal(createRateLimitMiddleware(config.rateLimit.max, config.rateLimit.windowMs));
  useGlobal(createCompressionMiddleware());
  useGlobal(createCorsMiddleware(config.corsOrigins, config.corsEnabled));

  const router = createRouter();

  // makeAuthRoutes et makeStepRoutes ont besoin de la config (jwtSecret, uploadDir…)
  // donc on les instancie ici plutôt que de les exporter directement
  const auth = makeAuthRoutes(config);
  const steps = makeStepRoutes(config);
  const users = makeUserRoutes(config);

  // ── Health ────────────────────────────────────────────────────────────────
  // Route sans version ni auth — utilisée par les load balancers et les checks de déploiement
  router.get('/health', async () => ({ status: 200, body: { status: 'ok' } }));

  // ── Metrics ───────────────────────────────────────────────────────────────
  // Compteurs agrégés publics — monitoring et démonstration en soutenance
  router.get('/metrics', getMetrics);

  // ── V1 ────────────────────────────────────────────────────────────────────
  router.version('v1', (r) => {
    // Auth — routes publiques, pas besoin de token sauf pour /me
    r.group({ prefix: '/auth', name: 'auth' }, (g) => {
      g.post('/register', auth.register).name('register');
      g.post('/login', auth.login).name('login');
      // /me est la seule route d'auth qui exige un token valide
      g.get('/me', auth.me, requireAuth(config.jwtSecret)).name('me');
      // Logout stateless — confirme au client qu'il peut jeter son token
      g.post('/logout', logout, requireAuth(config.jwtSecret)).name('logout');
    });

    // Toutes les routes journeys partagent le même middleware d'auth — on le crée
    // une seule fois pour ne pas recréer la closure à chaque enregistrement de route
    const authMiddleware = requireAuth(config.jwtSecret);

    // Profil utilisateur — PATCH pour les champs texte, POST pour l'avatar binaire
    r.group({ prefix: '/users', middlewares: [authMiddleware], name: 'users' }, (g) => {
      g.patch('/me', users.updateProfile).name('update-profile');
      g.post('/me/avatar', users.uploadAvatar).name('upload-avatar');
    });

    r.group({ prefix: '/journeys', middlewares: [authMiddleware], name: 'journeys' }, (g) => {
      g.get('/', listJourneys).name('list');
      g.post('/', createJourney).name('create');
      g.get('/{id}', getJourney).name('get');
      g.put('/{id}', updateJourney).name('update');
      g.delete('/{id}', deleteJourney).name('delete');

      // Membres — uniquement le propriétaire peut gérer les accès
      g.group({ prefix: '/{id}/members', name: 'members' }, (m) => {
        m.post('/', addMember).name('add');
        m.delete('/{userId}', removeMember).name('remove');
      });

      // Steps imbriquées sous la journey — le journeyId est dans les params de l'URL
      g.group({ prefix: '/{journeyId}/steps', name: 'steps' }, (s) => {
        s.get('/', steps.listSteps).name('list');
        s.post('/', steps.createStep).name('create');
        s.get('/{id}', steps.getStep).name('get');
        s.put('/{id}', steps.updateStep).name('update');
        s.delete('/{id}', steps.deleteStep).name('delete');
        s.post('/{id}/image', steps.uploadStepImage).name('upload-image');
        s.get('/{id}/image', steps.getStepImage).name('get-image');

        // Commentaires imbriqués sous la step — deux niveaux d'imbrication dans l'URL
        s.group({ prefix: '/{stepId}/comments', name: 'comments' }, (c) => {
          c.get('/', listComments).name('list');
          c.post('/', createComment).name('create');
          c.put('/{id}', updateComment).name('update');
          c.delete('/{id}', deleteComment).name('delete');
        });
      });
    });
  });

  // ── V2 ────────────────────────────────────────────────────────────────────
  // V2 enrichit la liste des journeys avec des stats agrégées (nb de steps,
  // membres, username du propriétaire) — tout le reste reste en V1 pour l'instant
  router.version('v2', (r) => {
    const authMiddleware = requireAuth(config.jwtSecret);

    r.group({ prefix: '/journeys', middlewares: [authMiddleware], name: 'journeys' }, (g) => {
      g.get('/', listJourneysV2).name('list');
      // Détail enrichi : journey + steps ordonnées + commentaires en un seul appel
      g.get('/{id}', getJourneyV2).name('get');
    });
  });

  return router;
}
