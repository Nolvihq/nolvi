import { beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { PAYMENT_KIND_LABEL, PAYMENT_STATUS_META } from "@/entities/payment/model";
import { PROPOSAL_STATUS_META } from "@/entities/proposal/status";
import { PROJECT_STATUS_META } from "@/entities/project/status";

// test-setup.ts remet fr après chaque test.
describe("entités du portail en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("rend les statuts de paiement en anglais", () => {
    expect(PAYMENT_STATUS_META.PENDING.label).toBe("Pending");
    expect(PAYMENT_STATUS_META.PAID.label).toBe("Paid");
    expect(PAYMENT_STATUS_META.FAILED.label).toBe("Failed");
  });

  it("rend les natures de paiement en anglais", () => {
    expect(PAYMENT_KIND_LABEL.DEPOSIT).toBe("Deposit");
    expect(PAYMENT_KIND_LABEL.BALANCE).toBe("Balance");
    expect(PAYMENT_KIND_LABEL.INVOICE).toBe("Invoice");
  });

  it("suit la langue active à la lecture, sans valeur figée à l'import", async () => {
    expect(PAYMENT_STATUS_META.PAID.label).toBe("Paid");
    await i18n.changeLanguage("fr");
    expect(PAYMENT_STATUS_META.PAID.label).toBe("Payé");
    expect(PAYMENT_KIND_LABEL.DEPOSIT).toBe("Acompte");
  });

  it("rend les statuts de proposition en anglais", () => {
    expect(PROPOSAL_STATUS_META.DRAFT.label).toBe("Draft");
    expect(PROPOSAL_STATUS_META.SENT.label).toBe("Sent");
    expect(PROPOSAL_STATUS_META.SIGNED.label).toBe("Signed");
  });

  it("rend les statuts de projet en anglais", () => {
    expect(PROJECT_STATUS_META.ACTIVE.label).toBe("Active");
    expect(PROJECT_STATUS_META.COMPLETED.label).toBe("Completed");
    expect(PROJECT_STATUS_META.CANCELLED.label).toBe("Cancelled");
  });

  it("garde les libellés français de proposition et de projet en fr", async () => {
    await i18n.changeLanguage("fr");
    expect(PROPOSAL_STATUS_META.SENT.label).toBe("Envoyée");
    expect(PROPOSAL_STATUS_META.SIGNED.label).toBe("Signée");
    expect(PROJECT_STATUS_META.COMPLETED.label).toBe("Terminé");
    expect(PROJECT_STATUS_META.CANCELLED.label).toBe("Annulé");
  });
});
