import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { PAYMENT_KIND_LABEL, PAYMENT_STATUS_META } from "./model";

// Les libellés de paiement sont lus à l'appel : la langue active à ce moment-là fait foi.

describe("entities/payment/model en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("affiche les trois statuts de paiement en anglais, badges inchangés", () => {
    expect(PAYMENT_STATUS_META.PENDING.label).toBe("Pending");
    expect(PAYMENT_STATUS_META.PAID.label).toBe("Paid");
    expect(PAYMENT_STATUS_META.FAILED.label).toBe("Failed");
    expect(PAYMENT_STATUS_META.PAID.badge).toBe("bg-green-100 text-green-700");
  });

  it("affiche les natures de paiement en anglais", () => {
    expect(PAYMENT_KIND_LABEL).toEqual({ DEPOSIT: "Deposit", BALANCE: "Balance", INVOICE: "Invoice" });
  });

  it("revient au français après restauration de la langue", async () => {
    await i18n.changeLanguage("fr");
    expect(PAYMENT_STATUS_META.FAILED.label).toBe("Échoué");
    expect(PAYMENT_KIND_LABEL.BALANCE).toBe("Solde");
  });
});
