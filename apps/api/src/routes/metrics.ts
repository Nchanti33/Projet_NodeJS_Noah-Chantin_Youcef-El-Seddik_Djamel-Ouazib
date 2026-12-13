// ─── Route de métriques ───────────────────────────────────────────────────────
// Endpoint public qui expose des compteurs agrégés sur l'état de l'application.
// Utile pour le monitoring et pour la démonstration en soutenance.
// Les suppressions logiques (deleted_at) sont exclues des compteurs — on ne
// compte que ce qui est visible et actif dans l'application.

import { QueryBuilder } from '@nodejs-platform/framework';
import type { Controller } from '@nodejs-platform/framework';

/**
 * Retourne des statistiques globales sur le contenu de l'application.
 * Les 6 requêtes COUNT sont indépendantes — pas de transaction nécessaire,
 * une légère incohérence entre les compteurs est acceptable pour des métriques.
 */
export const getMetrics: Controller = async () => {
  const [totalUsers, totalJourneys, publicJourneys, privateJourneys, totalSteps, totalComments] =
    await Promise.all([
      QueryBuilder.from('users').count(),
      // On exclut les journeys supprimées logiquement des deux compteurs
      QueryBuilder.from('journeys').where('deleted_at IS NULL').count(),
      QueryBuilder.from('journeys').where('deleted_at IS NULL').where('visibility = ?', 'public').count(),
      QueryBuilder.from('journeys').where('deleted_at IS NULL').where('visibility = ?', 'private').count(),
      QueryBuilder.from('steps').count(),
      // Idem pour les commentaires supprimés logiquement
      QueryBuilder.from('comments').where('deleted_at IS NULL').count(),
    ]);

  return {
    status: 200,
    body: {
      users: { total: totalUsers },
      journeys: {
        total: totalJourneys,
        public: publicJourneys,
        private: privateJourneys,
      },
      steps: { total: totalSteps },
      comments: { total: totalComments },
    },
  };
};
