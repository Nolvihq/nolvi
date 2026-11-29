import { createRequire } from "node:module";
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startPostgres } from "../../../../tests/setup/testcontainers";

// Rejeu de la CHAÎNE DE MIGRATIONS versionnées (Phase 5, T-05-03) — real Postgres, AUCUN mock.
// Toutes les specs appliquent désormais les migrations versionnées (D-11) ; ici on prouve en plus l'absence de dérive.
// On applique le SQL versionné (`migrate deploy`) sur une base vide puis on exige un diff vide contre schema.prisma.

const here = dirname(fileURLToPath(import.meta.url));
const packageDir = resolve(here, ".."); // packages/shared/db
const migrationsDir = resolve(packageDir, "prisma", "migrations");
const TIMER_MIGRATION = "20261018100000_v1_2_timer_ui";
const PAYMENT_KIND_BACKFILL_MIGRATION = "20261018210100_v1_2_payment_kind_invoice_backfill";
const PAYMENT_LINK_EXPIRY_BACKFILL_MIGRATION = "20261019120100_v1_3_payment_link_expiry_backfill";
const LEGAL_IDENTITY_DRAFT_BACKFILL_MIGRATION = "20261020120100_v1_3_legal_identity_draft_backfill";
const DEPOSIT_INVOICES_MIGRATION = "20261119120100_v1_3_deposit_invoices";
const SIGNUP_ONBOARDING_MIGRATION = "20261121120000_v1_3_signup_onboarding_rgpd";
const DATA_BACKFILL_MARKER = "-- reprise de données";

type BasePrisma = typeof import("./client").basePrisma;
type CloseDb = typeof import("./client").closeDb;

