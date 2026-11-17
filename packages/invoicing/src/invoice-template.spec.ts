import { describe, expect, it, vi } from "vitest";
import { computeVatTotals, type InvoiceDto } from "@kessel/shared";
import { formatLegalId, renderInvoiceHtml } from "./invoice-template";
import { toInvoicePdfInput } from "./invoice-pdf.service";

// invoice-pdf.service importe @kessel/proposals -> @kessel/db, qui exige DATABASE_URL à l'import (aucune connexion).
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
});

const vat = computeVatTotals([{ unitPrice: "100", quantity: "1", vatRate: 0.2 }], "NORMAL");
const delivery = { street: "3 rue du Dépôt", postalCode: "13001", city: "Marseille", country: "FR" };

function dto(overrides: Partial<InvoiceDto> = {}): InvoiceDto {
  return {
    id: "inv-1",
    docType: "INVOICE",
    invoiceNumber: "FA-2026-0001",
    issuedAt: "2026-07-05T09:30:00.000Z",
    dueDate: "2026-08-04T00:00:00.000Z",
    operationCategory: "SERVICES",
    deliveryAddress: null,
    vatSnapshot: vat,
    sellerSnapshot: {
      name: "Kessel SAS",
      vatNumber: "FR12912345678",
      country: "FR",
      vatRegime: "NORMAL",
      siret: "55210055400005",
      vatOnDebits: true,
      routingAddress: null,
    },
    buyerSnapshot: { name: "Client SARL", siren: "852147963", isPublicEntity: false, country: "FR" },
    lines: [{ id: "l1", description: "Conseil", quantity: "1", unitPrice: "100", vatRate: "0.2000", position: 0 }],
    ...overrides,
  } as unknown as InvoiceDto;
}

// escapeHtml encode l'apostrophe : on la normalise pour comparer le texte lisible.
const html = (d: InvoiceDto): string => renderInvoiceHtml(toInvoicePdfInput(d)).replace(/&#0?39;|&#x27;/g, "'");

describe("formatLegalId", () => {
  it("groupe SIREN et SIRET", () => {
    expect(formatLegalId("552100554")).toBe("552 100 554");
    expect(formatLegalId("55210055400005")).toBe("552 100 554 00005");
    expect(formatLegalId("123")).toBe("123");
  });
});

describe("PDF facture : mentions de la réforme", () => {
  it("facture nouvelle services + débits : identifiants, nature, mention", () => {
    const out = html(dto());
    expect(toInvoicePdfInput(dto()).vatOnDebitsApplies).toBe(true);
    expect(out).toContain("SIREN 552 100 554 · SIRET 552 100 554 00005");
    expect(out).toContain("SIREN 852 147 963");
    expect(out).toContain("Nature de l'opération : Prestation de services");
    expect(out).toContain("Option pour le paiement de la taxe d'après les débits.");
  });

  it("GOODS : pas de mention débits ; MIXED : mention et libellé mixte", () => {
    const goods = dto({ operationCategory: "GOODS" });
    expect(toInvoicePdfInput(goods).vatOnDebitsApplies).toBe(false);
    expect(html(goods)).not.toContain("paiement de la taxe");
    const mixed = html(dto({ operationCategory: "MIXED" }));
    expect(mixed).toContain("Livraison de biens et prestation de services");
    expect(mixed).toContain("paiement de la taxe");
  });

  it("le template n'applique aucune règle : booléen seul", () => {
    const base = toInvoicePdfInput(dto({ operationCategory: "GOODS" }));
    expect(renderInvoiceHtml({ ...base, vatOnDebitsApplies: true })).toContain("paiement de la taxe");
    expect(renderInvoiceHtml({ ...base, vatOnDebitsApplies: false })).not.toContain("paiement de la taxe");
  });

  it("adresse de livraison", () => {
    const out = html(dto({ deliveryAddress: delivery }));
    expect(out).toContain("Adresse de livraison");
    expect(out).toContain("3 rue du Dépôt");
    expect(out).toContain("13001 Marseille");
  });

  it("client public : SIREN et SIRET", () => {
    const out = html(
      dto({ buyerSnapshot: { name: "Mairie", siren: "73282932000009", isPublicEntity: true, country: "FR" } }),
    );
    expect(out).toContain("SIREN 732 829 320");
    expect(out).toContain("SIRET 732 829 320 00009");
  });

  it("facture v1.2 : SIREN seul, aucune mention inventée", () => {
    const out = html(
      dto({
        operationCategory: null,
        sellerSnapshot: { name: "Kessel SAS", vatNumber: null, country: "FR", siren: "552100554" },
      }),
    );
    expect(out).toContain("SIREN 552 100 554");
    expect(out).not.toContain("Nature de");
    expect(out).not.toContain("paiement de la taxe");
    expect(out).not.toContain("SIRET");
  });

  it("échappe l'adresse de livraison (XSS)", () => {
    const out = html(dto({ deliveryAddress: { ...delivery, street: "<script>alert(1)</script>" } }));
    expect(out).toContain("&lt;script&gt;");
    expect(out).not.toContain("<script>alert");
  });

  it("CSS inline break-inside: avoid", () => {
    expect(html(dto())).toContain("break-inside: avoid");
  });
});
