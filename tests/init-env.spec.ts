import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { findPublishedSecrets } from "../apps/api/src/config/published-secrets";
import { generateSecrets, parseSets, renderEnv } from "../scripts/env-secrets.mjs";

// Générateur de .env (D-10, D-14) partagé par le setup de dev, le smoke de release et l'auto-hébergement.
// Le CLI est toujours lancé avec --out vers un dossier temporaire : jamais sur le .env du dépôt.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = resolve(ROOT, "scripts/init-env.mjs");
const EXAMPLE = readFileSync(resolve(ROOT, ".env.example"), "utf8");

function parseEnv(text: string): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (match) entries[match[1]] = match[2].replace(/^"(.*)"$/, "$1");
  }
  return entries;
}

function runCli(args: string[]) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: "utf8" });
}

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "kessel-init-env-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("generateSecrets", () => {
  it("produit chaque secret au format attendu par env.validation.ts", () => {
    // Act
    const secrets = generateSecrets(randomBytes);
    // Assert
    expect(secrets.BETTER_AUTH_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(secrets.PORTAL_JWT_SECRET).toMatch(/^[A-Za-z0-9_-]{64}$/);
    expect(secrets.PAYMENT_LINK_SECRET).toMatch(/^[A-Za-z0-9_-]{64}$/);
    expect(secrets.WEBHOOK_ENCRYPTION_KEY).toMatch(/^[0-9a-f]{64}$/);
    expect(secrets.EINVOICE_CREDENTIALS_KEYS).toMatch(/^k1:[0-9a-f]{64}$/);
    for (const key of ["POSTGRES_PASSWORD", "MINIO_ROOT_PASSWORD", "SIGNING_P12_PASSPHRASE"]) {
      expect(secrets[key]).toMatch(/^[0-9a-f]{32}$/);
    }
    expect(secrets.MINIO_SECRET_KEY).toBe(secrets.MINIO_ROOT_PASSWORD);
  });

  it("donne des valeurs différentes à chaque appel et entre secrets", () => {
    const first = generateSecrets(randomBytes);
    const second = generateSecrets(randomBytes);
    for (const key of Object.keys(first)) expect(second[key]).not.toBe(first[key]);
    const distinct = new Set(Object.entries(first).filter(([key]) => key !== "MINIO_SECRET_KEY").map(([, value]) => value));
    expect(distinct.size).toBe(Object.keys(first).length - 1);
  });
});

