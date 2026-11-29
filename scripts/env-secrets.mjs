// Générateur de secrets et rendu d'un .env depuis .env.example (D-10, D-14). Partagé par scripts/init-env.mjs,
// le smoke de release et le setup de dev. Builtins Node seulement ; randomBytes est injecté (node:crypto chez
// l'appelant), aucun générateur non cryptographique.

const KEY_PATTERN = /^[A-Z][A-Z0-9_]*$/;
const ENV_LINE = /^([A-Z][A-Z0-9_]*)=(.*)$/;
// user:motdepasse@ d'une URL de base : seul le mot de passe est remplacé, le reste du modèle est gardé tel quel.
const DATABASE_URL_PASSWORD = /^([a-z][a-z0-9+.-]*:\/\/[^:/@]+:)[^@]*(@.*)$/;

// Longueurs alignées sur env.validation.ts : BETTER_AUTH_SECRET et PORTAL_JWT_SECRET >= 32,
// WEBHOOK_ENCRYPTION_KEY = 64 hex, PAYMENT_LINK_SECRET >= 32, EINVOICE_CREDENTIALS_KEYS = kid:<64 hex>.
export function generateSecrets(randomBytes) {
  const hex = (bytes) => randomBytes(bytes).toString("hex");
  const base64url = (bytes) => randomBytes(bytes).toString("base64url");
  // Localement, le client minio de l'api se connecte avec le compte root : même mot de passe.
  const minioPassword = hex(16);
  return {
    POSTGRES_PASSWORD: hex(16),
    BETTER_AUTH_SECRET: hex(32),
    PAYMENT_LINK_SECRET: base64url(48),
    MINIO_ROOT_PASSWORD: minioPassword,
    MINIO_SECRET_KEY: minioPassword,
    SIGNING_P12_PASSPHRASE: hex(16),
    PORTAL_JWT_SECRET: base64url(48),
    WEBHOOK_ENCRYPTION_KEY: hex(32),
    EINVOICE_CREDENTIALS_KEYS: `k1:${hex(32)}`,
  };
}

function withDatabasePassword(url, password) {
  const match = DATABASE_URL_PASSWORD.exec(url);
  return match ? `${match[1]}${encodeURIComponent(password)}${match[2]}` : url;
}

// Valeurs à écrire : le secret Stripe de webhook et la clé Anthropic d'exemple sont vidés (aucune valeur factice
// en production), DATABASE_URL suit le POSTGRES_PASSWORD généré, et `values` passe en dernier.
function effectiveValues(lines, values) {
  const effective = { STRIPE_WEBHOOK_SECRET: "", ANTHROPIC_API_KEY: "", ...values };
  const exampleUrl = lines.map((line) => ENV_LINE.exec(line)).find((match) => match?.[1] === "DATABASE_URL")?.[2];
  if (exampleUrl !== undefined && values.POSTGRES_PASSWORD !== undefined && values.DATABASE_URL === undefined) {
    effective.DATABASE_URL = withDatabasePassword(exampleUrl.replace(/^"(.*)"$/, "$1"), values.POSTGRES_PASSWORD);
  }
  return effective;
}

// Réécrit les lignes `KEY=...` dont la clé est connue ; commentaires (y compris `# KEY=...`), lignes vides et
// fins de ligne du modèle sont conservés. Les clés absentes du modèle sont ajoutées à la fin.
export function renderEnv(exampleText, values) {
  const eol = exampleText.includes("\r\n") ? "\r\n" : "\n";
  const lines = exampleText.split(/\r?\n/);
  const effective = effectiveValues(lines, values);
  const written = new Set();
  const rendered = lines.map((line) => {
    const match = ENV_LINE.exec(line);
    if (!match || !(match[1] in effective)) return line;
    written.add(match[1]);
    const quoted = /^".*"$/.test(match[2]);
    const value = effective[match[1]];
    return quoted ? `${match[1]}="${value}"` : `${match[1]}=${value}`;
  });
  const missing = Object.keys(effective).filter((key) => !written.has(key));
  if (missing.length > 0) {
    const trailingBlank = rendered.at(-1) === "";
    if (trailingBlank) rendered.pop();
    rendered.push("", "# Added by scripts/init-env.mjs", ...missing.map((key) => `${key}=${effective[key]}`));
    if (trailingBlank) rendered.push("");
  }
  return rendered.join(eol);
}

// Paires KEY=VALUE des options --set. Le nom suit la convention des variables d'environnement ; une valeur sur
// plusieurs lignes est refusée, elle injecterait d'autres variables dans le fichier. Sont refusés aussi, car la
// valeur est écrite telle quelle dans .env : le guillemet double (sortie d'une ligne entre guillemets), le dollar
// (interpolé par Docker Compose à la lecture de .env) et un blanc suivi de # (début de commentaire pour dotenv).
export function parseSets(pairs) {
  const sets = {};
  for (const pair of pairs) {
    const separator = pair.indexOf("=");
    const key = separator === -1 ? pair : pair.slice(0, separator);
    if (separator === -1 || !KEY_PATTERN.test(key)) {
      throw new Error(`--set attend KEY=VALUE avec KEY en majuscules (A-Z, 0-9, _) : « ${key} » refusé.`);
    }
    const value = pair.slice(separator + 1);
    if (/[\r\n]/.test(value)) {
      throw new Error(`--set ${key} : la valeur ne peut pas contenir de retour à la ligne.`);
    }
    if (/["$]|\s#/.test(value)) {
      throw new Error(`--set ${key} : la valeur ne peut pas contenir de guillemet double, de $ ni de blanc suivi de #.`);
    }
    sets[key] = value;
  }
  return sets;
}
