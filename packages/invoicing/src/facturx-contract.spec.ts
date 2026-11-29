import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeVatTotals,
  COMMITMENT_NUMBER_LABEL,
  DEPOSIT_GAP_NOTE_SUFFIX,
  DEPOSIT_INVOICE_TITLE,
  DEPOSIT_NET_DUE_LABEL,
  DEPOSIT_PAID_ON_LABEL,
  DEPOSIT_REFERENCES_LABEL,
  LATE_PENALTIES_MENTION,
  NO_DISCOUNT_MENTION,
  OPERATION_CATEGORY_PDF_LABEL,
  pdfLegalLabels,
  RECOVERY_INDEMNITY_MENTION,
  SERVICE_CODE_LABEL,
  VAT_ON_DEBITS_MENTION,
  type InvoiceDto,
  type PdfLegalLocale,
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
    serviceCode: "SERV-01",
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
  commitmentNumber: "EJ-2026-0042",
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
    const phase3Keys = ["buyerReference", "orderReference", "billingRole", "priorInvoices", "paidAmount", "duePayableAmount", "deposit"];
    for (const key of ["operationCategory", "deliveryAddress", "vatOnDebitsApplies", ...phase3Keys]) {
      expect(root[key]).toEqual(fixture[key]);
    }
  });

  const locales: PdfLegalLocale[] = ["fr", "en"];
  const flatLabels = (locale: PdfLegalLocale): string[] => {
    const l = pdfLegalLabels(locale);
    return [
      ...Object.values(l.operationCategory),
      l.vatOnDebitsMention,
      l.latePenaltiesMention,
      l.recoveryIndemnityMention,
      l.noDiscountMention,
      l.depositInvoiceTitle,
      l.depositPaidOnLabel,
      l.depositNetDueLabel,
      l.depositReferencesLabel,
      l.depositGapNoteSuffix,
      l.commitmentNumberLabel,
      l.serviceCodeLabel,
    ];
  };

  it("pdfLegalLabels(fr) renvoie exactement les constantes françaises", () => {
    expect(pdfLegalLabels("fr")).toEqual({
      operationCategory: OPERATION_CATEGORY_PDF_LABEL,
      vatOnDebitsMention: VAT_ON_DEBITS_MENTION,
      latePenaltiesMention: LATE_PENALTIES_MENTION,
      recoveryIndemnityMention: RECOVERY_INDEMNITY_MENTION,
      noDiscountMention: NO_DISCOUNT_MENTION,
      depositInvoiceTitle: DEPOSIT_INVOICE_TITLE,
      depositPaidOnLabel: DEPOSIT_PAID_ON_LABEL,
      depositNetDueLabel: DEPOSIT_NET_DUE_LABEL,
      depositReferencesLabel: DEPOSIT_REFERENCES_LABEL,
      depositGapNoteSuffix: DEPOSIT_GAP_NOTE_SUFFIX,
      commitmentNumberLabel: COMMITMENT_NUMBER_LABEL,
      serviceCodeLabel: SERVICE_CODE_LABEL,
    });
  });

  it.each(locales)("libellés PDF %s présents à l'identique dans render.py", (locale) => {
    for (const label of flatLabels(locale)) {
      expect(renderPy).toContain(label);
    }
  });

  it("les libellés anglais diffèrent des français et sans tiret cadratin ni demi-cadratin (D-21)", () => {
    const fr = flatLabels("fr");
    flatLabels("en").forEach((label, i) => {
      expect(label).not.toBe(fr[i]);
      expect(label).not.toMatch(/[\u2013\u2014]/);
    });
  });
});