describe("migration-chain: migrate deploy sur Postgres vide = schema.prisma (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let prismaBin: string;

  beforeAll(async () => {
    pg = await startPostgres();

    const require = createRequire(import.meta.url);
    prismaBin = resolve(dirname(require.resolve("prisma/package.json")), "build", "index.js");
    execFileSync(process.execPath, [prismaBin, "migrate", "deploy"], {
      cwd: packageDir,
      env: { ...process.env, DATABASE_URL: pg.uri },
      stdio: "inherit",
    });

    process.env.DATABASE_URL = pg.uri;
    ({ basePrisma, closeDb } = await import("./client"));
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  it("chaque dossier de migration est appliqué (finished_at non nul), dont v1_2_timer_ui", async () => {
    const dirs = readdirSync(migrationsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    const rows = await basePrisma.$queryRaw<{ migration_name: string }[]>`
      SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL`;
    const applied = rows.map((r) => r.migration_name);
    expect(applied.sort()).toEqual([...dirs].sort());
    expect(applied).toContain(TIMER_MIGRATION);
  });

  it("diff vide entre la base migrée et schema.prisma (--exit-code = 0, pas de dérive)", () => {
    const res = spawnSync(
      process.execPath,
      [prismaBin, "migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--exit-code"],
      { cwd: packageDir, env: { ...process.env, DATABASE_URL: pg.uri }, encoding: "utf8" },
    );
    expect(res.status, `${res.stdout}${res.stderr}`).toBe(0);
  });

  it("la migration (pas un push) a rendu TimeEntry.description nullable et créé TimerSession", async () => {
    const nullable = await basePrisma.$queryRaw<{ is_nullable: string }[]>`
      SELECT is_nullable FROM information_schema.columns
      WHERE table_name = 'TimeEntry' AND column_name = 'description'`;
    expect(nullable[0]?.is_nullable).toBe("YES");

    const tables = await basePrisma.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'TimerSession'`;
    expect(tables).toHaveLength(1);
  });

  it("WR-03 : PaymentKind contient INVOICE et le backfill ne requalifie que les paiements liés à une facture", async () => {
    const labels = await basePrisma.$queryRaw<{ enumlabel: string }[]>`
      SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'PaymentKind' ORDER BY e.enumsortorder`;
    expect(labels.map((l) => l.enumlabel)).toEqual(["DEPOSIT", "BALANCE", "INVOICE"]);

    // État antérieur au correctif : un paiement de facture écrit en BALANCE, à côté d'un vrai solde
    // de projet (sans facture) et d'un acompte.
    await basePrisma.$executeRaw`
      INSERT INTO "organization" ("id", "name", "slug") VALUES ('org-wr03', 'Org WR-03', 'org-wr03')`;
    await basePrisma.$executeRaw`
      INSERT INTO "Invoice" ("id", "orgId", "updatedAt") VALUES ('inv-wr03', 'org-wr03', now())`;
    await basePrisma.$executeRaw`
      INSERT INTO "Payment" ("id", "orgId", "invoiceId", "stripePaymentIntentId", "kind", "status", "amountCents", "updatedAt")
      VALUES
        ('pay-invoice', 'org-wr03', 'inv-wr03', 'pi_wr03_invoice', 'BALANCE', 'PAID', 1200, now()),
        ('pay-balance', 'org-wr03', NULL, 'pi_wr03_balance', 'BALANCE', 'PENDING', 700, now()),
        ('pay-deposit', 'org-wr03', NULL, 'pi_wr03_deposit', 'DEPOSIT', 'PAID', 300, now())`;

    const backfill = readFileSync(
      resolve(migrationsDir, PAYMENT_KIND_BACKFILL_MIGRATION, "migration.sql"),
      "utf8",
    );
    await basePrisma.$executeRawUnsafe(backfill);

    const rows = await basePrisma.$queryRaw<{ id: string; kind: string }[]>`
      SELECT "id", "kind"::text AS "kind" FROM "Payment" WHERE "orgId" = 'org-wr03' ORDER BY "id"`;
    expect(rows).toEqual([
      { id: "pay-balance", kind: "BALANCE" },
      { id: "pay-deposit", kind: "DEPOSIT" },
      { id: "pay-invoice", kind: "INVOICE" },
    ]);
  });

  it("v1.3 : colonnes Payment.tokenExpiresAt/tokenRevokedAt/tokenKid et organization.contactEmail nullable", async () => {
    const rows = await basePrisma.$queryRaw<{ table_name: string; column_name: string; is_nullable: string }[]>`
      SELECT table_name, column_name, is_nullable FROM information_schema.columns
      WHERE (table_name = 'Payment' AND column_name IN ('tokenExpiresAt', 'tokenRevokedAt', 'tokenKid'))
         OR (table_name = 'organization' AND column_name = 'contactEmail')
      ORDER BY table_name, column_name`;
    expect(rows).toEqual([
      { table_name: "Payment", column_name: "tokenExpiresAt", is_nullable: "YES" },
      { table_name: "Payment", column_name: "tokenKid", is_nullable: "YES" },
      { table_name: "Payment", column_name: "tokenRevokedAt", is_nullable: "YES" },
      { table_name: "organization", column_name: "contactEmail", is_nullable: "YES" },
    ]);
  });

  it("D-04 : le backfill n'expire que les liens de facture non payés avec hash, +30 j, idempotent", async () => {
    await basePrisma.$executeRaw`
      INSERT INTO "organization" ("id", "name", "slug") VALUES ('org-d04', 'Org D-04', 'org-d04')`;
    await basePrisma.$executeRaw`
      INSERT INTO "Invoice" ("id", "orgId", "updatedAt") VALUES ('inv-d04', 'org-d04', now())`;
    await basePrisma.$executeRaw`
      INSERT INTO "Payment" ("id", "orgId", "invoiceId", "stripePaymentIntentId", "kind", "status", "amountCents", "paymentTokenHash", "updatedAt")
      VALUES
        ('d04-pending', 'org-d04', 'inv-d04', 'pi_d04_pending', 'INVOICE', 'PENDING', 100, 'hash-pending', now()),
        ('d04-paid', 'org-d04', 'inv-d04', 'pi_d04_paid', 'INVOICE', 'PAID', 100, 'hash-paid', now()),
        ('d04-deposit', 'org-d04', NULL, 'pi_d04_deposit', 'DEPOSIT', 'PENDING', 100, 'hash-deposit', now()),
        ('d04-nohash', 'org-d04', 'inv-d04', 'pi_d04_nohash', 'INVOICE', 'PENDING', 100, NULL, now())`;

    const backfill = readFileSync(
      resolve(migrationsDir, PAYMENT_LINK_EXPIRY_BACKFILL_MIGRATION, "migration.sql"),
      "utf8",
    );
    await basePrisma.$executeRawUnsafe(backfill);

    type Row = { id: string; expiresAt: Date | null; inWindow: boolean | null };
    const read = () =>
      basePrisma.$queryRaw<Row[]>`
        SELECT "id", "tokenExpiresAt" AS "expiresAt",
               ("tokenExpiresAt" BETWEEN now() + interval '29 days' AND now() + interval '31 days') AS "inWindow"
        FROM "Payment" WHERE "orgId" = 'org-d04' ORDER BY "id"`;
    const first = await read();
    expect(first.map((r) => [r.id, r.expiresAt !== null])).toEqual([
      ["d04-deposit", false],
      ["d04-nohash", false],
      ["d04-paid", false],
      ["d04-pending", true],
    ]);
    expect(first.find((r) => r.id === "d04-pending")?.inWindow).toBe(true);

    await basePrisma.$executeRawUnsafe(backfill);
    const second = await read();
    expect(second.find((r) => r.id === "d04-pending")?.expiresAt).toEqual(
      first.find((r) => r.id === "d04-pending")?.expiresAt,
    );
  });

  it("v1.3 P2 : colonnes identité légale", async () => {
    const rows = await basePrisma.$queryRaw<{ table_name: string; column_name: string; is_nullable: string }[]>`
      SELECT table_name, column_name, is_nullable FROM information_schema.columns
      WHERE (table_name = 'organization' AND column_name IN ('siren', 'siret', 'vatOnDebits', 'defaultOperationCategory', 'routingAddress'))
         OR (table_name = 'ClientOrg' AND column_name IN ('isPublicEntity', 'routingAddress'))
         OR (table_name = 'Invoice' AND column_name IN ('operationCategory', 'deliveryAddress'))
      ORDER BY table_name, column_name`;
    expect(rows).toEqual([
      { table_name: "ClientOrg", column_name: "isPublicEntity", is_nullable: "NO" },
      { table_name: "ClientOrg", column_name: "routingAddress", is_nullable: "YES" },
      { table_name: "Invoice", column_name: "deliveryAddress", is_nullable: "YES" },
      { table_name: "Invoice", column_name: "operationCategory", is_nullable: "YES" },
      { table_name: "organization", column_name: "defaultOperationCategory", is_nullable: "NO" },
      { table_name: "organization", column_name: "routingAddress", is_nullable: "YES" },
      { table_name: "organization", column_name: "siret", is_nullable: "YES" },
      { table_name: "organization", column_name: "vatOnDebits", is_nullable: "NO" },
    ]);

    const labels = await basePrisma.$queryRaw<{ enumlabel: string }[]>`
      SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'OperationCategory' ORDER BY e.enumsortorder`;
    expect(labels.map((l) => l.enumlabel)).toEqual(["GOODS", "SERVICES", "MIXED"]);

    await basePrisma.$executeRaw`
      INSERT INTO "organization" ("id", "name", "slug") VALUES ('org-p2cols', 'Org P2', 'org-p2cols')`;
    await basePrisma.$executeRaw`
      INSERT INTO "Invoice" ("id", "orgId", "updatedAt") VALUES ('inv-p2cols', 'org-p2cols', now())`;
    const org = await basePrisma.$queryRaw<{ vatOnDebits: boolean; category: string }[]>`
      SELECT "vatOnDebits", "defaultOperationCategory"::text AS "category" FROM "organization" WHERE "id" = 'org-p2cols'`;
    expect(org).toEqual([{ vatOnDebits: false, category: "SERVICES" }]);
    const inv = await basePrisma.$queryRaw<{ category: string | null }[]>`
      SELECT "operationCategory"::text AS "category" FROM "Invoice" WHERE "id" = 'inv-p2cols'`;
    expect(inv).toEqual([{ category: "SERVICES" }]);
  });

  it("D-07 : le backfill ne pose SERVICES que sur les brouillons, idempotent", async () => {
    await basePrisma.$executeRaw`
      INSERT INTO "organization" ("id", "name", "slug") VALUES ('org-d07', 'Org D-07', 'org-d07')`;
    await basePrisma.$executeRaw`
      INSERT INTO "Invoice" ("id", "orgId", "status", "operationCategory", "updatedAt")
      VALUES
        ('inv-d07-draft', 'org-d07', 'DRAFT', NULL, now()),
        ('inv-d07-issued', 'org-d07', 'ISSUED', NULL, now())`;

    const backfill = readFileSync(
      resolve(migrationsDir, LEGAL_IDENTITY_DRAFT_BACKFILL_MIGRATION, "migration.sql"),
      "utf8",
    );
    await basePrisma.$executeRawUnsafe(backfill);
    await basePrisma.$executeRawUnsafe(backfill);

    const rows = await basePrisma.$queryRaw<{ id: string; category: string | null }[]>`
      SELECT "id", "operationCategory"::text AS "category" FROM "Invoice" WHERE "orgId" = 'org-d07' ORDER BY "id"`;
    expect(rows).toEqual([
      { id: "inv-d07-draft", category: "SERVICES" },
      { id: "inv-d07-issued", category: null },
    ]);
  });

  it("v1.3 P3 : InvoiceSource contient DEPOSIT et les colonnes d'acompte existent", async () => {
    const labels = await basePrisma.$queryRaw<{ enumlabel: string }[]>`
      SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'InvoiceSource' ORDER BY e.enumsortorder`;
    expect(labels.map((l) => l.enumlabel)).toContain("DEPOSIT");

    const emailLabels = await basePrisma.$queryRaw<{ enumlabel: string }[]>`
      SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'DepositEmailStatus' ORDER BY e.enumsortorder`;
    expect(emailLabels.map((l) => l.enumlabel)).toEqual(["PENDING", "SENT", "FAILED", "NO_SMTP", "NO_RECIPIENT"]);

    const rows = await basePrisma.$queryRaw<{ table_name: string; column_name: string; is_nullable: string }[]>`
      SELECT table_name, column_name, is_nullable FROM information_schema.columns
      WHERE (table_name = 'Payment' AND column_name IN ('paidAt', 'legacyUninvoiced', 'legacySweptAt'))
         OR (table_name = 'Invoice' AND column_name IN ('depositPaymentId', 'depositSnapshot', 'priorInvoiceRefs', 'depositSelection', 'depositEmailStatus', 'depositEmailAt', 'issuedBeforeDepositCutover'))
         OR (table_name = 'InvoiceLine' AND column_name IN ('depositInvoiceId', 'depositPaymentId'))
      ORDER BY table_name, column_name`;
    expect(rows).toEqual([
      { table_name: "Invoice", column_name: "depositEmailAt", is_nullable: "YES" },
      { table_name: "Invoice", column_name: "depositEmailStatus", is_nullable: "YES" },
      { table_name: "Invoice", column_name: "depositPaymentId", is_nullable: "YES" },
      { table_name: "Invoice", column_name: "depositSelection", is_nullable: "YES" },
      { table_name: "Invoice", column_name: "depositSnapshot", is_nullable: "YES" },
      { table_name: "Invoice", column_name: "issuedBeforeDepositCutover", is_nullable: "NO" },
      { table_name: "Invoice", column_name: "priorInvoiceRefs", is_nullable: "YES" },
      { table_name: "InvoiceLine", column_name: "depositInvoiceId", is_nullable: "YES" },
      { table_name: "InvoiceLine", column_name: "depositPaymentId", is_nullable: "YES" },
      { table_name: "Payment", column_name: "legacySweptAt", is_nullable: "YES" },
      { table_name: "Payment", column_name: "legacyUninvoiced", is_nullable: "NO" },
      { table_name: "Payment", column_name: "paidAt", is_nullable: "YES" },
    ]);
  });

  it("v1.3 P3 : la reprise ne marque que les acomptes PAID et les factures émises, rejouable", async () => {
    await basePrisma.$executeRaw`
      INSERT INTO "organization" ("id", "name", "slug") VALUES ('org-p3dep', 'Org P3', 'org-p3dep')`;
    await basePrisma.$executeRaw`
      INSERT INTO "Invoice" ("id", "orgId", "status", "updatedAt")
      VALUES
        ('inv-p3-issued', 'org-p3dep', 'ISSUED', now()),
        ('inv-p3-draft', 'org-p3dep', 'DRAFT', now())`;
    await basePrisma.$executeRaw`
      INSERT INTO "Payment" ("id", "orgId", "stripePaymentIntentId", "kind", "status", "amountCents", "updatedAt")
      VALUES
        ('p3-dep-paid', 'org-p3dep', 'pi_p3_dep_paid', 'DEPOSIT', 'PAID', 100, now() - interval '2 days'),
        ('p3-inv-paid', 'org-p3dep', 'pi_p3_inv_paid', 'INVOICE', 'PAID', 100, now() - interval '3 days'),
        ('p3-dep-pending', 'org-p3dep', 'pi_p3_dep_pending', 'DEPOSIT', 'PENDING', 100, now())`;

    const sql = readFileSync(resolve(migrationsDir, DEPOSIT_INVOICES_MIGRATION, "migration.sql"), "utf8");
    const markerAt = sql.indexOf(DATA_BACKFILL_MARKER);
    expect(markerAt).toBeGreaterThan(-1);
    const backfill = sql.slice(markerAt);
    await basePrisma.$executeRawUnsafe(backfill);
    await basePrisma.$executeRawUnsafe(backfill);

    type PaymentRow = { id: string; legacy: boolean; hasPaidAt: boolean; paidAtIsUpdatedAt: boolean; hasSweptAt: boolean };
    const payments = await basePrisma.$queryRaw<PaymentRow[]>`
      SELECT "id", "legacyUninvoiced" AS "legacy", ("paidAt" IS NOT NULL) AS "hasPaidAt",
             ("paidAt" = "updatedAt") AS "paidAtIsUpdatedAt", ("legacySweptAt" IS NOT NULL) AS "hasSweptAt"
      FROM "Payment" WHERE "orgId" = 'org-p3dep' ORDER BY "id"`;
    expect(payments).toEqual([
      { id: "p3-dep-paid", legacy: true, hasPaidAt: true, paidAtIsUpdatedAt: true, hasSweptAt: false },
      { id: "p3-dep-pending", legacy: false, hasPaidAt: false, paidAtIsUpdatedAt: null, hasSweptAt: false },
      { id: "p3-inv-paid", legacy: false, hasPaidAt: true, paidAtIsUpdatedAt: true, hasSweptAt: false },
    ]);

    const invoices = await basePrisma.$queryRaw<{ id: string; cutover: boolean }[]>`
      SELECT "id", "issuedBeforeDepositCutover" AS "cutover" FROM "Invoice" WHERE "orgId" = 'org-p3dep' ORDER BY "id"`;
    expect(invoices).toEqual([
      { id: "inv-p3-draft", cutover: false },
      { id: "inv-p3-issued", cutover: true },
    ]);
  });

  it("v1.3 P4 : colonnes organization, enums et tables d'inscription, d'usage et d'export", async () => {
    const columns = await basePrisma.$queryRaw<{ column_name: string; is_nullable: string; column_default: string | null }[]>`
      SELECT column_name, is_nullable, column_default FROM information_schema.columns
      WHERE table_name = 'organization' AND column_name IN ('onboardingCompletedAt', 'aiEnabled', 'invoiceExportEnabled')
      ORDER BY column_name`;
    expect(columns).toEqual([
      { column_name: "aiEnabled", is_nullable: "NO", column_default: "true" },
      { column_name: "invoiceExportEnabled", is_nullable: "NO", column_default: "false" },
      { column_name: "onboardingCompletedAt", is_nullable: "YES", column_default: null },
    ]);

    const enums = await basePrisma.$queryRaw<{ typname: string; enumlabel: string }[]>`
      SELECT t.typname, e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname IN ('LegalDocumentKind', 'UsageKind', 'OrgExportKind', 'OrgExportStatus', 'OrgExportDelivery')
      ORDER BY t.typname, e.enumsortorder`;
    const byType = new Map<string, string[]>();
    for (const row of enums) byType.set(row.typname, [...(byType.get(row.typname) ?? []), row.enumlabel]);
    expect(Object.fromEntries(byType)).toEqual({
      LegalDocumentKind: ["TERMS", "PRIVACY"],
      OrgExportDelivery: ["ATTACHMENT", "LINK"],
      OrgExportKind: ["RGPD", "INVOICES"],
      OrgExportStatus: ["PENDING", "RUNNING", "DONE", "FAILED"],
      UsageKind: ["AI", "PDF"],
    });

    const tables = await basePrisma.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name IN ('LegalAcceptance', 'UsageCounter', 'OrgExport', 'InstanceState')
      ORDER BY table_name`;
    expect(tables.map((t) => t.table_name)).toEqual(["InstanceState", "LegalAcceptance", "OrgExport", "UsageCounter"]);
  });

  it("v1.3 P4 D-06b : la reprise pose onboardingCompletedAt sur les orgs existantes, rejouable, sans autre écriture", async () => {
    await basePrisma.$executeRaw`
      INSERT INTO "organization" ("id", "name", "slug")
      VALUES ('org-p4-a', 'Org P4 A', 'org-p4-a'), ('org-p4-b', 'Org P4 B', 'org-p4-b')`;
    await basePrisma.$executeRaw`
      UPDATE "organization" SET "onboardingCompletedAt" = NULL WHERE "id" IN ('org-p4-a', 'org-p4-b')`;

    type Row = { id: string; done: boolean; name: string; aiEnabled: boolean; exportEnabled: boolean };
    const read = () =>
      basePrisma.$queryRaw<Row[]>`
        SELECT "id", ("onboardingCompletedAt" IS NOT NULL) AS "done", "name", "aiEnabled" AS "aiEnabled",
               "invoiceExportEnabled" AS "exportEnabled"
        FROM "organization" WHERE "id" IN ('org-p4-a', 'org-p4-b') ORDER BY "id"`;
    expect((await read()).map((r) => r.done)).toEqual([false, false]);

    const sql = readFileSync(resolve(migrationsDir, SIGNUP_ONBOARDING_MIGRATION, "migration.sql"), "utf8");
    const markerAt = sql.indexOf(DATA_BACKFILL_MARKER);
    expect(markerAt).toBeGreaterThan(-1);
    const backfill = sql.slice(markerAt);
    await basePrisma.$executeRawUnsafe(backfill);
    const first = await basePrisma.$queryRaw<{ id: string; at: Date }[]>`
      SELECT "id", "onboardingCompletedAt" AS "at" FROM "organization" WHERE "id" IN ('org-p4-a', 'org-p4-b') ORDER BY "id"`;
    await basePrisma.$executeRawUnsafe(backfill);
    const second = await basePrisma.$queryRaw<{ id: string; at: Date }[]>`
      SELECT "id", "onboardingCompletedAt" AS "at" FROM "organization" WHERE "id" IN ('org-p4-a', 'org-p4-b') ORDER BY "id"`;

    expect(await read()).toEqual([
      { id: "org-p4-a", done: true, name: "Org P4 A", aiEnabled: true, exportEnabled: false },
      { id: "org-p4-b", done: true, name: "Org P4 B", aiEnabled: true, exportEnabled: false },
    ]);
    expect(first.every((r) => r.at instanceof Date)).toBe(true);
    expect(second).toEqual(first);
  });

  it("v1.3 P5 : colonnes mcpEnabled, ApiKey.userId, QuoteLine.needsReview, tables McpConnection/McpAudit et enum McpToolOutcome", async () => {
    const columns = await basePrisma.$queryRaw<
      { table_name: string; column_name: string; is_nullable: string; column_default: string | null }[]
    >`
      SELECT table_name, column_name, is_nullable, column_default FROM information_schema.columns
      WHERE (table_name = 'organization' AND column_name = 'mcpEnabled')
         OR (table_name = 'ApiKey' AND column_name = 'userId')
         OR (table_name = 'QuoteLine' AND column_name = 'needsReview')
      ORDER BY table_name, column_name`;
    expect(columns).toEqual([
      { table_name: "ApiKey", column_name: "userId", is_nullable: "YES", column_default: null },
      { table_name: "QuoteLine", column_name: "needsReview", is_nullable: "NO", column_default: "false" },
      { table_name: "organization", column_name: "mcpEnabled", is_nullable: "NO", column_default: "true" },
    ]);

    const tables = await basePrisma.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name IN ('McpConnection', 'McpAudit')
      ORDER BY table_name`;
    expect(tables.map((t) => t.table_name)).toEqual(["McpAudit", "McpConnection"]);

    const labels = await basePrisma.$queryRaw<{ enumlabel: string }[]>`
      SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'McpToolOutcome' ORDER BY e.enumsortorder`;
    expect(labels.map((l) => l.enumlabel)).toEqual([
      "OK",
      "REFUSED_SCOPE",
      "REFUSED_ROLE",
      "VALIDATION_ERROR",
      "NOT_FOUND",
      "ERROR",
    ]);

    // D-03 : une connexion = un (org, utilisateur, application), une seule org.
    const unique = await basePrisma.$queryRaw<{ columns: string[] }[]>`
      SELECT array_agg(a.attname::text ORDER BY k.ord) AS "columns"
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indrelid
      JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord) ON true
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
      WHERE c.relname = 'McpConnection' AND i.indisunique AND NOT i.indisprimary
      GROUP BY i.indexrelid`;
    expect(unique).toEqual([{ columns: ["orgId", "userId", "clientId"] }]);
  });

  it("v1.3 P5 : supprimer l'organisation supprime ses connexions d'assistants et son journal MCP (cascade)", async () => {
    await basePrisma.$executeRaw`
      INSERT INTO "organization" ("id", "name", "slug") VALUES ('org-p5-casc', 'Org P5', 'org-p5-casc')`;
    await basePrisma.$executeRaw`
      INSERT INTO "McpConnection" ("id", "orgId", "userId", "clientId", "clientName", "readOnly")
      VALUES ('p5-conn', 'org-p5-casc', 'user-1', 'client-1', 'Assistant test', true)`;
    await basePrisma.$executeRaw`
      INSERT INTO "McpAudit" ("id", "orgId", "userId", "connectionId", "tool", "outcome")
      VALUES ('p5-audit', 'org-p5-casc', 'user-1', 'p5-conn', 'list_clients', 'OK')`;

    await expect(
      basePrisma.$executeRaw`
        INSERT INTO "McpConnection" ("id", "orgId", "userId", "clientId", "clientName", "readOnly")
        VALUES ('p5-conn-dup', 'org-p5-casc', 'user-1', 'client-1', 'Doublon', false)`,
    ).rejects.toThrow();

    await basePrisma.$executeRaw`DELETE FROM "organization" WHERE "id" = 'org-p5-casc'`;
    const conns = await basePrisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS "n" FROM "McpConnection" WHERE "orgId" = 'org-p5-casc'`;
    const audits = await basePrisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS "n" FROM "McpAudit" WHERE "orgId" = 'org-p5-casc'`;
    expect(conns).toEqual([{ n: 0 }]);
    expect(audits).toEqual([{ n: 0 }]);
  });
});
