# Carnet de voyage partagé

Framework HTTP Node.js pur TypeScript et application métier de carnets de voyage, construits en monorepo sans dépendances framework externes.

**Équipe.** Noah Chantin, Miloudi Youcef El Seddik, Djamel Ouazib.

---

## Ce que le sujet exige

Le sujet impose la construction d'un framework HTTP from scratch, sans Express, Fastify, ou tout autre framework existant. Le code est divisé en deux zones strictement séparées, le framework dans `packages/framework` qui ne connaît rien du domaine métier, et l'application dans `apps/api` qui utilise uniquement les exports du framework.

**Kernel.** Le kernel gère le cycle de vie complet. Il valide la configuration au démarrage et refuse de lancer le serveur si une variable requise est absente. Il ouvre le pool PostgreSQL, enregistre les routes, démarre le serveur HTTP, et ferme proprement les connexions actives sur `SIGINT` et `SIGTERM`.

**Configuration.** Toutes les variables d'environnement sont lues en un seul endroit dans `packages/framework/src/config/index.ts`. Aucune valeur par défaut n'est autorisée pour les secrets.

**Routeur.** Les routes utilisent la syntaxe `{param}` et non `:param`. Les routes statiques sont prioritaires sur les dynamiques même si déclarées après. Une route inexistante retourne 404, un mauvais verbe HTTP retourne 405 avec le header `Allow`. Les routes sont nommées et l'URL peut être générée depuis le nom et les paramètres. Les groupes de routes sont imbriquables avec un préfixe, des middlewares, et un préfixe de nom.

**Versionnement.** Les routes v1 et v2 coexistent dans la même application. La version par défaut est configurable. Sans préfixe de version dans l'URL, la requête est dirigée vers la version par défaut.

**Middlewares.** Le modèle est en oignon, le contrôle revient au middleware après le retour du contrôleur. L'ordre d'exécution est globaux, puis groupe de l'extérieur vers l'intérieur, puis route. Trois middlewares sont obligatoires. Le rate limiting fonctionne par IP avec fenêtre glissante par expiration et renvoie 429 avec le header `Retry-After`. Le logging enregistre la durée, l'IP, l'URL, le user-agent, le statut, et le nom de route résolu. La compression supporte deflate, gzip, et brotli, négociée via `Accept-Encoding`, avec un seuil de taille minimum et le header `Vary`.

**Validation.** La bibliothèque de validation est entièrement maison, zéro dépendance externe. Le type en sortie du validateur est identique au type en entrée du contrôleur. Les erreurs retournent 422 avec le détail champ par champ. L'objet renvoyé contient uniquement les clés déclarées dans le schéma.

**Query Builder.** Maison, pour PostgreSQL via `pg`. Les valeurs passent toujours par des paramètres liés, jamais concaténées dans le texte SQL. Les noms de colonnes et critères de tri sont validés par liste blanche côté application. L'API du Query Builder ne permet pas de passer du SQL brut.

**Upload et fichiers.** Le répertoire, la taille maximale, et les types autorisés sont configurés. Le nom du fichier est toujours généré par le framework, jamais pris du client. L'upload et le service de fichiers fonctionnent en streaming, sans charger l'intégralité du fichier en mémoire. L'accès est limité au répertoire configuré par `resolveInside`, toute tentative de sortir du répertoire retourne 400.

**Sécurité.** Les tokens JWT sont signés et vérifiés avec expiration. Les mots de passe sont hachés avec bcrypt à coût explicite. Le mot de passe n'est jamais stocké, loggué, ni retourné. Un token absent ou invalide retourne 401. Un rôle insuffisant retourne 403. Une ressource inexistante retourne 404 même pour les utilisateurs non autorisés, pour ne pas révéler son existence. En production, les erreurs internes retournent un message générique sans stack trace.

**Tests.** Couverture 100% avec vitest, seuil bloquant sur toutes les métriques. Les tests sont isolés, le registre de routes et les middlewares globaux sont remis à zéro entre chaque test. Seul le framework est couvert, pas le code métier.

**Build.** TypeScript strict sans exception, zéro fichier JavaScript dans les sources. Le type-checking avec `tsc --noEmit` est une étape séparée du build. Le build de production utilise rolldown. Le développement utilise tsx en watch mode.

**Déploiement.** Docker multi-stage avec Traefik et Let's Encrypt pour le HTTPS automatique. Le conteneur tourne en utilisateur non-root. L'arrêt est gracieux, les requêtes en cours sont terminées et le pool de base de données est fermé avant la sortie du processus.

