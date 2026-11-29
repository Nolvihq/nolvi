#!/usr/bin/env node
// Environnement de dev en une commande (D-10) : prérequis, dépendances, fichiers d'environnement, services compose
// (Postgres, Redis, MinIO, Mailpit), migrations par scripts/dev-migrate.mjs, seed.
//   pnpm dev:setup [--with-facturx]
// Relançable : un fichier d'environnement existant n'est jamais réécrit, les migrations convergent et le seed
// ne duplique rien. Aucune valeur n'est affichée : seulement « créé » ou « conservé » et une empreinte SHA-256.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildEnvLocal, checkPrerequisites, setupSteps } from "./dev-setup-lib.mjs";
import { generateSecrets, renderEnv } from "./env-secrets.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ENV_FILE = resolve(repoRoot, ".env");
const ENV_LOCAL_FILE = resolve(repoRoot, ".env.local");
const IS_WINDOWS = process.platform === "win32";
const HEALTH_ATTEMPTS = 60;
const HEALTH_DELAY_MS = 2000;
const DIGEST_LENGTH = 12;

function log(message) {
  console.log(`[dev-setup] ${message}`);
}

function fail(message, code = 1) {
  console.error(`[dev-setup] ÉCHEC : ${message}`);
  process.exit(code);
}

// pnpm est un script .cmd sous Windows (comme dans dev-migrate.mjs) ; docker et node se lancent sans shell,
// sinon cmd.exe garderait les apostrophes d'un argument comme --format.
function spawnCommand(command, options = {}) {
  const [program, ...args] = command.split(" ");
  const base = { cwd: repoRoot, stdio: "inherit", ...options };
  if (program === "pnpm") return spawnSync(IS_WINDOWS ? "pnpm.cmd" : "pnpm", args, { ...base, shell: IS_WINDOWS });
  if (program === "node") return spawnSync(process.execPath, args, base);
  return spawnSync(program, args, base);
}

function succeeds(program, args) {
  const result = spawnSync(program, args, { cwd: repoRoot, stdio: "ignore" });
  return result.status === 0;
}

// Même lecture que dev-migrate.mjs et esbuild.dev.mjs : KEY=VALUE, commentaires ignorés, guillemets retirés.
function parseEnvText(text) {
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
      value = value.slice(1, -1);
    values[trimmed.slice(0, eq).trim()] = value;
  }
  return values;
}

function digest(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, DIGEST_LENGTH);
}

// « wx » : création exclusive, un fichier apparu entre-temps n'est pas écrasé.
function writeIfAbsent(path, buildContent) {
  if (existsSync(path)) return "conservé";
  try {
    writeFileSync(path, buildContent(), { flag: "wx", mode: 0o600 });
    return "créé";
  } catch (err) {
    if (err.code === "EEXIST") return "conservé";
    throw err;
  }
}

function prepareEnvFiles() {
  const mainState = writeIfAbsent(ENV_FILE, () =>
    renderEnv(readFileSync(resolve(repoRoot, ".env.example"), "utf8"), generateSecrets(randomBytes)),
  );
  log(`.env ${mainState} (sha256 ${digest(ENV_FILE)})`);
  const main = parseEnvText(readFileSync(ENV_FILE, "utf8"));
  const missing = ["POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB"].filter((key) => !main[key]);
  if (missing.length > 0) fail(`.env ne définit pas ${missing.join(", ")} : complétez-le ou supprimez-le puis relancez.`);
  const localState = writeIfAbsent(ENV_LOCAL_FILE, () => buildEnvLocal(main));
  log(`.env.local ${localState} (sha256 ${digest(ENV_LOCAL_FILE)})`);
}

// Le shell gagne, puis .env.local, puis .env : même priorité que dev-migrate.mjs et l'API de dev.
function hostEnv() {
  const main = parseEnvText(readFileSync(ENV_FILE, "utf8"));
  const local = parseEnvText(readFileSync(ENV_LOCAL_FILE, "utf8"));
  return { ...main, ...local, ...process.env };
}

function waitForPostgres() {
  for (let attempt = 1; attempt <= HEALTH_ATTEMPTS; attempt++) {
    const result = spawnSync("docker", ["compose", "ps", "postgres", "--format", "{{.Health}}"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    if (result.status === 0 && result.stdout.trim() === "healthy") return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, HEALTH_DELAY_MS);
  }
  fail(`Postgres n'est pas prêt après ${(HEALTH_ATTEMPTS * HEALTH_DELAY_MS) / 1000} s (docker compose logs postgres).`);
}

function runStep(step) {
  log(`${step.label}${step.command ? ` : ${step.command}` : ""}`);
  if (step.id === "env") return prepareEnvFiles();
  if (step.id === "wait") return waitForPostgres();
  const env = step.id === "migrate" || step.id === "seed" ? hostEnv() : process.env;
  const result = spawnCommand(step.command, { env });
  if (result.status !== 0) fail(`${step.label} (${step.command}), code ${result.status ?? 1}.`, result.status ?? 1);
}

function printSummary() {
  log("Environnement prêt.");
  console.log("  Tableau de bord : http://localhost:5173");
  console.log("  Portail client  : http://localhost:5174");
  console.log("  API             : http://localhost:3000");
  console.log("  Mailpit         : http://localhost:8025");
  console.log("Commande suivante : pnpm dev");
  console.log("Premier compte : ouvrez le tableau de bord et saisissez le code d'installation affiché dans la sortie de l'API.");
  console.log("Le seed ajoute deux organisations de démonstration (Org A, Org B), sans utilisateur.");
}

const { values } = parseArgs({ options: { "with-facturx": { type: "boolean", default: false } }, strict: true });

const problems = checkPrerequisites({
  nodeVersion: process.versions.node,
  dockerOk: succeeds("docker", ["info", "--format", "{{.ServerVersion}}"]),
  composeOk: succeeds("docker", ["compose", "version", "--short"]),
});
if (problems.length > 0) fail(problems.join(" "));

for (const step of setupSteps({ withFacturx: values["with-facturx"] })) runStep(step);
printSummary();
