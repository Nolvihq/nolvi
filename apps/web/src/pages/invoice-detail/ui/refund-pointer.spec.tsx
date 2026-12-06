import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import type { InvoiceDetailDto } from "@nolvi/shared";
import { RefundPointer } from "./refund-pointer";

// Rendu HTML statique du renvoi vers le remboursement de l'avoir (S4) : donnée du DTO, rien de plus.

type PointerInvoice = Pick<InvoiceDetailDto, "docType" | "creditNoteRefund" | "creditNoteId" | "creditNoteNumber">;

const invoice = (overrides: Partial<PointerInvoice> = {}): PointerInvoice => ({
  docType: "INVOICE",
  creditNoteRefund: { status: "PENDING" },
  creditNoteId: "cn-1",
  creditNoteNumber: "AV-2026-0001",
  ...overrides,
});

const render = (dto: PointerInvoice) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <RefundPointer invoice={dto} />
    </MemoryRouter>,
  );

describe("RefundPointer", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("fr");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("PENDING : libellé, pastille En cours et lien avec le numéro de l'avoir", () => {
    const html = render(invoice());
    expect(html).toContain("Remboursement du client :");
    expect(html).toContain("En cours");
    expect(html).toContain("Voir l&#x27;avoir AV-2026-0001");
    expect(html).toContain('href="/invoices/cn-1"');
  });

  it("MANUAL_DONE : pastille Remboursé hors Stripe", () => {
    expect(render(invoice({ creditNoteRefund: { status: "MANUAL_DONE" } }))).toContain("Remboursé hors Stripe");
  });

  it("creditNoteRefund null : rien", () => {
    expect(render(invoice({ creditNoteRefund: null }))).toBe("");
  });

  it("avoir sans id : rien", () => {
    expect(render(invoice({ creditNoteId: null }))).toBe("");
  });

  it("un avoir lui-même : rien (le remboursement est sur sa propre carte)", () => {
    expect(render(invoice({ docType: "CREDIT_NOTE" }))).toBe("");
  });

  it("anglais : libellés traduits", async () => {
    await i18n.changeLanguage("en");
    const html = render(invoice());
    expect(html).toContain("Customer refund:");
    expect(html).toContain("View credit note AV-2026-0001");
  });
});
