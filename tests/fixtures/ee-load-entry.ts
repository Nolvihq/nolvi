import { generateKeyPairSync, sign } from "node:crypto";
import { verifyLicenseKey } from "@nolvi/edition";
import { loadEeEntry } from "../../apps/api/src/edition/ee-loader";

// Point d'entrée de fumée de tests/ee-load.spec.ts : compilé avec les options de production de l'API puis lancé dans un
// vrai processus Node (vitest remplace import(), donc ne prouve pas le chargement natif, hypothèse A9).
// Le cas vient de EE_LOAD_CASE. La paire Ed25519 est éphémère : aucune clé, aucun jeton littéral dans le dépôt.

type EeCase = "valid" | "tampered" | "unknown-kid" | "expired";

const KNOWN_KID = "test-kid";
const ONE_HOUR_S = 3600;
const ONE_DAY_S = 86_400;

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function buildToken(testCase: EeCase, privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"]): string {
  const nowS = Math.floor(Date.now() / 1000);
  const kid = testCase === "unknown-kid" ? "other" : KNOWN_KID;
  const exp = testCase === "expired" ? nowS - ONE_HOUR_S : nowS + ONE_DAY_S;
  const signingInput = `${encode({ alg: "EdDSA", kid })}.${encode({ v: 1, iss: "nolvi", sub: "Acme", iat: nowS - ONE_DAY_S, exp, features: [] })}`;
  const signature = sign(null, Buffer.from(signingInput), privateKey).toString("base64url");
  if (testCase !== "tampered") return `${signingInput}.${signature}`;
  // Premier caractère, jamais le dernier : les bits de poids faible du dernier sont du remplissage et pourraient
  // décoder les mêmes octets.
  const swapped = signature.startsWith("A") ? "B" : "A";
  return `${signingInput}.${swapped}${signature.slice(1)}`;
}

const testCase = process.env.EE_LOAD_CASE as EeCase;
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicKeys = { [KNOWN_KID]: publicKey.export({ type: "spki", format: "der" }).toString("base64") };

const check = verifyLicenseKey(buildToken(testCase, privateKey), { publicKeys, now: new Date() });
let moduleName: string | null = null;
let loaded = false;
if (check.ok) {
  const entry = (await loadEeEntry()) as { createModule(): { module: { name: string } } } | null;
  if (entry) {
    moduleName = entry.createModule().module.name;
    loaded = true;
  }
}

const evaluated = (globalThis as { __nolviEeEvaluated?: boolean }).__nolviEeEvaluated === true;
console.log(JSON.stringify({ loaded, moduleName, evaluated, reason: check.ok ? null : check.reason }));
