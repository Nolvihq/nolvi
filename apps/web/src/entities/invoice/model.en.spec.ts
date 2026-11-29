import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { InvoiceListItemDto } from "@kessel/shared";
import { i18n } from "@/shared/i18n";
import {
  autoEmailNotice,
  depositDraftBanner,
  deliveryAddressErrors,
  formatDateParis,
  formatQuantity,
  formatVatRate,
  invoiceTitle,
  lineOriginLabel,
  roundingGapNote,
  undeductedDepositCopy,
  undeductedDepositLabel,
} from "./model";
import { selectionRequiredMessage, validateFreeLine, VAT_RATE_OPTIONS } from "./compose";

// Les helpers de la facture résolvent leur texte et leurs formats à l'appel : la langue active fait foi.

const DEPOSIT_DRAFT = { isDeposit: true, status: "DRAFT", docType: "INVOICE" } as const;

function draft(id: string): InvoiceListItemDto {
  return { ...DEPOSIT_DRAFT, id } as unknown as InvoiceListItemDto;
}

describe("entities/invoice/model en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("undeductedDepositCopy donne le singulier et le pluriel en anglais", () => {
    expect(undeductedDepositCopy(1).title).toBe("A project deposit is not deducted from this final invoice.");
    expect(undeductedDepositCopy(2).title).toBe("2 project deposits are not deducted from this final invoice.");
    expect(undeductedDepositCopy(2).success).toBe("Deposits deducted. Check the net amount to pay, then issue the invoice.");
  });

  it("undeductedDepositLabel formate la date au jour calendaire de Paris", () => {
    expect(undeductedDepositLabel({ invoiceNumber: "FA-2026-0001", collectedAt: "2026-10-18T22:30:00Z" })).toBe(
      "Deposit FA-2026-0001 · 19/10/2026",
    );
    expect(undeductedDepositLabel({ invoiceNumber: null, collectedAt: "2026-11-18T00:00:00.000Z" })).toBe(
      "Deposit collected on 18/11/2026 (no invoice)",
    );
  });

  it("roundingGapNote garde les montants formatés par formatEur", () => {
    const note = roundingGapNote(5, "1200.00");
    expect(note).toBe(
      "Gap of €0.05 between the invoice total incl. VAT and the amount collected (€1,200.00): rounding of the amount excl. VAT and of the VAT.",
    );
    expect(note).not.toMatch(/[àâçéèêëîïôûù]/i);
  });

  it("autoEmailNotice garde la teinte et traduit le texte", () => {
    const notice = autoEmailNotice({ status: "NO_SMTP" } as Parameters<typeof autoEmailNotice>[0]);
    expect(notice).toEqual({
      tone: "amber",
      text: "Email not sent: SMTP is not configured. Download the PDF to send it yourself.",
    });
    expect(autoEmailNotice(null)).toBeNull();
  });

  it("depositDraftBanner traduit le titre au singulier et au pluriel", () => {
    expect(depositDraftBanner([draft("a")])?.title).toBe("A deposit invoice is waiting to be issued.");
    const many = depositDraftBanner([draft("a"), draft("b")]);
    expect(many?.title).toBe("2 deposit invoices are waiting to be issued.");
    expect(many?.linkLabel).toBe("View the drafts");
    expect(many?.href).toBe("/invoices?status=DRAFT");
  });

  it("invoiceTitle, lineOriginLabel et messages de validation sont en anglais", () => {
    expect(invoiceTitle({ docType: "INVOICE", status: "ISSUED", invoiceNumber: "FA-1" })).toBe("Invoice FA-1");
    expect(invoiceTitle({ docType: "INVOICE", status: "DRAFT", invoiceNumber: null, isDeposit: true })).toBe(
      "Draft deposit invoice",
    );
    expect(lineOriginLabel({ sourceType: "DEPOSIT", quantity: "-1" }, "INVOICE")).toBe("Deposit deducted");
    expect(lineOriginLabel({ sourceType: "TIME", quantity: "2" }, "INVOICE")).toBe("Time");
    expect(validateFreeLine({ description: " ", quantity: "0", unitPrice: "x" })).toEqual({
      description: "Description required.",
      quantity: "Invalid quantity.",
      unitPrice: "Invalid price.",
    });
    expect(selectionRequiredMessage()).toBe("Select at least one line or time entry, or add a free line.");
    expect(deliveryAddressErrors({ street: "1 rue", postalCode: "", city: "", country: "" }).country).toBe(
      "Choose a country for the delivery address.",
    );
  });

  it("formate taux, quantité et date selon la langue", () => {
    expect(formatVatRate("0.0550")).toBe("5.5%");
    expect(formatVatRate("0.2000")).toBe("20%");
    expect(formatQuantity("1.5000")).toBe("1.5");
    expect(formatQuantity("-0.0833")).toBe("−0.0833");
    expect(formatDateParis("2026-10-18T22:30:00Z")).toBe("19/10/2026");
    expect(VAT_RATE_OPTIONS.map((o) => o.label)).toEqual(["20%", "10%", "5.5%", "2.1%", "0%"]);
  });

  it("revient au français après restauration de la langue", async () => {
    await i18n.changeLanguage("fr");
    expect(formatVatRate("0.0550")).toBe("5,5 %");
    expect(VAT_RATE_OPTIONS.map((o) => o.label)).toEqual(["20 %", "10 %", "5,5 %", "2,1 %", "0 %"]);
    expect(undeductedDepositCopy(1).title).toBe("Un acompte du projet n'est pas déduit de ce solde.");
  });
});
