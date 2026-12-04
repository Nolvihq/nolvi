// Secrets d'exemple refusés en production (D-14). Une instance lancée après `cp .env.example .env` aurait sinon
// un JWT de portail forgeable, une clé de webhook connue, un secret de webhook Stripe connu ou un mot de passe de
// base connu. Les valeurs listées ici sont publiques de toute façon : elles figurent dans le dépôt.
//
// Comme migration-config.ts, ce module n'importe aucun paquet partagé (voir l'en-tête de migration-config.ts) :
// migrate-config-guard.ts l'exécute sous tsx avant @nolvi/auth. L'import de StartupConfigError forme un cycle
// avec migration-config.ts, sans risque : aucun des deux modules n'utilise l'autre au chargement.
import { StartupConfigError } from "./migration-config";

export const PUBLISHED_SECRET_VALUES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  // .env.example (valeur actuelle) puis la valeur de test fixée par ci.yml et test-app.ts.
  BETTER_AUTH_SECRET: Object.freeze(["changeme-generate-a-32-byte-hex-secret", "test-secret-not-for-prod-min32-padding"]),
  // .env.example puis ci.yml et test-app.ts.
  PORTAL_JWT_SECRET: Object.freeze([
    "change-me-portal-secret-min-32-characters-long",
    "test-portal-secret-32chars-minimum-ok",
  ]),
  // 64 « a » : .env.example, ci.yml et test-app.ts.
  WEBHOOK_ENCRYPTION_KEY: Object.freeze(["a".repeat(64)]),
  // Vide dans .env.example ; valeur de test de ci.yml et test-app.ts.
  PAYMENT_LINK_SECRET: Object.freeze(["test-payment-link-secret-min-32-chars-ok"]),
  // .env.example.
  STRIPE_WEBHOOK_SECRET: Object.freeze(["whsec_xxx"]),
  // .env.example racine et apps/api/.env.example.
  MINIO_SECRET_KEY: Object.freeze(["changeme-minio"]),
  // .env.example racine et apps/api/.env.example.
  SIGNING_P12_PASSPHRASE: Object.freeze(["changeme-p12-passphrase"]),
});

// Mots de passe de DATABASE_URL publiés : la valeur actuelle de .env.example et une plus ancienne de son historique.
export const PUBLISHED_DATABASE_PASSWORDS: readonly string[] = Object.freeze(["changeme-postgres", "kessel"]);

// MINIO_ROOT_PASSWORD (« changeme-minio » dans .env.example) n'est pas gardé non plus : le conteneur api ne le reçoit
// pas, seul MinIO le lit. Un opérateur qui crée une clé d'accès dédiée et garde le mot de passe racine d'exemple passe
// donc cette garde (MinIO reste sur le réseau interne de compose). docs/self-hosting.md demande de le remplacer.
// POSTGRES_PASSWORD est couvert indirectement : il figure dans DATABASE_URL, et une valeur différente ne se connecte pas.

// STRIPE_SECRET_KEY et ANTHROPIC_API_KEY ne sont pas refusées : une clé factice n'ouvre aucun accès, et une
// instance sans Stripe doit démarrer avec la clé d'exemple exigée par env.validation.ts.

function databasePassword(url: string): string | undefined {
  try {
    return decodeURIComponent(new URL(url).password);
  } catch {
    // URL illisible : ce n'est pas le rôle de cette garde, Prisma la refusera avec son propre message.
    return undefined;
  }
}

// Noms des variables dont la valeur est publiée, triés. Ne renvoie jamais de valeur.
export function findPublishedSecrets(env: Record<string, string | undefined>): string[] {
  // En mode local le pilote disque n'utilise pas MINIO_SECRET_KEY : sa valeur d'exemple ne protège rien, on ne la refuse pas.
  const isLocalStorage = (env.STORAGE_DRIVER ?? "").trim() === "local";
  const found = Object.entries(PUBLISHED_SECRET_VALUES)
    .filter(([key]) => !(isLocalStorage && key === "MINIO_SECRET_KEY"))
    .filter(([key, refused]) => refused.includes((env[key] ?? "").trim()))
    .map(([key]) => key);
  const url = (env.DATABASE_URL ?? "").trim();
  const password = url === "" ? undefined : databasePassword(url);
  if (password !== undefined && PUBLISHED_DATABASE_PASSWORDS.includes(password)) {
    found.push("DATABASE_URL");
  }
  return found.sort();
}

// Le message nomme les variables, jamais leurs valeurs (DATABASE_URL porte des identifiants).
export function assertNoPublishedSecrets(env: Record<string, string | undefined>): void {
  const keys = findPublishedSecrets(env);
  if (keys.length === 0) return;
  throw new StartupConfigError(
    `Secrets d'exemple refusés en production : ${keys.join(", ")}. Ces valeurs sont publiques ; générez-les avec \`node scripts/init-env.mjs\` ou les commandes indiquées dans .env.example.`,
  );
}
