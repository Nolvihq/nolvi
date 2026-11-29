// Fonctions pures de l'installation de dev en une commande (D-10), lues par scripts/dev-setup.mjs et
// tests/dev-setup.spec.ts. Aucun effet de bord au chargement : ni processus, ni fichier, ni réseau.

const MIN_NODE_MAJOR = 22;
// Services lancés par compose : Redis est attendu par la pile, Mailpit capture les e-mails (profil dev).
const INFRA_SERVICES = ["postgres", "redis", "minio", "mailpit"];

/**
 * Problèmes bloquants, en français ; tableau vide quand tout est prêt.
 * @param {{ nodeVersion: string, dockerOk: boolean, composeOk: boolean }} facts
 * @returns {string[]}
 */
export function checkPrerequisites({ nodeVersion, dockerOk, composeOk }) {
  const problems = [];
  const major = Number.parseInt(String(nodeVersion).replace(/^v/, "").split(".")[0], 10);
  if (!Number.isFinite(major) || major < MIN_NODE_MAJOR) {
    problems.push(`Node ${MIN_NODE_MAJOR} ou plus est requis (version trouvée : ${nodeVersion}).`);
  }
  if (!dockerOk) problems.push("Le démon Docker ne répond pas : démarrez Docker puis relancez.");
  if (!composeOk) problems.push("Docker Compose v2 est requis (commande `docker compose`).");
  return problems;
}

/**
 * Contenu du fichier de surcharge côté poste : l'API et les migrations tournent sur l'hôte, pas dans compose.
 * Aucun secret nouveau : seul le mot de passe Postgres du fichier principal est repris dans l'URL.
 * @param {{ POSTGRES_USER: string, POSTGRES_PASSWORD: string, POSTGRES_DB: string }} env
 * @returns {string}
 */
export function buildEnvLocal({ POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB }) {
  const user = encodeURIComponent(POSTGRES_USER);
  const password = encodeURIComponent(POSTGRES_PASSWORD);
  const database = encodeURIComponent(POSTGRES_DB);
  return [
    "# Host-side overrides written by scripts/dev-setup.mjs (pnpm dev:setup). Loaded before .env.",
    `DATABASE_URL=postgresql://${user}:${password}@localhost:5433/${database}?schema=public`,
    "MINIO_ENDPOINT=localhost",
    "MINIO_PORT=9000",
    "MINIO_USE_SSL=false",
    "FACTURX_URL=http://127.0.0.1:8000",
    "# Mailpit (docker-compose.override.yml, profile dev): mails are caught, read them on http://localhost:8025",
    "SMTP_HOST=localhost",
    "SMTP_PORT=1025",
    "SMTP_SECURE=false",
    "MAIL_FROM=kessel@localhost.test",
    "BETTER_AUTH_URL=http://localhost:5173",
    "APP_ORIGIN=http://localhost:5173",
    "PORTAL_APP_URL=http://localhost:5174",
    "# On the host Puppeteer uses the Chromium it downloaded, not the container path.",
    "PUPPETEER_SKIP_DOWNLOAD=",
    "PUPPETEER_EXECUTABLE_PATH=",
    "",
  ].join("\n");
}

/**
 * Étapes dans l'ordre d'exécution ; `command` est la commande affichée et lancée.
 * @param {{ withFacturx: boolean }} options
 * @returns {{ id: string, label: string, command?: string }[]}
 */
export function setupSteps({ withFacturx }) {
  const services = withFacturx ? [...INFRA_SERVICES, "facturx"] : INFRA_SERVICES;
  return [
    { id: "install", label: "Installation des dépendances", command: "pnpm install --frozen-lockfile" },
    { id: "env", label: "Fichiers d'environnement" },
    { id: "infra", label: "Démarrage des services", command: `docker compose up -d ${services.join(" ")}` },
    { id: "wait", label: "Attente de Postgres" },
    { id: "migrate", label: "Migrations", command: "node scripts/dev-migrate.mjs" },
    { id: "seed", label: "Données de démonstration", command: "pnpm --filter @kessel/db prisma:seed" },
  ];
}