**Bonus.** Le WebSocket permet de recevoir les nouveaux commentaires en temps réel sur un carnet ouvert. Le CLI readline permet à un administrateur de consulter les statistiques, la liste des utilisateurs, et la liste des carnets depuis le terminal.

---

## Justification des choix

**Monorepo npm.** Le sujet l'impose. Les packages se référencent via le protocole workspace npm sans publication externe, ce qui permet d'importer `@nodejs-platform/framework` depuis l'API exactement comme une dépendance publiée.

**bcryptjs.** Le sujet autorise bcryptjs explicitement dans la liste des dépendances de production. `node:crypto` propose `scrypt` et `pbkdf2` mais le sujet précise bcrypt, bcryptjs est donc le seul choix conforme.

**Traefik.** Traefik gère le renouvellement des certificats Let's Encrypt automatiquement via ACME, sans cron ni manipulation manuelle des fichiers de certificat. La configuration passe entièrement par les labels Docker Compose, ce qui évite un fichier de configuration séparé.

**Fenêtre glissante par expiration.** Le sujet interdit les minuteries fixes et exige une fenêtre glissante. Chaque requête enregistre un timestamp avec un `setTimeout` individuel qui l'expire seul. Il n'y a pas de boucle de nettoyage périodique, ce qui est explicitement interdit par le sujet.

**Streaming pour les fichiers.** Le sujet interdit de charger un fichier entièrement en mémoire. L'upload utilise `node:stream` `pipeline` directement depuis le body de la requête HTTP vers le fichier de destination.

**Suppressions logiques sur journeys et comments.** Les carnets et commentaires ont un champ `deleted_at`. Les étapes sont supprimées physiquement car leur historique isolé n'a pas de valeur métier autonome.

**v2 avec un seul aller-retour.** Le détail d'un carnet en v2 retourne le carnet, ses étapes, et les commentaires de chaque étape en un seul appel HTTP. En v1, le client doit enchaîner plusieurs requêtes pour obtenir le même résultat.

**Token JWT en query string pour le WebSocket.** Le handshake WebSocket ne supporte pas l'envoi du header `Authorization`. Le token est passé en paramètre de l'URL de connexion et vérifié immédiatement à la connexion.

---

## Lancer l'application

### Prérequis

Node.js 22 ou supérieur, Docker, et Docker Compose.

### Installation

```bash
git clone https://github.com/Nchanti33/Projet_NodeJS_Noah-Chantin_Youcef-El-Seddik_Djamel-Ouazib.git
cd Projet_NodeJS_Noah-Chantin_Youcef-El-Seddik_Djamel-Ouazib
npm install
```

### Configuration

Copier le fichier d'exemple et renseigner les valeurs.

```bash
cp .env.example .env
```

Contenu minimal du fichier `.env` pour un lancement en local.

```
JWT_SECRET=carnet-de-voyage-jwt-secret-super-long-32chars
POSTGRES_PASSWORD=devpassword
API_HOST=api.localhost
ACME_EMAIL=votre.email@example.com
DATABASE_URL=postgres://app:devpassword@localhost:5432/carnet
```

### Démarrage avec Docker

```bash
docker compose up -d
```

Vérifier que les trois services sont en cours d'exécution.

```bash
docker compose ps
```

Vérifier que l'API répond.

```bash
curl localhost:3000/health
```

La réponse attendue est `{"status":"ok"}`.

### Peupler la base de données

Le script seed insère 5 utilisateurs, 12 carnets, 37 étapes, et 34 commentaires de démonstration.

```bash
node --env-file=.env node_modules/tsx/dist/cli.mjs apps/api/src/seed.ts
```

### Développement local sans Docker

Pour lancer l'API localement, PostgreSQL doit tourner sur le port 5432 et la variable `DATABASE_URL` doit pointer vers cette instance.

```bash
node --env-file=.env node_modules/tsx/dist/cli.mjs apps/api/src/main.ts
```

---

## Tester l'application

### Tests automatiques du framework

```bash
npm test
```

202 tests couvrant l'intégralité du framework avec seuil de couverture bloquant à 100%.

### Type-checking

```bash
npm run typecheck
```

Vérifie les deux workspaces, `packages/framework` et `apps/api`, sans produire de fichier de sortie.

### Tests manuels avec curl

Connexion et récupération du token dans une variable.

```bash
TOKEN=$(curl -s -X POST localhost:3000/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"alice@example.com","password":"password123"}' \
  | grep -o '"token":"[^"]*"' | cut -d'"' -f4)
```

