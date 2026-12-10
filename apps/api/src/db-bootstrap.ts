import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "pg";

// Bootstrap de la base au démarrage du conteneur api (D-10, D-11).
//
// Le schéma est appliqué UNIQUEMENT par `prisma migrate deploy`. Les instances créées avant ce
// mécanisme (v1.2, schéma poussé sans historique) sont « baselinées » : on vérifie d'abord, par
// `migrate diff` contre un schéma v1.2 figé, que la base correspond bien à la v1.2, puis on marque
// les 14 migrations v1.2 comme appliquées (`migrate resolve --applied`) avant de lancer le deploy.
//
// Garde-fous :
//  - divergence (hors tables Better Auth) -> BaselineDivergenceError AVANT toute écriture ;
//  - baseline interrompue -> reprise idempotente (diff v1.2 vide + historique partiel) ;
//  - installation neuve interrompue (historique partiel mais diff v1.2 non vide) -> migrate deploy
//    simple, jamais de baseline (les migrations restantes doivent réellement s'exécuter).
// Les tables Better Auth ne sont pas dans schema.prisma : le diff veut les supprimer, on les ignore.

export type DatabaseState = "fresh" | "migrated" | "legacy" | "partial-baseline";

export interface BootstrapOptions {
  databaseUrl: string;
  dbPackageDir: string;
  prismaBin: string;
  log?: (msg: string) => void;
}

// Les plugins jwt et oauthProvider (phase 5, connecteurs MCP) ajoutent leurs propres tables.
export const BETTER_AUTH_TABLES = [
  "user",
  "session",
  "account",
  "member",
  "invitation",
  "verification",
  "jwks",
  "oauthClient",
  "oauthAccessToken",
  "oauthRefreshToken",
  "oauthConsent",
  // Better Auth 1.7 (oauth-provider) : tables ajoutées par sa migration, jamais décrites dans le schéma v1.2.
  "oauthResource",
  "oauthClientResource",
  "oauthClientAssertion",
  // Plugin @better-auth/sso (phase 2.2) : table créée par sa migration au démarrage de l'API.
  "ssoProvider",
];

const BASELINE_SCHEMA_PATH = "prisma/baseline/v1.2.schema.prisma";
const BASELINE_MIGRATIONS_FILE = ["prisma", "baseline", "migrations.txt"];
const ALREADY_RECORDED = /already recorded|P3008/;
const TABLE_STATEMENT = /^(?:DROP TABLE|ALTER TABLE)\s+(?:IF EXISTS\s+)?"([^"]+)"/i;
const INDEX_STATEMENT = /^DROP INDEX\s+(?:IF EXISTS\s+)?"([^"]+)"/i;

const DIVERGENCE_MESSAGE =
  "Le schéma de la base ne correspond pas au schéma v1.2 : démarrage refusé. " +
  "Voir UPGRADE.md (section « Upgrading a v1.2 instance »).";

export class BaselineDivergenceError extends Error {
  readonly statements: string[];

  constructor(statements: string[]) {
    super(`${DIVERGENCE_MESSAGE}\nÉcarts détectés :\n${statements.join(";\n")};`);
    this.name = "BaselineDivergenceError";
    this.statements = statements;
  }
}

function targetTable(statement: string): string | undefined {
  const table = TABLE_STATEMENT.exec(statement)?.[1];
  if (table) return table;
  // Index Prisma/Better Auth nommés `<table>_<colonnes>_idx|key`.
  return INDEX_STATEMENT.exec(statement)?.[1]?.split("_")[0];
}

