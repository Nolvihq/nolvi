import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FirstRunChecklistDto, InstanceStatusDto } from "@kessel/shared";
import { i18n } from "@/shared/i18n";
import { checklistView, instanceAiLine, instanceLines } from "./model";

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

afterEach(async () => {
  await i18n.changeLanguage("fr");
});

const FRENCH_ACCENT = /[éèêàçùôî]/;

const INSTANCE: InstanceStatusDto = {
  smtp: false,
  stripe: false,
  ai: { configured: false, provider: null, model: null, modelStatus: null },
  publicUrlIsLocal: true,
};

const DTO: FirstRunChecklistDto = {
  orgId: "org-1",
  steps: {
    legalIdentity: { done: false, missing: [{ scope: "seller", field: "siret" }] },
    firstClient: { done: false },
    firstProposalSent: { done: false },
    firstInvoiceIssued: { done: false },
  },
  doneCount: 0,
  total: 4,
  instance: INSTANCE,
};

describe("checklistView en anglais", () => {
  it("donne le titre anglais de chaque étape", () => {
    const view = checklistView(DTO, false);
    if (view.kind !== "card") throw new Error("carte attendue");
    expect(view.steps.map((step) => step.label)).toEqual([
      "Complete legal identity",
      "Create your first client",
      "Send your first proposal",
      "Issue your first invoice",
    ]);
  });

  it("donne l'aide et le lien d'action en anglais", () => {
    const view = checklistView(DTO, false);
    if (view.kind !== "card") throw new Error("carte attendue");
    expect(view.steps[1].description).toBe("You need a client to issue an invoice.");
    expect(view.steps[1].action?.label).toBe("Add a client");
    expect(view.steps[2].action?.label).toBe("View proposals");
    expect(view.steps[3].action?.label).toBe("View invoices");
  });

  it("ne renvoie aucune lettre accentuée française", () => {
    const view = checklistView(DTO, false);
    if (view.kind !== "card") throw new Error("carte attendue");
    const texts = view.steps.flatMap((step) => [step.label, step.description ?? "", step.action?.label ?? ""]);
    for (const text of texts) expect(text).not.toMatch(FRENCH_ACCENT);
  });
});

describe("instanceLines et instanceAiLine en anglais", () => {
  it("explique chaque service non configuré en anglais", () => {
    expect(instanceLines(INSTANCE).map((line) => line.text)).toEqual([
      "Email (SMTP) not configured: no email verification, no password reset by email, no monthly invoice export.",
      "Payment (Stripe) not configured: payment links are not available.",
      "AI not configured: proposal generation with AI is unavailable.",
      "The public URL of the instance points to localhost: the links in emails will not work from another machine.",
    ]);
  });

  it("donne la ligne IA configurée avec le statut du modèle", () => {
    expect(instanceAiLine({ configured: true, provider: "anthropic", model: "m-1", modelStatus: "tested" })).toBe(
      "AI: configured (anthropic, m-1). Model tested by the project.",
    );
    expect(instanceAiLine({ configured: true, provider: "anthropic", model: "m-1", modelStatus: "untested" })).toBe(
      "AI: configured (anthropic, m-1). Model not tested.",
    );
  });

  it("ne renvoie aucune lettre accentuée française", () => {
    const texts = instanceLines({ ...INSTANCE, smtp: true, stripe: true }).map((line) => line.text);
    for (const text of texts) expect(text).not.toMatch(FRENCH_ACCENT);
  });
});
