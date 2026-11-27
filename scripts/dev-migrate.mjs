import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { migrateTsxEnv } from "./dev-migrate-env.mjs";

// Migration DB pour dev local (host) — équivalent de apps/api/docker-entrypoint.sh mais ciblant
// le Postgres exposé sur localhost:5433 (docker-compose.override.yml) via .env.local.
//
//   1/2 prisma generate -> génère le client Prisma + types Kysely (requis au runtime API).
//   2/2 migrations      -> apps/api/src/migrate-entrypoint.ts (même point d'entrée que Docker) :
//                          migrate deploy + baseline, puis Better Auth additif.
//                          Code 2 = schéma divergent : arrêt immédiat, voir UPGRADE.md.
//                          Code 3 = configuration invalide (BETTER_AUTH_URL, DATABASE_URL) : arrêt immédiat.
//
// Usage : node scripts/dev-migrate.mjs   (ou : pnpm dev:db)

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");

function loadEnvFile(path) {
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const eq = t.indexOf("=");
      if (eq === -1) continue;
      const key = t.slice(0, eq).trim();
      let val = t.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
        val = val.slice(1, -1);
      if (!(key in process.env)) process.env[key] = val;
    }
  } catch {}
}

// .env.local gagne sur .env (DATABASE_URL -> localhost:5433).
loadEnvFile(resolve(repoRoot, ".env.local"));
loadEnvFile(resolve(repoRoot, ".env"));

if (!process.env.DATABASE_URL) {
  console.error("[dev-migrate] DATABASE_URL absent (.env.local / .env)");
  process.exit(1);
}
console.log(`[dev-migrate] cible: ${process.env.DATABASE_URL.replace(/:[^:@/]+@/, ":***@")}`);

const dbDir = resolve(repoRoot, "packages/shared/db");
const npx = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

function run(label, args, cwd) {
  console.log(`\n[dev-migrate] ${label}`);
  const r = spawnSync(npx, args, { cwd, env: process.env, stdio: "inherit", shell: true });
  if (r.status !== 0) {
    console.error(`[dev-migrate] ÉCHEC: ${label}`);
    process.exit(r.status ?? 1);
  }
}

// 1. génère le client Prisma + types Kysely
run("1/2 prisma generate", ["exec", "prisma", "generate"], dbDir);

// 2. migrations. runMigrations() de Better Auth lance ses CREATE TABLE en parallèle : collision
// possible de type composite Postgres -> on relance jusqu'à 8 passes (idempotent), cf. entrypoint.
let ok = false;
for (let i = 1; i <= 8; i++) {
  console.log(`
[dev-migrate] 2/2 migrations (passe ${i}/8)`);
  // L'environnement de tsx (alias @kessel/*, G-07-1 RC-B) vient de dev-migrate-env.mjs, que tests/dev-migrate-tsx.spec.ts rejoue.
  const r = spawnSync(npx, ["exec", "tsx", "apps/api/src/migrate-entrypoint.ts"], {
    cwd: repoRoot,
    env: migrateTsxEnv({ repoRoot, dbDir, baseEnv: process.env }),
    stdio: "inherit",
    shell: true,
  });
  if (r.status === 0) {
    ok = true;
    break;
  }
  if (r.status === 2) {
    console.error("[dev-migrate] ÉCHEC: schéma divergent, arrêt (voir UPGRADE.md)");
    process.exit(2);
  }
  // 3 = MIGRATE_CONFIG_EXIT_CODE (apps/api/src/config/migration-config.ts) : ce script ne l'importe pas, il tourne avant tsx.
  if (r.status === 3) {
    console.error("[dev-migrate] ÉCHEC: configuration invalide (variable nommée ci-dessus), arrêt");
    process.exit(3);
  }
  console.log("[dev-migrate] passe incomplète (collision type parallèle), relance...");
}
if (!ok) {
  console.error("[dev-migrate] ÉCHEC: migrations non convergées en 8 passes");
  process.exit(1);
}

console.log("\n[dev-migrate] OK — DB prête (schéma métier + tables auth).");
