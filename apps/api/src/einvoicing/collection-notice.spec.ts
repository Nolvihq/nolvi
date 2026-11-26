import type { InvoiceDto } from "@kessel/shared";
import { describe, expect, it } from "vitest";
import { buildCollectionNotice } from "./collection-notice";

// Décision pure du statut « Encaissée » (212, D-02, D-03) : filtre du périmètre et ventilation par taux de TVA.
// Chiffres du solde à deux taux de services/facturx/tests/conftest.py (_payload_solde_deux_taux).

type DtoOverrides = Partial<
  Pick<InvoiceDto, "docType" | "depositPaymentId" | "ttcTotal" | "paidAt" | "operationCategory" | "vatSnapshot">
> & { sellerSnapshot?: unknown };

function makeDto(overrides: DtoOverrides = {}): InvoiceDto {
  const dto = {
    docType: "INVOICE",
    depositPaymentId: null,
    ttcTotal: "685.20",
    paidAt: "2026-11-26T00:00:00.000Z",
    operationCategory: "SERVICES",
    vatSnapshot: {
      ht: "600.00",
      ttc: "685.20",
      regime: "NORMAL",
      legalMention: null,
      tva: [
        { rate: 5.5, base: "240.00", amount: "13.20" },
        { rate: 20, base: "360.00", amount: "72.00" },
      ],
    },
    sellerSnapshot: { vatRegime: "NORMAL", vatOnDebits: false },
    ...overrides,
  };
  return dto as unknown as InvoiceDto;
}

describe("buildCollectionNotice : solde à deux taux (D-03)", () => {
  it("un solde de services à deux taux donne un montant TTC par taux, somme égale à ttcTotal", () => {
    const decision = buildCollectionNotice(makeDto());

    expect(decision).toEqual({
      due: true,
      paidOn: "2026-11-26",
      amounts: [
        { vatRatePercent: "5.5", amount: "253.20" },
        { vatRatePercent: "20", amount: "432.00" },
      ],
    });
    if (!decision.due) throw new Error("décision attendue : due");
    const sum = decision.amounts.reduce((acc, a) => acc + Number(a.amount), 0);
    expect(sum.toFixed(2)).toBe("685.20");
  });

  it("paidOn est le jour calendaire Europe/Paris de paidAt", () => {
    const decision = buildCollectionNotice(makeDto({ paidAt: "2026-11-25T23:30:00.000Z" }));

    expect(decision).toMatchObject({ due: true, paidOn: "2026-11-26" });
  });
});

