import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import {
  DRAFT_INVOICE_BADGE,
  INVOICED_BADGE,
  LOCK_TOOLTIPS,
  rejectedTooltip,
  TIME_ENTRY_STATUS_META,
} from "./status";

// Libellés de statut des saisies de temps : ils suivent la langue active, lue à chaque accès (I18N-01).

describe("statuts de saisie en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it.each([
    ["DRAFT", "Draft"],
    ["SUBMITTED", "Submitted"],
    ["APPROVED", "Approved"],
    ["REJECTED", "Rejected"],
  ] as const)("affiche le statut %s en anglais", (status, label) => {
    expect(TIME_ENTRY_STATUS_META[status].label).toBe(label);
  });

  it("affiche les badges de facturation en anglais", () => {
    expect(INVOICED_BADGE.label).toBe("Invoiced");
    expect(DRAFT_INVOICE_BADGE.label).toBe("In draft invoice");
  });

  it("affiche les infobulles de verrou en anglais", () => {
    expect(LOCK_TOOLTIPS.submitted).toBe("Locked: awaiting approval.");
    expect(LOCK_TOOLTIPS.approved).toBe("Locked: entry approved.");
    expect(LOCK_TOOLTIPS.invoiced).toBe("Locked: entry invoiced.");
    expect(LOCK_TOOLTIPS["draft-invoice"]).toBe("Included in a draft invoice. Locked until the draft is deleted.");
    expect(rejectedTooltip()).toBe("Rejected: edit the entry to return it to draft.");
  });

  it("revient au français après changeLanguage('fr')", async () => {
    await i18n.changeLanguage("fr");
    expect(TIME_ENTRY_STATUS_META.APPROVED.label).toBe("Approuvé");
    expect(INVOICED_BADGE.label).toBe("Facturé");
    expect(rejectedTooltip()).toBe("Rejetée : modifiez la saisie pour la repasser en brouillon.");
  });
});
