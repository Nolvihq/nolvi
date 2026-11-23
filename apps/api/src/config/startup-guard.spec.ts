import { describe, expect, it } from "vitest";
import { aiStartupWarnings, assertAuthMailerRegistered, assertStartupConfig, StartupConfigError } from "./startup-guard";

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
