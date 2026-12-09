import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  NOTICES_HEADER,
  assertInventoryFloor,
  classifyEeProcess,
  classifyPython,
  eeProcessFilters,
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
//   node scripts/licenses-audit.mjs check-ee-process
//                                                  EE-05 : fermeture de production du processus api (celui qui charge
//                                                  dist/ee.js) ; liste les copylefts faibles et les choix OR. Le blocage
//                                                  vient de check-npm (même règle) ; code 1 ici aussi, en second filet.
//   node scripts/licenses-audit.mjs check-python <json>
//                                                  même contrôle sur l'inventaire de scripts/python-licenses.py,
//                                                  lu dans l'image Factur-X.
//   node scripts/licenses-audit.mjs write [--python-json <json>]
//                                                  régénère le bloc npm de THIRD_PARTY_NOTICES, et le bloc Python
//                                                  si un inventaire est fourni.
//
// Une mention périmée n'est qu'un avertissement (annotation GitHub) : seul une licence incompatible bloque.

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const NOTICES_PATH = resolve(repoRoot, "THIRD_PARTY_NOTICES");
const WRITE_HINT = "node scripts/licenses-audit.mjs write";
const MAX_BUFFER = 256 * 1024 * 1024;
// Planchers très en dessous des inventaires réels (environ 1300 paquets au total, 700 en production) : ils ne
// servent qu'à refuser un inventaire vide ou tronqué, jamais à suivre la croissance des dépendances.
const MIN_NPM_PACKAGES = 500;
const MIN_NPM_PROD_PACKAGES = 300;
// La sonde a donné 535 paquets pour le processus api : le plancher refuse seulement un inventaire vide ou tronqué.
const MIN_API_PROD_PACKAGES = 300;

// Inventaire npm : { "<licence>": [{ name, versions, license, homepage, ... }] } aplati en liste de paquets.
// `leadingArgs` (ex. --filter) précède « licenses » : pnpm refuse un filtre placé après la sous-commande.
function readNpmInventory(extraArgs, leadingArgs = []) {
  const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  const result = spawnSync(pnpm, [...leadingArgs, "licenses", "list", ...extraArgs, "--json"], {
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

const readNpmProdInventory = () => assertInventoryFloor(readNpmInventory(["--prod"]), MIN_NPM_PROD_PACKAGES, "npm (prod)");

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

// Inventaire Python : tableau JSON écrit par scripts/python-licenses.py, ramené au même format que l'inventaire npm.
function readPythonInventory(jsonPath) {
  if (!jsonPath) throw new Error("chemin de l'inventaire Python manquant");
  const dists = JSON.parse(readFileSync(resolve(jsonPath), "utf8"));
  if (!Array.isArray(dists) || dists.length === 0) throw new Error(`inventaire Python vide ou invalide : ${jsonPath}`);
  return dists.map((dist) => ({
    name: dist.name,
    versions: [dist.version],
    license: classifyPython(dist),
    homepage: dist.url,
  }));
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
  const all = assertInventoryFloor(readNpmInventory([]), MIN_NPM_PACKAGES, "npm");
  const violations = report("npm (prod et dev)", all);
  const prod = renderNoticesSection(withEffectiveLicense(readNpmProdInventory()));
  warnOnDrift("npm", prod, "npm");
  return violations === 0 ? 0 : 1;
}

// EE-05 : le processus api charge dist/ee.js, aucune de ses dépendances de production ne doit être GPL ou AGPL seule.
// Le blocage vient déjà de check-npm : il évalue tous les paquets du workspace avec la même règle, et la fermeture de
// production de l'API en est un sous-ensemble. Cette commande ajoute le rapport (copylefts faibles chargés, choix OR) et
// reste un second filet sur la seule fermeture de production.
function checkEeProcess() {
  const packages = assertInventoryFloor(readNpmInventory(["--prod"], eeProcessFilters()), MIN_API_PROD_PACKAGES, "npm (processus api)");
  const { blocked, weakCopyleft, choices } = classifyEeProcess(packages);
  console.log(`[licenses] processus api (charge ee) : ${packages.length} paquets de production`);
  console.log(`[licenses] copyleft faible chargé (fichiers séparés, non modifiés) : ${weakCopyleft.length}`);
  for (const entry of weakCopyleft) console.log(`  ${entry.name} | ${entry.license}`);
  console.log(`[licenses] expressions OR utilisées sous leur branche permissive : ${choices.length}`);
  for (const entry of choices) console.log(`  ${entry.name} | ${entry.license}`);
  for (const v of blocked) {
    console.error(`[licenses] VIOLATION ${v.name}@${(v.versions ?? []).join(",")} : "${v.license}" (${v.reason})`);
  }
  return blocked.length === 0 ? 0 : 1;
}

function checkPython([jsonPath]) {
  const packages = readPythonInventory(jsonPath);
  const violations = report("python (image Factur-X)", packages);
  warnOnDrift("python", renderNoticesSection(packages), "Python");
  return violations === 0 ? 0 : 1;
}

function write(args) {
  const sections = { npm: renderNoticesSection(withEffectiveLicense(readNpmProdInventory())) };
  const flag = args.indexOf("--python-json");
  if (flag !== -1) sections.python = renderNoticesSection(readPythonInventory(args[flag + 1]));
  const base = existsSync(NOTICES_PATH) ? readNotices() : NOTICES_HEADER;
  writeFileSync(NOTICES_PATH, mergeNotices(base, sections));
  const counts = Object.entries(sections).map(([key, body]) => `${key} : ${body.split("\n").length} lignes`);
  console.log(`[licenses] THIRD_PARTY_NOTICES écrit (${counts.join(", ")})`);
  return 0;
}

const [command, ...args] = process.argv.slice(2);
const commands = { "check-npm": checkNpm, "check-ee-process": checkEeProcess, "check-python": checkPython, write };
if (!commands[command]) {
  console.error("Usage : node scripts/licenses-audit.mjs <check-npm | check-ee-process | check-python <json> | write [--python-json <json>]>");
  process.exit(2);
}
try {
  process.exit(commands[command](args));
} catch (error) {
  console.error(`[licenses] ${error.message}`);
  process.exit(2);
}
