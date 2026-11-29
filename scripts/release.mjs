import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Outils de release partagés par le dry run local et le workflow de release (D-11).
//
//   node scripts/release.mjs version <tag> [--check-kessel-version]
//       Affiche X.Y.Z pour un tag vX.Y ou vX.Y.Z (correctif absent = 0), rien d'autre sur stdout.
//       Avec --check-kessel-version, échoue si KESSEL_VERSION (packages/shared/src/version.ts) diffère.
//   node scripts/release.mjs notes <tag>
//       Affiche le corps de la section ## [X.Y.Z] de CHANGELOG.md (notes de la release), échoue si elle manque.
//
//   node scripts/release.mjs is-latest <tag>
//       Affiche true si la version du tag est au moins égale à la plus haute des tags git `v*` valides, sinon false.
//       Seule une release qui est la plus haute a le droit de déplacer l'étiquette d'image latest.
//
// Code de sortie 1 et message sur stderr pour un tag refusé ou une sous-commande inconnue.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// v obligatoire, numérique uniquement : ni préversion, ni métadonnée de build, ni caractère de shell.
// Pas de zéro de tête (v01.4.0) : deux tags git distincts ne doivent pas donner la même version.
const NUMBER = "(0|[1-9]\\d*)";
const TAG_PATTERN = new RegExp(`^v${NUMBER}\\.${NUMBER}(?:\\.${NUMBER})?$`);

/** `v1.3` ou `v1.3.0` en `1.3.0` ; lève une erreur pour toute autre forme. */
export function normalizeTag(tag) {
  const match = TAG_PATTERN.exec(String(tag));
  if (!match) throw new Error(`Tag refusé : "${tag}" (attendu vX.Y ou vX.Y.Z, sans préversion)`);
  return `${Number(match[1])}.${Number(match[2])}.${Number(match[3] ?? 0)}`;
}

function compareVersions(a, b) {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

/**
 * Vrai si la version de `tag` est au moins égale à celle de chaque tag valide de `allTags`. Les tags qui ne sont pas
 * des versions de release (préversions, tags libres) sont ignorés ; `tag` lui-même doit être valide.
 */
export function isHighestVersion(tag, allTags) {
  const version = normalizeTag(tag);
  return allTags.every((other) => {
    let otherVersion;
    try {
      otherVersion = normalizeTag(other);
    } catch {
      return true;
    }
    return compareVersions(version, otherVersion) >= 0;
  });
}

/** KESSEL_VERSION lue comme tests/kessel-version.spec.ts (declaredVersion). */
export function readKesselVersion(rootDir = ROOT) {
  const file = resolve(rootDir, "packages", "shared", "src", "version.ts");
  const match = /export const KESSEL_VERSION = "([^"]+)"/.exec(readFileSync(file, "utf8"));
  if (!match) throw new Error("KESSEL_VERSION introuvable dans packages/shared/src/version.ts");
  return match[1];
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Corps de la section `## [<version>]` de CHANGELOG.md (jusqu'au titre `## ` suivant), sans blancs autour.
 * Lève une erreur si la section manque ou est vide : pas de release sans notes. Accepte LF et CRLF.
 */
export function extractChangelogSection(text, version) {
  const heading = new RegExp(`^## \\[${escapeRegExp(version)}\\]`);
  const lines = String(text).split(/\r?\n/);
  const start = lines.findIndex((line) => heading.test(line));
  if (start === -1) throw new Error(`Section ## [${version}] absente de CHANGELOG.md`);

  const rest = lines.slice(start + 1);
  const next = rest.findIndex((line) => line.startsWith("## "));
  const body = (next === -1 ? rest : rest.slice(0, next)).join("\n").trim();
  if (body === "") throw new Error(`Section ## [${version}] vide dans CHANGELOG.md`);
  return body;
}

function fail(message) {
  process.stderr.write(`[release] ${message}\n`);
  process.exit(1);
}

function runVersion(args) {
  const [tag, ...flags] = args;
  if (tag === undefined) fail("usage : node scripts/release.mjs version <tag> [--check-kessel-version]");
  const unknown = flags.filter((flag) => flag !== "--check-kessel-version");
  if (unknown.length > 0) fail(`option inconnue : ${unknown.join(" ")}`);

  let version;
  try {
    version = normalizeTag(tag);
  } catch (error) {
    fail(error.message);
  }
  if (flags.includes("--check-kessel-version")) {
    const declared = readKesselVersion();
    if (declared !== version) {
      fail(`le tag ${tag} donne ${version} mais KESSEL_VERSION vaut ${declared} : alignez packages/shared/src/version.ts`);
    }
  }
  process.stdout.write(`${version}\n`);
}

function runNotes(args) {
  const [tag, ...extra] = args;
  if (tag === undefined || extra.length > 0) fail("usage : node scripts/release.mjs notes <tag>");

  try {
    const version = normalizeTag(tag);
    const changelog = readFileSync(resolve(ROOT, "CHANGELOG.md"), "utf8");
    process.stdout.write(`${extractChangelogSection(changelog, version)}\n`);
  } catch (error) {
    fail(error.message);
  }
}

function runIsLatest(args) {
  const [tag, ...extra] = args;
  if (tag === undefined || extra.length > 0) fail("usage : node scripts/release.mjs is-latest <tag>");

  try {
    normalizeTag(tag);
    const listed = execFileSync("git", ["tag", "--list", "v*"], { cwd: ROOT, encoding: "utf8" });
    const allTags = listed.split(/\r?\n/).filter((line) => line !== "");
    process.stdout.write(`${isHighestVersion(tag, allTags)}\n`);
  } catch (error) {
    fail(error.message);
  }
}

function main(argv) {
  const [command, ...args] = argv;
  if (command === "version") return runVersion(args);
  if (command === "notes") return runNotes(args);
  if (command === "is-latest") return runIsLatest(args);
  fail(`sous-commande inconnue : ${command ?? "(aucune)"} (attendu : version, notes ou is-latest)`);
}

// CLI seulement quand ce fichier est le point d'entrée du processus, pas à l'import par une spec.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
