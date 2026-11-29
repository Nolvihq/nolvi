import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { buildEnvLocal, checkPrerequisites, setupSteps } from "../scripts/dev-setup-lib.mjs";

// Installation de dev en une commande (D-10). Fonctions pures et fichiers lus seulement : le CLI n'est jamais
// lancé ici, il démarrerait des conteneurs et toucherait aux fichiers d'environnement du dépôt.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

type ComposeService = { image?: string; ports?: string[]; profiles?: string[] };

function readOverride(): Record<string, ComposeService> {
  const doc = parse(readFileSync(resolve(ROOT, "docker-compose.override.yml"), "utf8")) as {
    services: Record<string, ComposeService>;
  };
  return doc.services;
}

function parseEnv(text: string): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (match) entries[match[1]] = match[2];
  }
  return entries;
}

describe("checkPrerequisites", () => {
  it("signale une version de Node antérieure à 22", () => {
    // Act
    const problems = checkPrerequisites({ nodeVersion: "20.19.0", dockerOk: true, composeOk: true });

    // Assert
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/Node 22/);
  });

  it("ne signale rien avec Node 22, Docker et Compose v2", () => {
    expect(checkPrerequisites({ nodeVersion: "22.19.0", dockerOk: true, composeOk: true })).toEqual([]);
  });

  it("signale un démon Docker injoignable", () => {
    const problems = checkPrerequisites({ nodeVersion: "22.19.0", dockerOk: false, composeOk: true });
    expect(problems.some((problem: string) => /Docker/.test(problem))).toBe(true);
  });

  it("signale l'absence de Compose v2", () => {
    const problems = checkPrerequisites({ nodeVersion: "24.1.0", dockerOk: true, composeOk: false });
    expect(problems.some((problem: string) => /Compose/.test(problem))).toBe(true);
  });
});

describe("buildEnvLocal", () => {
  const local = parseEnv(buildEnvLocal({ POSTGRES_USER: "kessel", POSTGRES_PASSWORD: "abc123", POSTGRES_DB: "kessel" }));

  it("pointe la base sur le Postgres publié en boucle locale", () => {
    expect(local.DATABASE_URL).toBe("postgresql://kessel:abc123@localhost:5433/kessel?schema=public");
  });

  it("pointe MinIO, Factur-X et le SMTP sur les services du poste", () => {
    expect(local.MINIO_ENDPOINT).toBe("localhost");
    expect(local.MINIO_PORT).toBe("9000");
    expect(local.FACTURX_URL).toBe("http://127.0.0.1:8000");
    expect(local.SMTP_HOST).toBe("localhost");
    expect(local.SMTP_PORT).toBe("1025");
    expect(local.SMTP_SECURE).toBe("false");
    expect(local.MAIL_FROM).toMatch(/^[^@\s]+@[^@\s]+\.[^@\s]+$/);
  });

  it("donne les origines des fronts de dev et vide les réglages Puppeteer du conteneur", () => {
    expect(local.BETTER_AUTH_URL).toBe("http://localhost:5173");
    expect(local.APP_ORIGIN).toBe("http://localhost:5173");
    expect(local.PORTAL_APP_URL).toBe("http://localhost:5174");
    expect(local.PUPPETEER_SKIP_DOWNLOAD).toBe("");
    expect(local.PUPPETEER_EXECUTABLE_PATH).toBe("");
  });

  it("encode un mot de passe non hexadécimal dans l'URL de la base", () => {
    const encoded = parseEnv(buildEnvLocal({ POSTGRES_USER: "kessel", POSTGRES_PASSWORD: "a@b:c", POSTGRES_DB: "kessel" }));
    expect(encoded.DATABASE_URL).toBe("postgresql://kessel:a%40b%3Ac@localhost:5433/kessel?schema=public");
  });
});

describe("setupSteps", () => {
  it("enchaîne installation, fichiers d'environnement, infra, attente, migrations et seed", () => {
    // Act
    const steps = setupSteps({ withFacturx: false });

    // Assert
    expect(steps.map((step: { id: string }) => step.id)).toEqual(["install", "env", "infra", "wait", "migrate", "seed"]);
    const byId = Object.fromEntries(steps.map((step: { id: string; command?: string }) => [step.id, step.command]));
    expect(byId.install).toBe("pnpm install --frozen-lockfile");
    expect(byId.infra).toBe("docker compose up -d postgres redis minio mailpit");
    expect(byId.migrate).toBe("node scripts/dev-migrate.mjs");
    expect(byId.seed).toBe("pnpm --filter @kessel/db prisma:seed");
  });

  it("ajoute facturx à l'infra avec --with-facturx", () => {
    const infra = setupSteps({ withFacturx: true }).find((step: { id: string }) => step.id === "infra");
    expect(infra?.command).toBe("docker compose up -d postgres redis minio mailpit facturx");
  });
});

describe("docker-compose.override.yml", () => {
  const services = readOverride();

  it("publie Postgres sur la boucle locale seulement", () => {
    expect(services.postgres.ports).toEqual(["127.0.0.1:5433:5432"]);
  });

  it("déclare Mailpit en profil dev, ports en boucle locale et version épinglée", () => {
    const mailpit = services.mailpit;
    expect(mailpit.profiles).toEqual(["dev"]);
    expect(mailpit.ports).toEqual(["127.0.0.1:1025:1025", "127.0.0.1:8025:8025"]);
    expect(mailpit.image).toMatch(/^axllent\/mailpit:v\d+\.\d+\.\d+$/);
  });

  it("ne publie aucun port sur toutes les interfaces", () => {
    for (const service of Object.values(services)) {
      for (const port of service.ports ?? []) expect(port).toMatch(/^127\.0\.0\.1:/);
    }
  });
});

describe("package.json", () => {
  const pkg = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };

  it("expose pnpm dev:setup et démarre Mailpit avec dev:infra", () => {
    expect(pkg.scripts["dev:setup"]).toBe("node scripts/dev-setup.mjs");
    expect(pkg.scripts["dev:infra"]).toBe("docker compose up postgres redis minio mailpit -d");
  });
});
