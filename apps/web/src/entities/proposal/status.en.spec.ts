import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { OUTCOME_KIND_META } from "@/entities/outcome/status";
import { PROPOSAL_STATUS_META } from "./status";

const FRENCH_ACCENT = /[éèêàçùôî]/;

describe("statuts de proposition et d'issue en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("libellés de statut de proposition en anglais", () => {
    expect(PROPOSAL_STATUS_META.DRAFT.label).toBe("Draft");
    expect(PROPOSAL_STATUS_META.SENT.label).toBe("Sent");
    expect(PROPOSAL_STATUS_META.SIGNED.label).toBe("Signed");
  });

  it("libellés d'issue en anglais", () => {
    expect(OUTCOME_KIND_META.WON.label).toBe("Won");
    expect(OUTCOME_KIND_META.LOST.label).toBe("Lost");
  });

  it("aucun libellé anglais ne porte d'accent français", () => {
    const labels = [
      ...Object.values(PROPOSAL_STATUS_META).map((meta) => meta.label),
      ...Object.values(OUTCOME_KIND_META).map((meta) => meta.label),
    ];
    for (const label of labels) expect(label).not.toMatch(FRENCH_ACCENT);
  });

  it("les classes de badge ne changent pas avec la langue", () => {
    expect(PROPOSAL_STATUS_META.SIGNED.badge).toContain("green");
    expect(OUTCOME_KIND_META.LOST.badge).toContain("red");
  });
});

describe("statuts de proposition et d'issue en français après retour", () => {
  it("retour au français", () => {
    expect(PROPOSAL_STATUS_META.DRAFT.label).toBe("Brouillon");
    expect(PROPOSAL_STATUS_META.SENT.label).toBe("Envoyée");
    expect(PROPOSAL_STATUS_META.SIGNED.label).toBe("Signée");
    expect(OUTCOME_KIND_META.WON.label).toBe("Gagné");
    expect(OUTCOME_KIND_META.LOST.label).toBe("Perdu");
  });
});
