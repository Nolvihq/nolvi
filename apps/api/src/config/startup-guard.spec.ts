import { describe, expect, it } from "vitest";
import {
  aiStartupWarnings,
  assertAuthMailerRegistered,
  assertMigrationConfig,
  assertStartupConfig,
  StartupConfigError,
} from "./startup-guard";
import { findPublishedSecrets } from "./published-secrets";

const OPEN_WITHOUT_SMTP =
  "SIGNUP_MODE=open exige un serveur SMTP : renseignez SMTP_HOST ou passez SIGNUP_MODE=closed.";

describe("assertStartupConfig (D-03)", () => {
  it("refuse le mode ouvert sans SMTP_HOST avec le message de l'UI-SPEC", () => {
    expect(() => assertStartupConfig({ SIGNUP_MODE: "open" })).toThrow(StartupConfigError);
    expect(() => assertStartupConfig({ SIGNUP_MODE: "open" })).toThrow(OPEN_WITHOUT_SMTP);
  });

  it("refuse le mode ouvert quand SMTP_HOST est blanc ou vide", () => {
    expect(() => assertStartupConfig({ SIGNUP_MODE: "open", SMTP_HOST: "  " })).toThrow(OPEN_WITHOUT_SMTP);
    expect(() => assertStartupConfig({ SIGNUP_MODE: "open", SMTP_HOST: "" })).toThrow(OPEN_WITHOUT_SMTP);
  });

  it("accepte le mode ouvert avec un serveur SMTP", () => {
    expect(() => assertStartupConfig({ SIGNUP_MODE: "open", SMTP_HOST: "smtp.ex.fr" })).not.toThrow();
  });

  it("accepte le mode fermé sans SMTP, explicite ou par défaut", () => {
    expect(() => assertStartupConfig({ SIGNUP_MODE: "closed" })).not.toThrow();
    expect(() => assertStartupConfig({})).not.toThrow();
  });

  it("refuse la production sans BETTER_AUTH_URL (injection d'hôte dans les liens)", () => {
    const message = "BETTER_AUTH_URL est requis en production";
    expect(() => assertStartupConfig({ NODE_ENV: "production" })).toThrow(message);
    expect(() => assertStartupConfig({ NODE_ENV: "production", BETTER_AUTH_URL: "  " })).toThrow(message);
  });

  it("accepte la production avec BETTER_AUTH_URL, et l'absence de BETTER_AUTH_URL hors production", () => {
    expect(() => assertStartupConfig({ NODE_ENV: "production", BETTER_AUTH_URL: "https://kessel.example.fr" })).not.toThrow();
    expect(() => assertStartupConfig({ NODE_ENV: "test" })).not.toThrow();
    expect(() => assertStartupConfig({})).not.toThrow();
  });
});

describe("assertStartupConfig : BETTER_AUTH_URL illisible", () => {
  it("refuse une valeur renseignée qui n'est pas une URL http(s) absolue, en production comme ailleurs", () => {
    for (const BETTER_AUTH_URL of ["kessel.example.fr", "localhost:3000", "not a url", "ftp://kessel.example.fr", "javascript:alert(1)"]) {
      expect(() => assertStartupConfig({ NODE_ENV: "production", BETTER_AUTH_URL })).toThrow("BETTER_AUTH_URL est invalide");
      expect(() => assertStartupConfig({ BETTER_AUTH_URL })).toThrow(StartupConfigError);
    }
  });

  it("accepte http (instance locale ou derrière proxy) et https, avec port et chemin", () => {
    for (const BETTER_AUTH_URL of ["http://localhost", "http://localhost:3000", "https://kessel.example.fr", " https://kessel.example.fr/ "]) {
      expect(() => assertStartupConfig({ NODE_ENV: "production", BETTER_AUTH_URL })).not.toThrow();
    }
  });
});

describe("assertAuthMailerRegistered", () => {
  it("refuse SMTP configuré sans pont mailer enregistré", () => {
    expect(() => assertAuthMailerRegistered({ SMTP_HOST: "smtp.ex.fr" }, false)).toThrow(StartupConfigError);
  });

  it("accepte SMTP configuré avec le pont enregistré, et l'absence de pont sans SMTP", () => {
    expect(() => assertAuthMailerRegistered({ SMTP_HOST: "smtp.ex.fr" }, true)).not.toThrow();
    expect(() => assertAuthMailerRegistered({}, false)).not.toThrow();
  });
});

