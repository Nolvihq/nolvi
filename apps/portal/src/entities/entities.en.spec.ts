import { beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { PAYMENT_KIND_LABEL, PAYMENT_STATUS_META } from "@/entities/payment/model";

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
});