describe("buildCollectionNotice : filtre D-02", () => {
  const notDue = (dto: InvoiceDto) => buildCollectionNotice(dto);

  it("NOT_AN_INVOICE : un avoir 381 ou 503 n'est jamais dû", () => {
    expect(notDue(makeDto({ docType: "CREDIT_NOTE" }))).toEqual({ due: false, reason: "NOT_AN_INVOICE" });
    expect(notDue(makeDto({ docType: "CREDIT_NOTE", depositPaymentId: "pay_1" }))).toEqual({
      due: false,
      reason: "NOT_AN_INVOICE",
    });
  });

  it("NOT_PAID : paidAt nul ou illisible", () => {
    expect(notDue(makeDto({ paidAt: null }))).toEqual({ due: false, reason: "NOT_PAID" });
    expect(notDue(makeDto({ paidAt: "pas une date" }))).toEqual({ due: false, reason: "NOT_PAID" });
  });

  it.each(["0", "0.00"])("ZERO_AMOUNT : ttcTotal %j", (ttcTotal) => {
    expect(notDue(makeDto({ ttcTotal }))).toEqual({ due: false, reason: "ZERO_AMOUNT" });
  });

  it.each([null, "abc"])("INVALID_TOTAL (anomalie de données, WR-02) : ttcTotal %j", (ttcTotal) => {
    expect(notDue(makeDto({ ttcTotal }))).toEqual({ due: false, reason: "INVALID_TOTAL" });
  });

  it("INVALID_TOTAL : une exclusion légale passe avant (facture de biens au total illisible)", () => {
    expect(notDue(makeDto({ ttcTotal: "abc", operationCategory: "GOODS" }))).toEqual({ due: false, reason: "GOODS" });
  });

  it("GOODS : une facture de biens n'est pas due", () => {
    expect(notDue(makeDto({ operationCategory: "GOODS" }))).toEqual({ due: false, reason: "GOODS" });
  });

  it("VAT_ON_DEBITS : services avec option TVA sur les débits", () => {
    const dto = makeDto({ sellerSnapshot: { vatRegime: "NORMAL", vatOnDebits: true } });
    expect(notDue(dto)).toEqual({ due: false, reason: "VAT_ON_DEBITS" });
  });

  it("VAT_ON_DEBITS : l'option sur du mixte est aussi exclue", () => {
    const dto = makeDto({ operationCategory: "MIXED", sellerSnapshot: { vatRegime: "NORMAL", vatOnDebits: true } });
    expect(notDue(dto)).toEqual({ due: false, reason: "VAT_ON_DEBITS" });
  });

  it("REVERSE_CHARGE : régime INTRACOM", () => {
    const dto = makeDto({
      vatSnapshot: { ht: "100.00", ttc: "100.00", regime: "INTRACOM", legalMention: null, tva: [] },
      ttcTotal: "100.00",
    });
    expect(notDue(dto)).toEqual({ due: false, reason: "REVERSE_CHARGE" });
  });

  it("acompte 386 payé : dû même avec l'option TVA sur les débits (TVA exigible à l'encaissement)", () => {
    const dto = makeDto({
      depositPaymentId: "pay_1",
      sellerSnapshot: { vatRegime: "NORMAL", vatOnDebits: true },
    });
    expect(notDue(dto)).toMatchObject({ due: true });
  });

  it("MIXED : dû (hypothèse A2)", () => {
    expect(notDue(makeDto({ operationCategory: "MIXED" }))).toMatchObject({ due: true });
  });

  it("catégorie d'opération nulle (facture d'avant la v1.3) : dû (hypothèse A2)", () => {
    expect(notDue(makeDto({ operationCategory: null }))).toMatchObject({ due: true });
  });

  it("FRANCHISE : une seule entrée au taux 0 égale à ttcTotal (hypothèse A2)", () => {
    const dto = makeDto({
      ttcTotal: "150.00",
      sellerSnapshot: { vatRegime: "FRANCHISE", vatOnDebits: false },
      vatSnapshot: { ht: "150.00", ttc: "150.00", regime: "FRANCHISE", legalMention: "TVA non applicable", tva: [] },
    });
    expect(notDue(dto)).toEqual({
      due: true,
      paidOn: "2026-11-26",
      amounts: [{ vatRatePercent: "0", amount: "150.00" }],
    });
  });

  it("NEGATIVE_RATE_SPLIT : un groupe de taux négatif", () => {
    const dto = makeDto({
      ttcTotal: "685.20",
      vatSnapshot: {
        ht: "500.00",
        ttc: "685.20",
        regime: "NORMAL",
        legalMention: null,
        tva: [
          { rate: 20, base: "-100.00", amount: "-20.00" },
          { rate: 5.5, base: "700.00", amount: "38.50" },
        ],
      },
    });
    expect(notDue(dto)).toEqual({ due: false, reason: "NEGATIVE_RATE_SPLIT" });
  });

  it("SPLIT_MISMATCH : la somme des taux diffère de ttcTotal", () => {
    expect(notDue(makeDto({ ttcTotal: "685.21" }))).toEqual({ due: false, reason: "SPLIT_MISMATCH" });
  });

  it("instantané TVA absent sur une facture NORMAL : non dû, sans exception", () => {
    expect(notDue(makeDto({ vatSnapshot: null }))).toEqual({ due: false, reason: "SPLIT_MISMATCH" });
  });

  it("instantané TVA malformé : non dû, sans exception", () => {
    const bad = { regime: "NORMAL", tva: [{ rate: "vingt", base: 5, amount: null }] };
    expect(() => notDue(makeDto({ vatSnapshot: bad as never }))).not.toThrow();
    expect(notDue(makeDto({ vatSnapshot: bad as never }))).toEqual({ due: false, reason: "SPLIT_MISMATCH" });
    expect(notDue(makeDto({ vatSnapshot: { regime: "NORMAL", tva: "x" } as never }))).toEqual({
      due: false,
      reason: "SPLIT_MISMATCH",
    });
  });

  it("sellerSnapshot absent ou non objet : l'option sur les débits est ignorée, sans exception", () => {
    expect(notDue(makeDto({ sellerSnapshot: null }))).toMatchObject({ due: true });
    expect(notDue(makeDto({ sellerSnapshot: "x" }))).toMatchObject({ due: true });
  });
});