describe("aiStartupWarnings (D-12)", () => {
  const WARNING =
    "ANTHROPIC_API_KEY est renseignée mais AI_PROVIDER est vide : l'IA est désactivée. Ajoutez AI_PROVIDER=anthropic et le modèle pour la réactiver (voir UPGRADE.md).";

  it("avertit quand la clé Anthropic est réelle et AI_PROVIDER vide ou absent", () => {
    expect(aiStartupWarnings({ ANTHROPIC_API_KEY: "sk-ant-api03-real" })).toEqual([WARNING]);
    expect(aiStartupWarnings({ ANTHROPIC_API_KEY: "sk-ant-api03-real", AI_PROVIDER: "  " })).toEqual([WARNING]);
  });

  it("ne cite jamais la valeur de la clé", () => {
    expect(aiStartupWarnings({ ANTHROPIC_API_KEY: "sk-ant-api03-real" }).join(" ")).not.toContain("sk-ant-api03-real");
  });

  it("ne dit rien sans clé réelle ou avec un fournisseur déclaré", () => {
    expect(aiStartupWarnings({})).toEqual([]);
    expect(aiStartupWarnings({ ANTHROPIC_API_KEY: "changeme-anthropic-api-key" })).toEqual([]);
    expect(aiStartupWarnings({ ANTHROPIC_API_KEY: "sk-ant-api03-real", AI_PROVIDER: "anthropic" })).toEqual([]);
  });
});

describe("assertMigrationConfig (G-07-19)", () => {
  const VALID = { DATABASE_URL: "postgresql://u:secret-pw@db:5432/k", BETTER_AUTH_URL: "https://kessel.example.fr" };

  it("refuse une DATABASE_URL blanche avec le message existant", () => {
    expect(() => assertMigrationConfig({ ...VALID, DATABASE_URL: "  " })).toThrow(StartupConfigError);
    expect(() => assertMigrationConfig({ BETTER_AUTH_URL: VALID.BETTER_AUTH_URL })).toThrow(
      "DATABASE_URL est absente : impossible de migrer la base.",
    );
  });

  it("refuse un BETTER_AUTH_URL blanc ou absent, quel que soit NODE_ENV", () => {
    for (const nodeEnv of [undefined, "development", "test", "production"]) {
      const env = { DATABASE_URL: VALID.DATABASE_URL, NODE_ENV: nodeEnv };
      expect(() => assertMigrationConfig(env)).toThrow(StartupConfigError);
      expect(() => assertMigrationConfig(env)).toThrow("BETTER_AUTH_URL");
      expect(() => assertMigrationConfig({ ...env, BETTER_AUTH_URL: "  " })).toThrow("BETTER_AUTH_URL");
    }
  });

  it("refuse un BETTER_AUTH_URL qui n'est pas une URL http(s) absolue", () => {
    for (const bad of ["kessel.example.fr", "ftp://x"]) {
      expect(() => assertMigrationConfig({ ...VALID, BETTER_AUTH_URL: bad })).toThrow(
        "BETTER_AUTH_URL est invalide : renseignez une URL absolue http(s)://... (ex. https://kessel.example.fr).",
      );
    }
  });

  it("accepte une configuration valide", () => {
    expect(() => assertMigrationConfig(VALID)).not.toThrow();
    expect(() => assertMigrationConfig({ ...VALID, BETTER_AUTH_URL: "http://localhost" })).not.toThrow();
  });

  it("ne cite jamais la valeur d'une variable", () => {
    const messages: string[] = [];
    for (const env of [
      { DATABASE_URL: VALID.DATABASE_URL },
      { DATABASE_URL: VALID.DATABASE_URL, BETTER_AUTH_URL: "hote-interne-prive" },
      { BETTER_AUTH_URL: "http://localhost" },
    ]) {
      try {
        assertMigrationConfig(env);
      } catch (err) {
        messages.push((err as Error).message);
      }
    }
    expect(messages).toHaveLength(3);
    for (const message of messages) {
      expect(message).not.toContain("secret-pw");
      expect(message).not.toContain("hote-interne-prive");
    }
  });
});

