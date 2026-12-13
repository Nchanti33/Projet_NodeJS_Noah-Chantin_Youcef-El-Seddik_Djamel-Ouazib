// ─── CLI interactif — administration de l'application ────────────────────────
// Outil en ligne de commande pour inspecter et gérer la base de données
// sans passer par l'API HTTP. Utile pour le débogage, la démo en soutenance,
// et les opérations d'administration rapides.
//
// Lancement : npm run cli --workspace=apps/api
// Ou depuis le dossier apps/api : npx tsx src/cli.ts
//
// Commandes disponibles : help, stats, users, journeys, exit

import readline from 'node:readline';
import { initPool, closePool, QueryBuilder } from '@nodejs-platform/framework';

// ─── Connexion à la base ──────────────────────────────────────────────────────

const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  console.error('[cli] Erreur : variable DATABASE_URL non définie');
  process.exit(1);
}

initPool(DATABASE_URL);

// ─── Interface readline ───────────────────────────────────────────────────────

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  // Le prompt visible entre chaque saisie
  prompt: '\ncarnet> ',
});

// ─── Gestionnaires de commandes ───────────────────────────────────────────────

/**
 * Affiche les compteurs globaux de l'application — équivalent de GET /metrics
 * mais directement en DB, sans passer par le serveur HTTP.
 */
async function cmdStats(): Promise<void> {
  const [users, journeys, steps, comments] = await Promise.all([
    QueryBuilder.from('users').count(),
    QueryBuilder.from('journeys').where('deleted_at IS NULL').count(),
    QueryBuilder.from('steps').count(),
    QueryBuilder.from('comments').where('deleted_at IS NULL').count(),
  ]);

  console.log('\n── Statistiques ──────────────────────────');
  console.log(`  Utilisateurs  : ${users}`);
  console.log(`  Carnets       : ${journeys}`);
  console.log(`  Étapes        : ${steps}`);
  console.log(`  Commentaires  : ${comments}`);
  console.log('──────────────────────────────────────────');
}

/**
 * Liste les 20 derniers utilisateurs inscrits avec leur email et rôle.
 */
async function cmdUsers(): Promise<void> {
  const users = await QueryBuilder.from<{ id: string; username: string; email: string; role: string; created_at: string }>('users')
    .select('id', 'username', 'email', 'role', 'created_at')
    .orderBy('created_at', 'DESC')
    .limit(20)
    .fetch();

  if (users.length === 0) {
    console.log('\n  Aucun utilisateur en base.');
    return;
  }

  console.log(`\n── Utilisateurs (${users.length} affichés) ───────────────`);
  users.forEach((u) => {
    const date = new Date(u.created_at).toLocaleDateString('fr-FR');
    console.log(`  [${u.role.padEnd(5)}] ${u.username.padEnd(20)} ${u.email.padEnd(30)} inscrit le ${date}`);
  });
  console.log('──────────────────────────────────────────');
}

/**
 * Liste les 20 derniers carnets créés (non supprimés) avec leur visibilité
 * et le nombre d'étapes associées.
 */
async function cmdJourneys(): Promise<void> {
  const journeys = await QueryBuilder.from<{
    id: string;
    title: string;
    visibility: string;
    created_at: string;
    step_count: string;
  }>('journeys')
    .select(
      'id',
      'title',
      'visibility',
      'created_at',
      '(SELECT COUNT(*) FROM steps WHERE steps.journey_id = journeys.id) AS step_count',
    )
    .where('deleted_at IS NULL')
    .orderBy('created_at', 'DESC')
    .limit(20)
    .fetch();

  if (journeys.length === 0) {
    console.log('\n  Aucun carnet en base.');
    return;
  }

  console.log(`\n── Carnets (${journeys.length} affichés) ─────────────────`);
  journeys.forEach((j) => {
    const date = new Date(j.created_at).toLocaleDateString('fr-FR');
    const steps = parseInt(j.step_count, 10);
    const vis = j.visibility === 'public' ? '🌍' : '🔒';
    console.log(`  ${vis} ${j.title.padEnd(35)} ${steps} étape(s)  — créé le ${date}`);
  });
  console.log('──────────────────────────────────────────');
}

function cmdHelp(): void {
  console.log('\n── Commandes disponibles ─────────────────');
  console.log('  stats     — compteurs globaux (users, carnets, étapes, commentaires)');
  console.log('  users     — liste des 20 derniers utilisateurs');
  console.log('  journeys  — liste des 20 derniers carnets');
  console.log('  help      — affiche cette aide');
  console.log('  exit      — quitte le CLI proprement');
  console.log('──────────────────────────────────────────');
}

// ─── Boucle principale ────────────────────────────────────────────────────────

// Garde contre le double closePool si exit + close se déclenchent ensemble
let closing = false;

console.log('\n╔══════════════════════════════════════════╗');
console.log('║   Carnet de voyage — CLI administrateur  ║');
console.log('╚══════════════════════════════════════════╝');
console.log("  Tapez 'help' pour voir les commandes disponibles.");

rl.prompt();

rl.on('line', async (line) => {
  const cmd = line.trim().toLowerCase();

  try {
    switch (cmd) {
      case 'stats':
        await cmdStats();
        break;
      case 'users':
        await cmdUsers();
        break;
      case 'journeys':
        await cmdJourneys();
        break;
      case 'help':
      case '':
        cmdHelp();
        break;
      case 'exit':
      case 'quit':
        closing = true;
        console.log('\n[cli] Fermeture du pool DB…');
        await closePool();
        console.log('[cli] Au revoir !');
        rl.close();
        process.exit(0);
        break;
      default:
        console.log(`  Commande inconnue : "${cmd}". Tapez 'help' pour la liste.`);
    }
  } catch (err) {
    console.error('  [erreur]', err instanceof Error ? err.message : err);
  }

  rl.prompt();
});

// Ctrl+C ou fermeture du pipe — on ferme proprement
// Le guard `closing` évite un double closePool si l'utilisateur tape 'exit'
rl.on('close', async () => {
  if (closing) return;
  console.log('\n[cli] Connexion fermée.');
  await closePool();
  process.exit(0);
});
