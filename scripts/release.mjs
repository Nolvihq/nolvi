import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Outils de release partagés par le dry run local et le workflow de release (D-11).
//
//   node scripts/release.mjs version <tag> [--check-kessel-version]
//       Affiche X.Y.Z pour un tag vX.Y ou vX.Y.Z (correctif absent = 0), rien d'autre sur stdout.
//       Avec --check-kessel-version, échoue si KESSEL_VERSION (packages/shared/src/version.ts) diffère.
//
// Code de sortie 1 et message sur stderr pour un tag refusé ou une sous-commande inconnue.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// v obligatoire, numérique uniquement : ni préversion, ni métadonnée de build, ni caractère de shell.
const TAG_PATTERN = /^v(\d+)\.(\d+)(?:\.(\d+))?$/;

/** `v1.3` ou `v1.3.0` en `1.3.0` ; lève une erreur pour toute autre forme. */
export function normalizeTag(tag) {
  const match = TAG_PATTERN.exec(String(tag));
  if (!match) throw new Error(`Tag refusé : "${tag}" (attendu vX.Y ou vX.Y.Z, sans préversion)`);
  return `${Number(match[1])}.${Number(match[2])}.${Number(match[3] ?? 0)}`;
}

/** KESSEL_VERSION lue comme tests/kessel-version.spec.ts (declaredVersion). */
export function readKesselVersion(rootDir = ROOT) {
  const file = resolve(rootDir, "packages", "shared", "src", "version.ts");
  const match = /export const KESSEL_VERSION = "([^"]+)"/.exec(readFileSync(file, "utf8"));
  if (!match) throw new Error("KESSEL_VERSION introuvable dans packages/shared/src/version.ts");
  return match[1];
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

function main(argv) {
  const [command, ...args] = argv;
  if (command === "version") return runVersion(args);
  fail(`sous-commande inconnue : ${command ?? "(aucune)"} (attendu : version)`);
}

// CLI seulement quand ce fichier est le point d'entrée du processus, pas à l'import par une spec.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