describe("secrets d'exemple publiés (D-14)", () => {
  const PRODUCTION = {
    NODE_ENV: "production",
    DATABASE_URL: "postgresql://u:fresh-pass@db:5432/k",
    BETTER_AUTH_URL: "https://kessel.example.com",
  };

  it("assertMigrationConfig refuse en production la clé de webhook publiée, sans citer sa valeur", () => {
    // Arrange
    const env = { ...PRODUCTION, WEBHOOK_ENCRYPTION_KEY: "a".repeat(64) };
    // Act
    let caught: unknown;
    try {
      assertMigrationConfig(env);
    } catch (err) {
      caught = err;
    }
    // Assert
    expect(caught).toBeInstanceOf(StartupConfigError);
    expect((caught as Error).message).toContain("WEBHOOK_ENCRYPTION_KEY");
    expect((caught as Error).message).not.toContain("aaaa");
  });

  it("assertMigrationConfig accepte les valeurs d'exemple hors production (dev, specs, CI)", () => {
    const env = { ...PRODUCTION, WEBHOOK_ENCRYPTION_KEY: "a".repeat(64) };
    expect(() => assertMigrationConfig({ ...env, NODE_ENV: "test" })).not.toThrow();
    expect(() => assertMigrationConfig({ ...env, NODE_ENV: undefined })).not.toThrow();
  });

  it("assertStartupConfig refuse en production le secret JWT du portail publié et le nomme", () => {
    const env = {
      NODE_ENV: "production",
      BETTER_AUTH_URL: "https://kessel.example.com",
      PORTAL_JWT_SECRET: "change-me-portal-secret-min-32-characters-long",
    };
    expect(() => assertStartupConfig(env)).toThrow(StartupConfigError);
    expect(() => assertStartupConfig(env)).toThrow("PORTAL_JWT_SECRET");
    expect(() => assertStartupConfig({ ...env, NODE_ENV: "test" })).not.toThrow();
  });

  it("findPublishedSecrets renvoie chaque variable fautive, triée", () => {
    const env = {
      WEBHOOK_ENCRYPTION_KEY: "a".repeat(64),
      BETTER_AUTH_SECRET: "test-secret-not-for-prod-min32-padding",
      STRIPE_WEBHOOK_SECRET: " whsec_xxx ",
      MINIO_SECRET_KEY: "changeme-minio",
      SIGNING_P12_PASSPHRASE: "changeme-p12-passphrase",
      PAYMENT_LINK_SECRET: "test-payment-link-secret-min-32-chars-ok",
      PORTAL_JWT_SECRET: "test-portal-secret-32chars-minimum-ok",
      DATABASE_URL: "postgresql://kessel:changeme-postgres@postgres:5432/kessel?schema=public",
    };
    expect(findPublishedSecrets(env)).toEqual([
      "BETTER_AUTH_SECRET",
      "DATABASE_URL",
      "MINIO_SECRET_KEY",
      "PAYMENT_LINK_SECRET",
      "PORTAL_JWT_SECRET",
      "SIGNING_P12_PASSPHRASE",
      "STRIPE_WEBHOOK_SECRET",
      "WEBHOOK_ENCRYPTION_KEY",
    ]);
  });

  it("findPublishedSecrets ne signale rien pour des valeurs fraîches", () => {
    const env = {
      BETTER_AUTH_SECRET: "3f9c1e7a5b2d4c6e8f0a1b3c5d7e9f1a3b5c7d9e1f3a5b7c9d1e3f5a7b9c1d3e",
      PORTAL_JWT_SECRET: "Zq8xWm3kP0vN7rT2yB5uH9cL4dF6gJ1sA8eQ3wR0tY7iO2pK5zX9nM4bV6cL1aS3",
      WEBHOOK_ENCRYPTION_KEY: "0123456789abcdef".repeat(4),
      DATABASE_URL: "postgresql://kessel:9b2e7d1c4a6f8e0b3d5c7a9e1f2b4d6c@postgres:5432/kessel",
    };
    expect(findPublishedSecrets(env)).toEqual([]);
    expect(findPublishedSecrets({})).toEqual([]);
  });

  it("findPublishedSecrets signale DATABASE_URL dont le mot de passe est publié, et ignore une URL illisible", () => {
    expect(findPublishedSecrets({ DATABASE_URL: "postgresql://kessel:kessel@postgres:5432/kessel" })).toEqual(["DATABASE_URL"]);
    expect(findPublishedSecrets({ DATABASE_URL: "pas une url" })).toEqual([]);
    expect(findPublishedSecrets({ DATABASE_URL: "postgresql://kessel:%E0%A4%A@db/k" })).toEqual([]);
  });

  it("findPublishedSecrets ne refuse ni la clé Stripe factice ni la clé Anthropic d'exemple", () => {
    expect(findPublishedSecrets({ STRIPE_SECRET_KEY: "sk_test_xxx", ANTHROPIC_API_KEY: "changeme-anthropic-api-key" })).toEqual([]);
  });
});