describe("renderEnv", () => {
  const SAMPLE = [
    "# Header",
    "",
    "POSTGRES_USER=kessel",
    "POSTGRES_PASSWORD=changeme-postgres",
    "POSTGRES_DB=kessel",
    'DATABASE_URL="postgresql://kessel:changeme-postgres@postgres:5432/kessel?schema=public"',
    "BETTER_AUTH_SECRET=changeme",
    "# CADDY_HTTP_PORT=80",
    "STRIPE_WEBHOOK_SECRET=whsec_xxx",
    "ANTHROPIC_API_KEY=changeme-anthropic-api-key",
    "SMTP_HOST=",
    "",
  ].join("\n");

  it("remplace seulement les variables données et garde commentaires, lignes vides et guillemets", () => {
    // Act
    const out = renderEnv(SAMPLE, { BETTER_AUTH_SECRET: "fresh", POSTGRES_PASSWORD: "newpw" });
    // Assert
    const lines = out.split("\n");
    expect(lines[0]).toBe("# Header");
    expect(lines[1]).toBe("");
    expect(lines).toContain("BETTER_AUTH_SECRET=fresh");
    expect(lines).toContain("POSTGRES_PASSWORD=newpw");
    expect(lines).toContain("POSTGRES_USER=kessel");
    expect(lines).toContain("# CADDY_HTTP_PORT=80");
    expect(lines).toContain("SMTP_HOST=");
    expect(lines).toContain('DATABASE_URL="postgresql://kessel:newpw@postgres:5432/kessel?schema=public"');
    expect(lines).toContain("STRIPE_WEBHOOK_SECRET=");
    expect(lines).toContain("ANTHROPIC_API_KEY=");
  });

  it("ajoute après une ligne de commentaire les variables absentes du modèle, sans toucher la ligne commentée", () => {
    const out = renderEnv(SAMPLE, { CADDY_HTTP_PORT: "18080" });
    const lines = out.split("\n");
    expect(lines).toContain("# CADDY_HTTP_PORT=80");
    const added = lines.indexOf("CADDY_HTTP_PORT=18080");
    expect(added).toBeGreaterThan(lines.indexOf("SMTP_HOST="));
    expect(lines[added - 1]).toMatch(/^# /);
  });

  it("conserve les fins de ligne CRLF du modèle", () => {
    const out = renderEnv(SAMPLE.replace(/\n/g, "\r\n"), { BETTER_AUTH_SECRET: "fresh" });
    expect(out).toContain("BETTER_AUTH_SECRET=fresh\r\n");
    expect(out.replace(/\r\n/g, "")).not.toContain("\n");
  });

  it("le .env rendu depuis .env.example passe la garde de production et les longueurs Joi", () => {
    // Act
    const env = parseEnv(renderEnv(EXAMPLE, generateSecrets(randomBytes)));
    // Assert
    expect(findPublishedSecrets(env)).toEqual([]);
    expect(env.BETTER_AUTH_SECRET.length).toBeGreaterThanOrEqual(32);
    expect(env.PORTAL_JWT_SECRET.length).toBeGreaterThanOrEqual(32);
    expect(env.PAYMENT_LINK_SECRET.length).toBeGreaterThanOrEqual(32);
    expect(env.WEBHOOK_ENCRYPTION_KEY).toHaveLength(64);
    expect(env.EINVOICE_CREDENTIALS_KEYS).toMatch(/^[A-Za-z0-9_-]{1,32}:[0-9a-fA-F]{64}$/);
    expect(new URL(env.DATABASE_URL).password).toBe(env.POSTGRES_PASSWORD);
    expect(new URL(env.DATABASE_URL).username).toBe(env.POSTGRES_USER);
    expect(env.MINIO_SECRET_KEY).toBe(env.MINIO_ROOT_PASSWORD);
    expect(env.STRIPE_WEBHOOK_SECRET).toBe("");
    expect(env.ANTHROPIC_API_KEY).toBe("");
  });
});

describe("parseSets", () => {
  it("lit des paires KEY=VALUE, la valeur pouvant contenir =", () => {
    expect(parseSets(["FOO=bar", "URL=https://x.example/?a=b"])).toEqual({ FOO: "bar", URL: "https://x.example/?a=b" });
  });

  it("refuse un nom invalide, une paire sans = et une valeur sur plusieurs lignes", () => {
    expect(() => parseSets(["bad-key=1"])).toThrow();
    expect(() => parseSets(["FOO"])).toThrow();
    expect(() => parseSets(["FOO=a\nBAR=b"])).toThrow();
  });

  // LW-03 : la valeur est écrite telle quelle dans .env.
  it.each([
    ['guillemet double (sortie d\'une ligne DATABASE_URL="...")', 'pa"ss'],
    ["dollar (interpolé par Docker Compose)", "pa$word"],
    ["blanc suivi de # (commentaire dotenv)", "secret #fin"],
    ["tabulation suivie de #", "secret\t#fin"],
  ])("refuse une valeur avec un %s", (_label, value) => {
    expect(() => parseSets([`PASSWORD=${value}`])).toThrow(/PASSWORD/);
  });

  it("accepte un # collé et les caractères d'URL courants", () => {
    expect(parseSets(["A=abc#def", "B=https://x.example/p?a=1&b=2#frag", "C=a-b_c.d/e:f@g%20h"])).toEqual({
      A: "abc#def",
      B: "https://x.example/p?a=1&b=2#frag",
      C: "a-b_c.d/e:f@g%20h",
    });
  });
});

describe("scripts/init-env.mjs", () => {
  it("écrit le fichier, affiche le chemin et les noms des variables, jamais leurs valeurs", () => {
    // Arrange
    const out = join(tempDir(), "generated.env");
    // Act
    const run = runCli(["--out", out, "--set", "FOO=bar", "--set", "BETTER_AUTH_URL=https://kessel.example.com"]);
    // Assert
    expect(run.status).toBe(0);
    const env = parseEnv(readFileSync(out, "utf8"));
    expect(env.FOO).toBe("bar");
    expect(env.BETTER_AUTH_URL).toBe("https://kessel.example.com");
    expect(findPublishedSecrets(env)).toEqual([]);
    const printed = run.stdout + run.stderr;
    expect(printed).toContain(out);
    expect(printed).toContain("BETTER_AUTH_SECRET");
    for (const key of ["BETTER_AUTH_SECRET", "PORTAL_JWT_SECRET", "WEBHOOK_ENCRYPTION_KEY", "POSTGRES_PASSWORD", "MINIO_SECRET_KEY"]) {
      expect(printed).not.toContain(env[key]);
    }
  });

  it("refuse d'écraser un fichier existant et le laisse identique", () => {
    // Arrange
    const out = join(tempDir(), "generated.env");
    expect(runCli(["--out", out]).status).toBe(0);
    const before = createHash("sha256").update(readFileSync(out)).digest("hex");
    // Act
    const second = runCli(["--out", out]);
    // Assert
    expect(second.status).toBe(1);
    expect(createHash("sha256").update(readFileSync(out)).digest("hex")).toBe(before);
  });

  it("refuse un --set au nom invalide sans écrire de fichier", () => {
    const out = join(tempDir(), "generated.env");
    const run = runCli(["--out", out, "--set", "bad-key=1"]);
    expect(run.status).toBe(1);
    expect(() => readFileSync(out)).toThrow();
  });
});
