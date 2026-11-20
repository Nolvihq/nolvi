import { basename } from "node:path";
import { Pool } from "pg";
import { resetPasswordCommand } from "./cli/reset-password";

// Point d'entrée des commandes d'exploitation : `node apps/api/dist/cli.js reset-password <email>`.
// Les résultats vont sur la sortie standard et l'erreur standard du terminal de l'opérateur, jamais dans
// les journaux de l'application. Démarrage seulement si exécuté directement (pas à l'import).

const EXIT_ERROR = 1;

async function run(args: string[]): Promise<number> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    process.stderr.write("DATABASE_URL est absente : impossible de joindre la base.\n");
    return EXIT_ERROR;
  }
  // Import tardif : @kessel/auth lit DATABASE_URL à la construction du module.
  const { auth, closeAuthPool } = await import("@kessel/auth");
  const db = new Pool({ connectionString: databaseUrl });
  try {
    return await resetPasswordCommand(args, {
      auth,
      db,
      env: process.env,
      out: (line) => process.stdout.write(`${line}\n`),
      err: (line) => process.stderr.write(`${line}\n`),
    });
  } finally {
    await db.end();
    await closeAuthPool();
  }
}

if (process.argv[1] && /^cli\.(js|ts)$/.test(basename(process.argv[1]))) {
  run(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error: unknown) => {
      process.stderr.write(`Échec de la commande : ${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(EXIT_ERROR);
    });
}
