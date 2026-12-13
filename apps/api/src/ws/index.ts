// ─── Serveur WebSocket — notifications temps réel ────────────────────────────
// On s'accroche au serveur HTTP existant via l'événement Upgrade HTTP —
// même port 3000, même processus, zéro configuration réseau supplémentaire.
//
// Protocole côté client :
//   1. Connexion : ws://host/ws?token=<JWT>
//   2. Abonnement : envoyer { type: 'subscribe', journey_id: '...' }
//   3. Réception  : { type: 'new_comment', journey_id, step_id, comment }
//
// L'authentification se fait au moment de la connexion via le JWT en query param.
// Les headers Authorization ne sont pas disponibles lors du handshake WebSocket.

import { WebSocketServer, WebSocket } from 'ws';
import type { Server } from 'node:http';
import { verifyToken } from '@nodejs-platform/framework';
import type { Config } from '@nodejs-platform/framework';

// ─── Registre des abonnements ─────────────────────────────────────────────────

// Pour chaque journey, on garde un Set des sockets connectées et abonnées.
// On utilise un Map plutôt qu'un objet pour la gestion propre des clés dynamiques.
const rooms = new Map<string, Set<WebSocket>>();

// ─── Setup ───────────────────────────────────────────────────────────────────

/**
 * Attache le serveur WebSocket au serveur HTTP existant.
 * L'option `path` restreint le WebSocket à /ws — les autres URLs HTTP
 * continuent d'être traitées normalement par le kernel.
 */
export function setupWebSocket(server: Server, config: Config): WebSocketServer {
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws, req) => {
    // Extraction du JWT depuis la query string — seul moyen côté WS
    const url = new URL(req.url ?? '/', `http://localhost`);
    const token = url.searchParams.get('token');

    if (!token) {
      ws.close(1008, 'Token required');
      return;
    }

    try {
      verifyToken(token, config.jwtSecret);
    } catch {
      // Token invalide ou expiré — code 1008 = "Policy Violation"
      ws.close(1008, 'Invalid or expired token');
      return;
    }

    // Confirmation que la connexion est bien authentifiée
    ws.send(JSON.stringify({ type: 'connected' }));

    // ── Messages entrants ──────────────────────────────────────────────────
    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString()) as { type?: string; journey_id?: string };

        if (msg.type === 'subscribe' && msg.journey_id) {
          // Abonnement à une journey — le client recevra les events de cette salle
          if (!rooms.has(msg.journey_id)) rooms.set(msg.journey_id, new Set());
          rooms.get(msg.journey_id)!.add(ws);
          ws.send(JSON.stringify({ type: 'subscribed', journey_id: msg.journey_id }));
        }

        if (msg.type === 'unsubscribe' && msg.journey_id) {
          // Désabonnement explicite — plus nécessaire de pousser des events
          rooms.get(msg.journey_id)?.delete(ws);
          ws.send(JSON.stringify({ type: 'unsubscribed', journey_id: msg.journey_id }));
        }
      } catch {
        // Message non-JSON ou structure inattendue — on ignore sans couper la connexion
      }
    });

    // ── Nettoyage à la déconnexion ─────────────────────────────────────────
    // Si on ne nettoie pas, les Sets gardent des références vers des sockets mortes
    ws.on('close', () => {
      rooms.forEach((clients) => clients.delete(ws));
    });
  });

  return wss;
}

// ─── Diffusion ────────────────────────────────────────────────────────────────

/**
 * Pousse un événement JSON à tous les clients abonnés à une journey.
 * Les sockets pas encore OPEN (connexion en cours ou fermée) sont ignorées.
 * Appelé depuis les controllers après chaque action qui mérite une notification.
 */
export function broadcastToJourney(journeyId: string, event: Record<string, unknown>): void {
  const clients = rooms.get(journeyId);
  if (!clients || clients.size === 0) return;

  const msg = JSON.stringify(event);
  clients.forEach((ws) => {
    // On vérifie readyState pour éviter d'écrire sur une socket en train de fermer
    if (ws.readyState === WebSocket.OPEN) ws.send(msg);
  });
}
