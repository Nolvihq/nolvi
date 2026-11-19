import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeVatTotals,
  DEPOSIT_GAP_NOTE_SUFFIX,
  DEPOSIT_INVOICE_TITLE,
  DEPOSIT_NET_DUE_LABEL,
  DEPOSIT_PAID_ON_LABEL,
  DEPOSIT_REFERENCES_LABEL,
  OPERATION_CATEGORY_PDF_LABEL,
  VAT_ON_DEBITS_MENTION,
  type InvoiceDto,
} from "@kessel/shared";
import { toFacturxPayload } from "./facturx-payload";

// Test de contrat TS -> Python : les clés de toFacturxPayload doivent égaler celles de la fixture rejouée
// en pytest (plan 02-02). `extra="ignore"` côté Pydantic masquerait un champ mal nommé : ici il échoue.

const REPO_ROOT = resolve(__dirname, "../../..");
const fixture = JSON.parse(
  readFileSync(resolve(REPO_ROOT, "services/facturx/tests/fixtures/contract_payload.json"), "utf-8"),
) as Record<string, unknown>;
const renderPy = readFileSync(resolve(REPO_ROOT, "services/facturx/app/render.py"), "utf-8");

function keyPaths(value: unknown, prefix = ""): string[] {
  if (Array.isArray(value)) return value.length > 0 ? keyPaths(value[0], `${prefix}[]`) : [];
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return [path, ...keyPaths(child, path)];
  });
}

const vat = computeVatTotals([{ unitPrice: "19.99", quantity: "5", vatRate: 0.2 }], "NORMAL");

const dto = {
  id: "inv-1",
  orgId: "org-1",
  projectId: null,
  clientOrgId: "c-1",
  docType: "INVOICE",
  series: "FA",
  status: "ISSUED",
  invoiceNumber: "FA-2026-0001",
  issuedAt: "2026-07-05T09:30:00.000Z",
  dueDate: "2026-08-04T00:00:00.000Z",
  correctedInvoiceId: null,
  operationCategory: "MIXED",
  deliveryAddress: { street: "3 rue du Dépôt", postalCode: "13001", city: "Marseille", country: "FR" },
  vatSnapshot: vat,
  sellerSnapshot: {
    name: "Kessel SAS",
    vatNumber: "FR12912345678",
    country: "FR",
    vatRegime: "NORMAL",
    siret: "55210055400005",
    vatOnDebits: true,
    routingAddress: "552100554_FACT",
    legalStreet: "10 Rue de la Paix",
    legalPostalCode: "75002",
    legalCity: "Paris",
    legalCountry: "FR",
  },
  buyerSnapshot: {
    name: "Client Exemple SARL",
    siren: "73282932000009",
    isPublicEntity: true,
    routingAddress: null,
    country: "FR",
    street: "5 Avenue des Champs",
    postalCode: "69001",
    city: "Lyon",
  },
  htTotal: vat.ht,
  vatTotal: "19.99",
  ttcTotal: vat.ttc,
  currency: "EUR",
  depositPaymentId: null,
  depositSnapshot: null,
  priorInvoiceRefs: [],
  lines: [
    {
      id: "l1",
      sourceType: "FREE",
      timeEntryId: null,
      description: "Prestation de conseil",
      quantity: "5",
      unitPrice: "19.99",
      vatRate: "0.2000",
      position: 0,
    },
  ],
} as unknown as InvoiceDto;

describe("contrat Factur-X TS -> Python", () => {
  const payload = toFacturxPayload(dto) as unknown as Record<string, Record<string, unknown>>;

  it("mêmes chemins de clés que la fixture Python", () => {
    expect(keyPaths(payload).sort()).toEqual(keyPaths(fixture).sort());
  });

  it("mêmes valeurs d'identité que la fixture", () => {
    const fx = fixture as Record<string, Record<string, unknown>>;
    for (const key of ["siren", "siret", "routingAddress"]) {
      expect(payload.seller[key]).toBe(fx.seller[key]);
      expect(payload.buyer[key]).toBe(fx.buyer[key]);
    }
    const root = payload as unknown as Record<string, unknown>;
    const phase3Keys = ["billingRole", "priorInvoices", "paidAmount", "duePayableAmount", "deposit"];
    for (const key of ["operationCategory", "deliveryAddress", "vatOnDebitsApplies", ...phase3Keys]) {
      expect(root[key]).toEqual(fixture[key]);
    }
  });

  it("libellés PDF TS présents à l'identique dans render.py", () => {
    for (const label of [...Object.values(OPERATION_CATEGORY_PDF_LABEL), VAT_ON_DEBITS_MENTION]) {
      expect(renderPy).toContain(label);
    }
  });

  it("libellés d'acompte TS présents à l'identique dans render.py", () => {
    const labels = [
      DEPOSIT_INVOICE_TITLE,
      DEPOSIT_PAID_ON_LABEL,
      DEPOSIT_NET_DUE_LABEL,
      DEPOSIT_REFERENCES_LABEL,
      DEPOSIT_GAP_NOTE_SUFFIX,
    ];
    for (const label of labels) {
      expect(renderPy).toContain(label);
    }
  });
});
