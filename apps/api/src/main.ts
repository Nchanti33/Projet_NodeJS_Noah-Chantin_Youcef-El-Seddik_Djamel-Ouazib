// ─── Point d'entrée de l'API ──────────────────────────────────────────────────
// L'ordre des appels ici est important :
//   1. Charger la config (variables d'env, valeurs par défaut)
//   2. Ouvrir le pool DB (synchrone — pas encore de requêtes)
//   3. Enregistrer toutes les routes dans le router global
//   4. Démarrer le serveur HTTP → récupérer l'instance http.Server
//   5. Attacher le serveur WebSocket au même port via l'événement Upgrade
// Si on démarre le serveur avant d'initialiser la DB, les premières requêtes
// qui arrivent pendant le warmup pourraient planter sans pool disponible.

import { loadConfig, createKernel } from '@nodejs-platform/framework';
import { setupDatabase } from './db/client.ts';
import { buildRouter } from './app.ts';
import { setupWebSocket } from './ws/index.ts';

const config = loadConfig();

setupDatabase(config.database);
buildRouter(config);

const kernel = createKernel({ config });

// start() retourne l'instance http.Server — on la passe au module WebSocket
// pour qu'il s'y accroche sans ouvrir un second port
const httpServer = await kernel.start();
setupWebSocket(httpServer, config);
