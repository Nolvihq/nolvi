#!/usr/bin/env node
// Écrit un .env aux secrets fraîchement générés depuis .env.example (D-10, D-14).
//   node scripts/init-env.mjs [--out <fichier>] [--set KEY=VALUE ...]
// --out vaut par défaut .env à la racine du dépôt. Un fichier existant n'est jamais écrasé (sortie 1).
// Seuls le chemin et les noms des variables sont affichés, jamais une valeur.
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { generateSecrets, parseSets, renderEnv } from "./env-secrets.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function fail(message) {
  console.error(`[init-env] ${message}`);
  process.exit(1);
}

function readOptions() {
  try {
    const { values } = parseArgs({
      options: { out: { type: "string" }, set: { type: "string", multiple: true } },
      strict: true,
      allowPositionals: false,
    });
    return { out: values.out, sets: parseSets(values.set ?? []) };
  } catch (err) {
    return fail(err.message);
  }
}

const { out, sets } = readOptions();
const target = out === undefined ? resolve(repoRoot, ".env") : resolve(out);
const generated = generateSecrets(randomBytes);
const text = renderEnv(readFileSync(resolve(repoRoot, ".env.example"), "utf8"), { ...generated, ...sets });

try {
  // « wx » : création exclusive, l'écriture échoue si le fichier existe (pas de course entre test et écriture).
  writeFileSync(target, text, { flag: "wx", mode: 0o600 });
} catch (err) {
  if (err.code === "EEXIST") fail(`${target} existe déjà : il n'est jamais écrasé. Supprimez-le ou choisissez --out.`);
  throw err;
}

console.log(`[init-env] fichier écrit : ${target}`);
console.log(`[init-env] secrets générés : ${Object.keys(generated).join(", ")}`);
if (Object.keys(sets).length > 0) console.log(`[init-env] valeurs fournies (--set) : ${Object.keys(sets).join(", ")}`);
