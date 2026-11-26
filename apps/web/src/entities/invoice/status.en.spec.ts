import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { FACTURX_STATUS_META, INVOICE_STATUS_META, INVOICE_TOOLTIP, legalItemLabel, LINE_SOURCE_LABEL } from "./status";

// Les libellés sont lus à l'appel : la langue active à ce moment-là fait foi.

describe("entities/invoice/status en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("affiche les cinq statuts de facture en anglais", () => {
    expect(INVOICE_STATUS_META.DRAFT.label).toBe("Draft");
    expect(INVOICE_STATUS_META.ISSUED.label).toBe("Issued");
    expect(INVOICE_STATUS_META.OVERDUE.label).toBe("Overdue");
    expect(INVOICE_STATUS_META.PAID.label).toBe("Paid");
    expect(INVOICE_STATUS_META.CREDIT_NOTE.label).toBe("Credit note");
  });

  it("affiche les trois statuts Factur-X en anglais", () => {
    expect(FACTURX_STATUS_META.PENDING.label).toBe("In progress");
    expect(FACTURX_STATUS_META.DONE.label).toBe("Ready");
    expect(FACTURX_STATUS_META.FAILED.label).toBe("Failed");
  });

  it("garde les classes de badge identiques dans les deux langues", () => {
    expect(INVOICE_STATUS_META.OVERDUE.badge).toBe("bg-red-100 text-red-700");
  });

  it("traduit les origines de ligne, les infobulles et les champs légaux", () => {
    expect(LINE_SOURCE_LABEL.DEPOSIT).toBe("Deposit");
    expect(INVOICE_TOOLTIP.ownerOnly).toBe("Restricted to the organisation owner.");
    expect(INVOICE_TOOLTIP.creditNoteExists).toBe("A credit note already exists for this invoice.");
    expect(legalItemLabel({ scope: "seller", field: "siret" })).toBe("SIRET of your organisation (14 digits)");
    expect(legalItemLabel({ scope: "buyer", field: "siret" })).toBe("SIRET of the client (14 digits, public entity)");
  });

  it("traduit les items invalides et les nouveaux champs", () => {
    expect(legalItemLabel({ scope: "seller", field: "siret", kind: "invalid" })).toBe(
      "Your organisation SIRET is not valid: check the digits.",
    );
    expect(legalItemLabel({ scope: "buyer", field: "siret", kind: "invalid" })).toBe(
      "The client SIREN or SIRET is not valid: check the digits.",
    );
    expect(legalItemLabel({ scope: "buyer", field: "routingAddress", kind: "invalid" })).toBe(
      "The client e-invoicing address is not valid.",
    );
    expect(legalItemLabel({ scope: "seller", field: "routingAddress", kind: "invalid" })).toBe(
      "Your e-invoicing address is not valid.",
    );
    expect(legalItemLabel({ scope: "invoice", field: "dueDate", kind: "invalid" })).toBe(
      "The due date is before the issue date: change it.",
    );
    expect(legalItemLabel({ scope: "seller", field: "vatNumber" })).toBe("Your organisation VAT number");
    expect(legalItemLabel({ scope: "invoice", field: "lines" })).toBe("At least one invoice line");
    expect(legalItemLabel({ scope: "invoice", field: "dueDate" })).toBe("Invoice due date");
  });

  it("revient au français après restauration de la langue", async () => {
    expect(INVOICE_STATUS_META.PAID.label).toBe("Paid");
    await i18n.changeLanguage("fr");
    expect(INVOICE_STATUS_META.PAID.label).toBe("Payée");
    expect(INVOICE_TOOLTIP.legalIncomplete).toBe("Complétez les informations de la facture avant d'émettre.");
    expect(legalItemLabel({ scope: "buyer", field: "siret" })).toBe("SIRET du client (14 chiffres, entité publique)");
  });
});
