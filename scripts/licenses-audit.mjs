import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  NOTICES_HEADER,
  effectiveLicense,
  evaluateExpression,
  extractSection,
  mergeNotices,
  renderNoticesSection,
} from "./licenses-lib.mjs";

// Audit des licences (phase 1 v1.4, OSS-07, D-09).
//
//   node scripts/licenses-audit.mjs check-npm      évalue tous les paquets du workspace pnpm (prod et dev) ;
//                                                  code 1 si une licence est incompatible ou inconnue.
//   node scripts/licenses-audit.mjs write          régénère le bloc npm de THIRD_PARTY_NOTICES.
//
// Une mention périmée n'est qu'un avertissement (annotation GitHub) : seul une licence incompatible bloque.

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const NOTICES_PATH = resolve(repoRoot, "THIRD_PARTY_NOTICES");
const WRITE_HINT = "node scripts/licenses-audit.mjs write";
const MAX_BUFFER = 256 * 1024 * 1024;

// Inventaire npm : { "<licence>": [{ name, versions, license, homepage, ... }] } aplati en liste de paquets.
function readNpmInventory(extraArgs) {
  const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  const result = spawnSync(pnpm, ["licenses", "list", ...extraArgs, "--json"], {
    cwd: repoRoot,
    encoding: "utf8",
    shell: process.platform === "win32",
    maxBuffer: MAX_BUFFER,
  });
  if (result.status !== 0) {
    throw new Error(`pnpm licenses list a échoué (code ${result.status}) : ${result.stderr?.trim() ?? result.error}`);
  }
  const grouped = JSON.parse(result.stdout);
  return Object.entries(grouped).flatMap(([license, packages]) =>
    packages.map((pkg) => ({ ...pkg, license: pkg.license ?? license })),
  );
}

// Évalue chaque paquet ; renvoie le décompte par licence et les violations.
function audit(packages) {
  const perLicense = new Map();
  const violations = [];
  for (const pkg of packages) {
    const license = effectiveLicense(pkg.name, pkg.license);
    perLicense.set(license, (perLicense.get(license) ?? 0) + 1);
    const verdict = evaluateExpression(license);
    if (!verdict.allowed) violations.push({ name: pkg.name, versions: pkg.versions, license, reason: verdict.reason });
  }
  return { perLicense, violations };
}

function report(label, packages) {
  const { perLicense, violations } = audit(packages);
  console.log(`[licenses] ${label} : ${packages.length} paquets`);
  for (const [license, count] of [...perLicense].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    console.log(`  ${String(count).padStart(5)}  ${license}`);
  }
  for (const v of violations) {
    console.error(`[licenses] VIOLATION ${v.name}@${(v.versions ?? []).join(",")} : "${v.license}" (${v.reason})`);
  }
  return violations.length;
}

const withEffectiveLicense = (packages) =>
  packages.map((pkg) => ({ ...pkg, license: effectiveLicense(pkg.name, pkg.license) }));

const readNotices = () => (existsSync(NOTICES_PATH) ? readFileSync(NOTICES_PATH, "utf8") : "");

function warnOnDrift(key, expected, label) {
  const current = extractSection(readNotices(), key);
  if (current !== expected) {
    console.log(`::warning file=THIRD_PARTY_NOTICES::${label} notices are out of date, run ${WRITE_HINT}`);
  }
}

function checkNpm() {
  const violations = report("npm (prod et dev)", readNpmInventory([]));
  const prod = renderNoticesSection(withEffectiveLicense(readNpmInventory(["--prod"])));
  warnOnDrift("npm", prod, "npm");
  return violations === 0 ? 0 : 1;
}

function write() {
  const prod = renderNoticesSection(withEffectiveLicense(readNpmInventory(["--prod"])));
  const base = existsSync(NOTICES_PATH) ? readNotices() : NOTICES_HEADER;
  writeFileSync(NOTICES_PATH, mergeNotices(base, { npm: prod }));
  console.log(`[licenses] THIRD_PARTY_NOTICES écrit (bloc npm : ${prod.split("\n").length} lignes)`);
  return 0;
}

const [command] = process.argv.slice(2);
const commands = { "check-npm": checkNpm, write };
if (!commands[command]) {
  console.error("Usage : node scripts/licenses-audit.mjs <check-npm | write>");
  process.exit(2);
}
process.exit(commands[command]());