/** Instructions DDL d'un script `migrate diff` qui ne visent pas une table Better Auth. */
export function filterBetterAuthStatements(script: string): string[] {
  return script
    .split(";")
    .map((chunk) =>
      chunk
        .split("\n")
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter((statement) => statement.length > 0)
    .filter((statement) => {
      const table = targetTable(statement);
      return table === undefined || !BETTER_AUTH_TABLES.includes(table);
    });
}

async function listAppliedMigrations(client: Client): Promise<string[]> {
  const res = await client.query<{ migration_name: string }>(
    `SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL`,
  );
  return res.rows.map((r) => r.migration_name);
}

export async function detectDatabaseState(client: Client, baselineNames: string[]): Promise<DatabaseState> {
  const probe = await client.query<{ has_history: boolean; has_business_tables: boolean }>(
    `SELECT to_regclass('"_prisma_migrations"') IS NOT NULL AS has_history,
            to_regclass('"Project"') IS NOT NULL AS has_business_tables`,
  );
  const { has_history: hasHistory, has_business_tables: hasBusinessTables } = probe.rows[0];
  if (!hasBusinessTables) return "fresh";
  const applied = hasHistory ? await listAppliedMigrations(client) : [];
  if (applied.length === 0) return "legacy";
  if (applied.some((name) => !baselineNames.includes(name))) return "migrated";
  return applied.length < baselineNames.length ? "partial-baseline" : "migrated";
}

function runPrisma(opts: BootstrapOptions, args: string[]): string {
  return execFileSync(process.execPath, [opts.prismaBin, ...args], {
    cwd: opts.dbPackageDir,
    env: { ...process.env, DATABASE_URL: opts.databaseUrl },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function migrateDeploy(opts: BootstrapOptions): void {
  opts.log?.(runPrisma(opts, ["migrate", "deploy"]));
}

function diffAgainstBaseline(opts: BootstrapOptions): string[] {
  const script = runPrisma(opts, [
    "migrate",
    "diff",
    "--from-config-datasource",
    "--to-schema",
    BASELINE_SCHEMA_PATH,
    "--script",
  ]);
  return filterBetterAuthStatements(script);
}

function markApplied(opts: BootstrapOptions, name: string): void {
  try {
    runPrisma(opts, ["migrate", "resolve", "--applied", name]);
  } catch (err: unknown) {
    const output = `${(err as { stdout?: string }).stdout ?? ""}${(err as { stderr?: string }).stderr ?? ""}`;
    if (!ALREADY_RECORDED.test(output)) throw err;
  }
}

async function replayPaymentKindBackfill(client: Client): Promise<void> {
  // Même instruction que la migration 20261018210100 (idempotente) : une instance v1.2 peut porter
  // des paiements de facture encore écrits en BALANCE.
  await client.query(
    `UPDATE "Payment" SET "kind" = $1::"PaymentKind" WHERE "invoiceId" IS NOT NULL AND "kind" = 'BALANCE'`,
    ["INVOICE"],
  );
}

/**
 * Balayage des paiements encaissés hors v1.3 (WR-03). La reprise de la migration 20261119120100 ne
 * marque que les paiements déjà PAID à `migrate deploy` ; un paiement que l'ancienne version passe
 * PAID ensuite garde `paidAt` NULL et `legacyUninvoiced` faux : ni facturé, ni compté. Le v1.3 écrit
 * toujours `paidAt` avec PAID (handleWebhookEvent), donc `paidAt IS NULL` ne vise que du code antérieur.
 * Idempotent. Renvoie le nombre de paiements rattachés aux acomptes historiques (DEP-04, C-03).
 * `legacySweptAt` distingue un paiement rattaché ici d'un paiement marqué par la migration : la garde
 * CR-01 s'en sert pour refuser un solde qui ne le déduit pas (G-03-1).
 */
export async function sweepUntrackedPaidPayments(client: Client): Promise<number> {
  // `invoiceId IS NULL` et `NOT EXISTS` écartent un paiement qui règle une facture ou que cite déjà
  // une facture d'acompte : le marquer legacy le compterait deux fois (DEP-03).
  const attached = await client.query(
    `UPDATE "Payment" p SET "paidAt" = p."updatedAt", "legacyUninvoiced" = true, "legacySweptAt" = now()
     WHERE p."status" = 'PAID' AND p."kind" IN ('DEPOSIT', 'BALANCE') AND p."paidAt" IS NULL
       AND p."legacyUninvoiced" = false AND p."invoiceId" IS NULL
       AND NOT EXISTS (SELECT 1 FROM "Invoice" i WHERE i."depositPaymentId" = p."id")`,
  );
  // Reprise C-05 de la migration, limitée aux lignes sans date d'encaissement.
  await client.query(`UPDATE "Payment" SET "paidAt" = "updatedAt" WHERE "status" = 'PAID' AND "paidAt" IS NULL`);
  return attached.rowCount ?? 0;
}

async function sweepAfterMigrate(opts: BootstrapOptions): Promise<void> {
  const client = new Client({ connectionString: opts.databaseUrl });
  await client.connect();
  try {
    const attached = await sweepUntrackedPaidPayments(client);
    if (attached > 0) {
      opts.log?.(
        `[db-bootstrap] ${attached} acompte(s) encaissé(s) par une version antérieure, rattaché(s) aux acomptes historiques`,
      );
    }
  } finally {
    await client.end();
  }
}

async function baselineLegacyDatabase(opts: BootstrapOptions, baselineNames: string[]): Promise<void> {
  const client = new Client({ connectionString: opts.databaseUrl });
  await client.connect();
  try {
    await replayPaymentKindBackfill(client);
    const applied = await listAppliedMigrations(client).catch(() => [] as string[]);
    for (const name of baselineNames.filter((n) => !applied.includes(n))) markApplied(opts, name);
  } finally {
    await client.end();
  }
  migrateDeploy(opts);
  await sweepAfterMigrate(opts);
}

function readBaselineNames(dbPackageDir: string): string[] {
  return readFileSync(resolve(dbPackageDir, ...BASELINE_MIGRATIONS_FILE), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

async function inspectState(opts: BootstrapOptions, baselineNames: string[]): Promise<DatabaseState> {
  const client = new Client({ connectionString: opts.databaseUrl });
  await client.connect();
  try {
    return await detectDatabaseState(client, baselineNames);
  } finally {
    await client.end();
  }
}

export async function bootstrapDatabase(opts: BootstrapOptions): Promise<{ state: DatabaseState | "baselined" }> {
  const baselineNames = readBaselineNames(opts.dbPackageDir);
  const state = await inspectState(opts, baselineNames);
  opts.log?.(`[db-bootstrap] état détecté : ${state}`);

  if (state === "fresh" || state === "migrated") {
    migrateDeploy(opts);
    await sweepAfterMigrate(opts);
    return { state };
  }

  const gaps = diffAgainstBaseline(opts);
  if (gaps.length > 0) {
    if (state === "legacy") throw new BaselineDivergenceError(gaps);
    // Installation neuve interrompue : les migrations restantes doivent réellement s'exécuter.
    migrateDeploy(opts);
    await sweepAfterMigrate(opts);
    return { state: "migrated" };
  }

  await baselineLegacyDatabase(opts, baselineNames);
  return { state: "baselined" };
}
