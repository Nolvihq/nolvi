import { readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "./test-app";
import { signup, type TestApp } from "./test-helpers/time-fixtures";

// Installation neuve (critère de succès 3, PROD-03) : base vide -> migrate deploy seul (toutes les
// migrations versionnées) -> migrations Better Auth -> l'API démarre et répond. Postgres réel, aucun mock.

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, "../../../packages/shared/db/prisma/migrations");
const BOOT_TIMEOUT_MS = 180_000;
const BETTER_AUTH_TABLES = ["user", "session", "account", "member"];

describe("fresh-install: base vide -> migrate deploy -> Better Auth -> boot API", () => {
  let app: TestApp;

  beforeAll(async () => {
    app = await bootTestApp();
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
  }, BOOT_TIMEOUT_MS);

  it("toutes les migrations versionnées sont appliquées (finished_at non nul)", async () => {
    const dirs = readdirSync(migrationsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    const rows = await app.basePrisma.$queryRaw<{ migration_name: string }[]>`
      SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL`;
    expect(rows.map((r) => r.migration_name).sort()).toEqual([...dirs].sort());
  });

  it("les tables Better Auth existent", async () => {
    const rows = await app.basePrisma.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name IN ('user', 'session', 'account', 'member')`;
    expect(rows.map((r) => r.table_name).sort()).toEqual([...BETTER_AUTH_TABLES].sort());
  });

  it("GET /health répond 200", async () => {
    const res = await fetch(`${app.baseUrl}/health`);
    expect(res.status).toBe(200);
  });

  it("un signup réussit sur la base neuve", async () => {
    const user = await signup(app, "fresh-install");
    expect(user.userId).toBeTruthy();
  });
});
