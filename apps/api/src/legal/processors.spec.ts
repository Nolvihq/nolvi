import { describe, expect, it } from "vitest";
import { resolveInstanceConfig } from "@kessel/shared";
import { buildProcessors } from "./processors";
import { PRIVACY_TEMPLATE } from "./templates/privacy.template";
import { TERMS_TEMPLATE } from "./templates/terms.template";

// Liste publique des sous-traitants (plan 04-12, D-24) : dérivée de la config réelle, jamais déclarée à la main.

// Identifiants factices : un modèle réel n'a rien à faire dans une spec.
const AI_ENV = { AI_PROVIDER: "anthropic", KESSEL_AI_MODEL: "claude-test", ANTHROPIC_API_KEY: "sk-ant-api03-real" };

const keysFor = (env: Record<string, string | undefined>): string[] =>
  buildProcessors(resolveInstanceConfig(env)).map((processor) => processor.key);

describe("buildProcessors", () => {
  it("liste seulement l'hébergeur quand aucun service optionnel n'est configuré", () => {
    const processors = buildProcessors(resolveInstanceConfig({}));

    expect(processors).toEqual([
      { key: "hosting", name: null, role: "Hébergement de l'instance", country: null },
    ]);
  });

  it("ajoute le SMTP quand SMTP_HOST est renseigné", () => {
    expect(keysFor({ SMTP_HOST: "smtp.example.com" })).toEqual(["hosting", "smtp"]);
  });

  it("n'ajoute pas le SMTP quand SMTP_HOST est blanc", () => {
    expect(keysFor({ SMTP_HOST: "   " })).toEqual(["hosting"]);
  });

  it("n'ajoute pas Stripe sans secret de webhook", () => {
    expect(keysFor({ STRIPE_SECRET_KEY: "sk_live_realvalue" })).toEqual(["hosting"]);
  });

  it("ajoute Stripe avec la clé et le secret de webhook réels", () => {
    const processors = buildProcessors(
      resolveInstanceConfig({ STRIPE_SECRET_KEY: "sk_live_realvalue", STRIPE_WEBHOOK_SECRET: "whsec_realvalue" }),
    );

    expect(processors.map((p) => p.key)).toEqual(["hosting", "stripe"]);
    expect(processors[1]).toEqual({
      key: "stripe",
      name: "Stripe",
      role: "Paiement en ligne des factures et acomptes",
      country: null,
    });
  });

  it("n'ajoute pas Stripe avec des placeholders", () => {
    expect(keysFor({ STRIPE_SECRET_KEY: "sk_test_xxx", STRIPE_WEBHOOK_SECRET: "whsec_xxx" })).toEqual(["hosting"]);
  });

  it("ajoute l'IA configurée, nom et pays pris de PROCESSOR_AI_NAME et PROCESSOR_AI_COUNTRY", () => {
    const processors = buildProcessors(
      resolveInstanceConfig({ ...AI_ENV, PROCESSOR_AI_NAME: "Fournisseur X", PROCESSOR_AI_COUNTRY: "États-Unis" }),
    );

    expect(processors[1]).toEqual({
      key: "ai",
      name: "Fournisseur X",
      role: "Génération de propositions par IA",
      country: "États-Unis",
    });
  });

  it("laisse le nom et le pays de l'IA à null quand ils ne sont pas déclarés", () => {
    const processors = buildProcessors(resolveInstanceConfig(AI_ENV));

    expect(processors[1]).toMatchObject({ key: "ai", name: null, country: null });
  });

  it("n'ajoute pas l'IA avec un placeholder", () => {
    expect(keysFor({ ...AI_ENV, ANTHROPIC_API_KEY: "changeme" })).toEqual(["hosting"]);
  });

  it("n'ajoute aucun sous-traitant IA avec la seule clé Anthropic, sans AI_PROVIDER", () => {
    expect(keysFor({ ANTHROPIC_API_KEY: "sk-ant-api03-real", KESSEL_AI_MODEL: "claude-test" })).toEqual(["hosting"]);
  });

  it("garde l'ordre hébergeur, email, paiement, IA et recopie les valeurs PROCESSOR_*", () => {
    const processors = buildProcessors(
      resolveInstanceConfig({
        ...AI_ENV,
        STRIPE_SECRET_KEY: "sk_live_realvalue",
        STRIPE_WEBHOOK_SECRET: "whsec_realvalue",
        SMTP_HOST: "smtp.example.com",
        PROCESSOR_HOSTING_NAME: "OVH",
        PROCESSOR_SMTP_NAME: "Brevo",
        PROCESSOR_SMTP_COUNTRY: "France",
        PROCESSOR_SMTP_ROLE: "Emails transactionnels",
      }),
    );

    expect(processors.map((p) => p.key)).toEqual(["hosting", "smtp", "stripe", "ai"]);
    expect(processors[0]?.name).toBe("OVH");
    expect(processors[1]).toEqual({ key: "smtp", name: "Brevo", role: "Emails transactionnels", country: "France" });
  });
});

describe("modèles légaux livrés", () => {
  const FORBIDDEN = [/10 ans/i, /6 ans/i, /conforme au RGPD/i];

  it.each([
    ["CGU", TERMS_TEMPLATE],
    ["confidentialité", PRIVACY_TEMPLATE],
  ])("le modèle %s demande une relecture juridique", (_name, template) => {
    expect(template).toContain("À faire relire par un juriste");
  });

  it.each([
    ["CGU", TERMS_TEMPLATE],
    ["confidentialité", PRIVACY_TEMPLATE],
  ])("le modèle %s n'affirme ni durée légale ni conformité", (_name, template) => {
    for (const pattern of FORBIDDEN) expect(template).not.toMatch(pattern);
  });
});
