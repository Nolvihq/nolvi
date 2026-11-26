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