Liste des carnets en v1 avec pagination.

```bash
curl localhost:3000/v1/journeys -H "Authorization: Bearer $TOKEN"
```

Liste des carnets en v2 avec tags, auteur, et compteurs agrégés.

```bash
curl localhost:3000/v2/journeys -H "Authorization: Bearer $TOKEN"
```

Détail complet d'un carnet en v2, étapes et commentaires inclus en un seul appel.

```bash
JOURNEY_ID=$(curl -s localhost:3000/v1/journeys \
  -H "Authorization: Bearer $TOKEN" \
  | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4)

curl "localhost:3000/v2/journeys/$JOURNEY_ID" -H "Authorization: Bearer $TOKEN"
```

Métriques globales de l'application.

```bash
curl localhost:3000/metrics
```

Inscription d'un nouvel utilisateur.

```bash
curl -X POST localhost:3000/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"nouveau@example.com","username":"nouveau","password":"motdepasse"}'
```

Création d'un carnet.

```bash
curl -X POST localhost:3000/v1/journeys \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"title":"Mon carnet","description":"Description","visibility":"public"}'
```

Vérification du refus sans token.

```bash
curl localhost:3000/v1/journeys
```

La réponse attendue est `{"error":"Unauthorized","code":"UNAUTHORIZED"}` avec un statut 401.

### CLI administrateur

Le CLI est un outil readline interactif. Les commandes disponibles sont `stats`, `users`, `journeys`, `help`, et `exit`.

```bash
node --env-file=.env node_modules/tsx/dist/cli.mjs apps/api/src/cli.ts
```

### WebSocket, notifications temps réel

La connexion WebSocket passe le JWT en paramètre de l'URL. `npx wscat` permet de tester depuis le terminal.

```bash
npx wscat -c "ws://localhost:3000/ws?token=$TOKEN"
```

Une fois connecté, s'abonner à un carnet pour recevoir les nouveaux commentaires en temps réel.

```
> {"type":"subscribe","journey_id":"JOURNEY_ID_ICI"}
```

Poster un commentaire depuis une autre session pour déclencher la notification.

```bash
STEP_ID=$(curl -s "localhost:3000/v1/journeys/$JOURNEY_ID/steps" \
  -H "Authorization: Bearer $TOKEN" \
  | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4)

curl -X POST "localhost:3000/v1/journeys/$JOURNEY_ID/steps/$STEP_ID/comments" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"content":"Commentaire en temps réel."}'
```

---

## Déploiement VPS

Le déploiement sur un serveur VPS avec nom de domaine et HTTPS n'a pas été réalisé faute de disponibilité d'un serveur au moment de la soutenance. Ce choix n'impacte pas la conformité technique du projet.

Toute l'infrastructure nécessaire est en place et fonctionnelle. Le `compose.yaml` inclut Traefik configuré avec Let's Encrypt et redirection automatique HTTP vers HTTPS. Le `Dockerfile` est multi-stage avec un conteneur non-root. Le health check Docker fait échouer le déploiement si l'API ne répond pas. Le `JWT_SECRET` est absent du dépôt et chargé exclusivement par variable d'environnement. Le mot de passe PostgreSQL n'a aucune valeur par défaut, il est obligatoirement fourni au démarrage.

Le fichier `.env` est listé dans `.gitignore` et n'est jamais commité, les secrets `JWT_SECRET` et `POSTGRES_PASSWORD` ne figurent donc à aucun moment dans l'historique git. Le fichier `.env.example` fourni dans le dépôt contient uniquement des valeurs fictives et sert de modèle sans exposer aucun secret réel.

Le déploiement sur un VPS se résume à copier le dépôt sur le serveur, renseigner le fichier `.env` avec le domaine et les secrets, et lancer `docker compose up -d`. La configuration Traefik gère le certificat automatiquement sans intervention manuelle.

En local, l'application tourne intégralement sous Docker avec les trois services, l'API sur le port 3000, PostgreSQL, et Traefik. Toutes les fonctionnalités sont démontrables, l'authentification JWT, les carnets v1 et v2, les étapes, les commentaires, l'upload de fichiers, le WebSocket temps réel, et le CLI administrateur.

---

## Comptes de démonstration

Les comptes suivants sont disponibles après avoir lancé le seed.

| Email | Mot de passe | Rôle |
|---|---|---|
| alice@example.com | password123 | admin |
| bob@example.com | password123 | user |
| clara@example.com | password123 | user |
| david@example.com | password123 | user |
| emma@example.com | password123 | user |
