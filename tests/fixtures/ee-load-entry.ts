import { generateKeyPairSync, sign } from "node:crypto";
import { resolveEeModule } from "../../apps/api/src/edition/edition-resolver";

// Point d'entrée de fumée de tests/ee-load.spec.ts : compilé avec les options de production de l'API puis lancé dans un
// vrai processus Node (vitest remplace import(), donc ne prouve pas le chargement natif, hypothèse A9).
// Le cas vient de EE_LOAD_CASE. La paire Ed25519 est éphémère : aucune clé, aucun jeton littéral dans le dépôt.
// La garde testée est celle de production, resolveEeModule : vérification de la clé, puis chargement, puis module.
// `segments` (les trois morceaux du jeton éphémère) sert au spec à prouver qu'aucune ligne de journal ne les contient.

type EeCase = "valid" | "tampered" | "unknown-kid" | "expired" | "none" | "blank";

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

const BLANK_KEY = "   ";

function licenseKeyFor(testCase: EeCase, privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"]): string {
  if (testCase === "none") return "";
  if (testCase === "blank") return BLANK_KEY;
  return buildToken(testCase, privateKey);
}

const testCase = process.env.EE_LOAD_CASE as EeCase;
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicKeys = { [KNOWN_KID]: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
const licenseKey = licenseKeyFor(testCase, privateKey);

const logs: { level: string; message: string }[] = [];
const resolved = await resolveEeModule({
  licenseKey,
  publicKeys,
  now: new Date(),
  log: (level, message) => logs.push({ level, message }),
});

const evaluated = (globalThis as { __nolviEeEvaluated?: boolean }).__nolviEeEvaluated === true;
const moduleName = resolved ? (resolved.module as { name: string }).name : null;
console.log(JSON.stringify({ loaded: resolved !== null, moduleName, evaluated, logs, segments: licenseKey.split(".") }));
