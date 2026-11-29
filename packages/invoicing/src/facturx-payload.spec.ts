import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { computeVatTotals, type InvoiceDto, type InvoiceLineDto } from "@kessel/shared";
import { allocateLineTotals, invoiceBillingRole, toFacturxPayload } from "./facturx-payload";

// Mapper pur InvoiceDto -> payload du service Factur-X (FX-02 / FX-03). Aucun I/O.
// Invariants : snapshots et totaux recopiés VERBATIM ; seul lineTotal est dérivé, et il doit
// satisfaire BR-CO-10 (somme des lignes == HT figé) avec le MÊME arrondi que computeVatTotals.

function dtoLine(position: number, quantity: string, unitPrice: string, vatRate: string): InvoiceLineDto {
  return {
    id: `l${position}`,
    sourceType: "FREE",
    timeEntryId: null,
    description: `Ligne ${position}`,
    quantity,
    unitPrice,
    vatRate,
    position,
  };
}

function issuedDto(
  lines: InvoiceLineDto[],
  regime: "NORMAL" | "FRANCHISE" | "INTRACOM" = "NORMAL",
  overrides: Partial<InvoiceDto> = {},
): InvoiceDto {
  const vat = computeVatTotals(
    lines.map((l) => ({ unitPrice: l.unitPrice, quantity: l.quantity, vatRate: Number(l.vatRate) })),
    regime,
  );
  const vatTotal = vat.tva.reduce((acc, t) => acc.plus(new Decimal(t.amount)), new Decimal(0)).toFixed(2);
  return {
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
    operationCategory: null,
    deliveryAddress: null,
    vatSnapshot: vat,
    sellerSnapshot: {
      name: "Kessel SAS",
      vatNumber: "FR12912345678",
      country: "FR",
      vatRegime: regime,
      siren: "912345678",
      legalStreet: "10 Rue de la Paix",
      legalPostalCode: "75002",
      legalCity: "Paris",
      legalCountry: "FR",
    },
    buyerSnapshot: {
      name: "Client SARL",
      siren: "852147963",
      country: "FR",
      street: "5 Avenue des Champs",
      postalCode: "69001",
      city: "Lyon",
    },
    htTotal: vat.ht,
    vatTotal,
    ttcTotal: vat.ttc,
    currency: "EUR",
    commitmentNumber: null,
    facturxStatus: null,
    facturxError: null,
    paidAt: null,
    lastReminderAt: null,
    reminderCount: 0,
    depositPaymentId: null,
    depositSnapshot: null,
    priorInvoiceRefs: [],
    depositEmailStatus: null,
    depositEmailAt: null,
    overdue: false,
    lines,
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-05T09:30:00.000Z",
    ...overrides,
  };
}

const sum = (values: string[]): string =>
  values.reduce((acc, v) => acc.plus(new Decimal(v)), new Decimal(0)).toFixed(2);

describe("allocateLineTotals (BR-CO-10 / BR-S-08)", () => {
  it("garde le produit exact quand les lignes sont déjà à 2 décimales", () => {
    expect(
      allocateLineTotals(
        [
          { quantity: "5", unitPrice: "19.99", vatRate: "0.2000" },
          { quantity: "2", unitPrice: "50", vatRate: "0.2000" },
        ],
        "NORMAL",
      ),
    ).toEqual(["99.95", "100.00"]);
  });

  it("somme == HT figé même quand l'arrondi ligne par ligne dériverait (3 x 0.335)", () => {
    // Chaque ligne exacte = 0.335 -> arrondie seule 0.34 (x3 = 1.02) ; l'HT figé = round(1.005) = 1.01.
    const lines = [0, 1, 2].map((i) => dtoLine(i, "1", "0.335", "0.2000"));
    const dto = issuedDto(lines);
    expect(dto.vatSnapshot?.ht).toBe("1.01");
    const totals = allocateLineTotals(lines, "NORMAL");
    expect(sum(totals)).toBe("1.01");
  });

  it("multi-taux : la somme de chaque taux tombe sur tva[].base", () => {
    const lines = [
      dtoLine(0, "1", "0.335", "0.2000"),
      dtoLine(1, "1", "0.335", "0.0550"),
      dtoLine(2, "1", "0.335", "0.2000"),
      dtoLine(3, "1", "0.335", "0.0550"),
    ];
    const dto = issuedDto(lines);
    const totals = allocateLineTotals(lines, "NORMAL");
    for (const group of dto.vatSnapshot!.tva) {
      const rows = lines
        .map((l, i) => ({ rate: Number(l.vatRate) * 100, total: totals[i] }))
        .filter((r) => Math.abs(r.rate - group.rate) < 1e-9)
        .map((r) => r.total);
      expect(sum(rows)).toBe(group.base);
    }
  });

  it("CR-01 : 0.25 x 33.33 à 20 % + 5,5 % -> [8.33, 8.33], somme == HT figé 16.66", () => {
    const lines = [dtoLine(0, "0.25", "33.33", "0.2000"), dtoLine(1, "0.25", "33.33", "0.0550")];
    const totals = allocateLineTotals(lines, "NORMAL");
    expect(totals).toEqual(["8.33", "8.33"]);
    expect(sum(totals)).toBe(issuedDto(lines).vatSnapshot!.ht);
  });

  it("avoir : montants négatifs conservés verbatim, somme == HT négatif", () => {
    const lines = [dtoLine(0, "-2", "50", "0.2000"), dtoLine(1, "1", "-19.99", "0.2000")];
    const totals = allocateLineTotals(lines, "NORMAL");
    expect(totals).toEqual(["-100.00", "-19.99"]);
    expect(sum(totals)).toBe(issuedDto(lines).vatSnapshot!.ht);
  });
});

describe("toFacturxPayload", () => {
  it("recopie snapshots et totaux verbatim (NORMAL mono-taux)", () => {
    const dto = issuedDto([dtoLine(0, "5", "19.99", "0.2000")]);
    const p = toFacturxPayload(dto);
    expect(p.vatSnapshot).toBe(dto.vatSnapshot);
    expect(p.vatSnapshot.tva).toEqual([{ rate: 20, amount: "19.99", base: "99.95" }]);
    expect([p.htTotal, p.vatTotal, p.ttcTotal]).toEqual(["99.95", "19.99", "119.94"]);
    expect(p.invoiceNumber).toBe("FA-2026-0001");
    expect(p.docType).toBe("INVOICE");
    expect(p.currency).toBe("EUR");
    expect(p.seller).toMatchObject({ name: "Kessel SAS", siren: "912345678", legalCountry: "FR" });
    expect(p.buyer).toMatchObject({ name: "Client SARL", country: "FR", city: "Lyon" });
  });

  it("totaux Prisma (Decimal.toString : \"100\", \"0\") remis à 2 décimales, sans recalcul", () => {
    const dto = issuedDto([dtoLine(0, "2", "50", "0.2000")], "FRANCHISE", {
      htTotal: "100",
      vatTotal: "0",
      ttcTotal: "100",
    });
    const p = toFacturxPayload(dto);
    expect([p.htTotal, p.vatTotal, p.ttcTotal]).toEqual(["100.00", "0.00", "100.00"]);
    expect(p.htTotal).toBe(p.vatSnapshot.ht);
  });

  it("convertit le taux stocké (fraction) en pourcentage sans dérive flottante", () => {
    const p = toFacturxPayload(
      issuedDto([dtoLine(0, "1", "100", "0.0700"), dtoLine(1, "1", "100", "0.0550")]),
    );
    expect(p.lines.map((l) => l.vatRate)).toEqual([7, 5.5]);
  });

  it("normalise quantité/prix en notation décimale simple", () => {
    const p = toFacturxPayload(issuedDto([dtoLine(0, "2.5000", "40.0000", "0.2000")]));
    expect(p.lines[0]).toMatchObject({ quantity: "2.5", unitPrice: "40", lineTotal: "100.00" });
  });

  it("trie les lignes par position", () => {
    const p = toFacturxPayload(
      issuedDto([dtoLine(2, "1", "30", "0.2000"), dtoLine(0, "1", "10", "0.2000"), dtoLine(1, "1", "20", "0.2000")]),
    );
    expect(p.lines.map((l) => l.lineTotal)).toEqual(["10.00", "20.00", "30.00"]);
  });

  it("dates : jour calendaire Europe/Paris, pas le jour UTC", () => {
    // 2026-07-05T22:30Z = 6 juillet 00:30 à Paris (UTC+2).
    const p = toFacturxPayload(
      issuedDto([dtoLine(0, "1", "10", "0.2000")], "NORMAL", {
        issuedAt: "2026-07-05T22:30:00.000Z",
        dueDate: null,
      }),
    );
    expect(p.issuedAt).toBe("2026-07-06");
    expect(p.dueDate).toBeNull();
  });

  it("FRANCHISE et INTRACOM : pas de groupe de TVA, mention légale conservée", () => {
    for (const regime of ["FRANCHISE", "INTRACOM"] as const) {
      const dto = issuedDto([dtoLine(0, "3", "33.33", "0.2000")], regime);
      const p = toFacturxPayload(dto);
      expect(p.vatSnapshot.tva).toEqual([]);
      expect(p.vatSnapshot.legalMention).toBeTruthy();
      expect(p.lines[0].lineTotal).toBe("99.99");
      expect(p.vatTotal).toBe("0.00");
    }
  });

  it("textes vides -> null et pays par défaut FR (snapshots anciens)", () => {
    const dto = issuedDto([dtoLine(0, "1", "10", "0.2000")], "NORMAL", {
      sellerSnapshot: {
        name: "Kessel SAS",
        vatNumber: "",
        country: "FR",
        vatRegime: "NORMAL",
        siren: "912345678",
        legalStreet: "  ",
      },
      buyerSnapshot: { name: "Client", siren: null },
    });
    const p = toFacturxPayload(dto);
    expect(p.seller.vatNumber).toBeNull();
    expect(p.seller.legalStreet).toBeNull();
    expect(p.seller.legalCountry).toBe("FR");
    expect(p.buyer).toMatchObject({ country: "FR", siren: null, street: null });
  });

  describe("langue du document (D-23)", () => {
    const sellerWith = (extra: Record<string, unknown>) => ({
      name: "Kessel SAS",
      country: "FR",
      vatRegime: "NORMAL",
      siren: "912345678",
      ...extra,
    });

    it("snapshot figé en anglais -> locale en, normalisée", () => {
      for (const value of ["en", "EN", "en-GB"]) {
        const dto = issuedDto([dtoLine(0, "1", "10", "0.2000")], "NORMAL", {
          sellerSnapshot: sellerWith({ locale: value }),
        });
        expect(toFacturxPayload(dto).locale).toBe("en");
      }
    });

    it("locale absente, inconnue ou non textuelle -> fr", () => {
      for (const extra of [{}, { locale: "de" }, { locale: null }, { locale: 3 }]) {
        const dto = issuedDto([dtoLine(0, "1", "10", "0.2000")], "NORMAL", { sellerSnapshot: sellerWith(extra) });
        expect(toFacturxPayload(dto).locale).toBe("fr");
      }
    });
  });

  describe("références Chorus Pro (D-15, hypothèse A3)", () => {
    const buyerWith = (extra: Record<string, unknown>) => ({
      name: "Mairie",
      siren: "852147963",
      isPublicEntity: true,
      country: "FR",
      ...extra,
    });

    it("code service figé -> buyerReference (BT-10), engagement -> orderReference (BT-13), espaces retirés", () => {
      const p = toFacturxPayload(
        issuedDto([dtoLine(0, "1", "10", "0.2000")], "NORMAL", {
          buyerSnapshot: buyerWith({ serviceCode: "  SERV-01 " }),
          commitmentNumber: " EJ-2026-0042 ",
        }),
      );
      expect(p.buyerReference).toBe("SERV-01");
      expect(p.orderReference).toBe("EJ-2026-0042");
    });

    it("absents, vides ou snapshot ancien sans serviceCode -> null", () => {
      const none = toFacturxPayload(issuedDto([dtoLine(0, "1", "10", "0.2000")]));
      expect(none.buyerReference).toBeNull();
      expect(none.orderReference).toBeNull();
      const blank = toFacturxPayload(
        issuedDto([dtoLine(0, "1", "10", "0.2000")], "NORMAL", {
          buyerSnapshot: buyerWith({ serviceCode: "   " }),
          commitmentNumber: "  ",
        }),
      );
      expect(blank.buyerReference).toBeNull();
      expect(blank.orderReference).toBeNull();
    });
  });

  it("CR-01 : acheteur non public -> buyerReference et orderReference restent null malgré des valeurs résiduelles", () => {
    const p = toFacturxPayload(
      issuedDto([dtoLine(0, "1", "10", "0.2000")], "NORMAL", {
        buyerSnapshot: { name: "Client SARL", siren: "852147963", isPublicEntity: false, country: "FR", serviceCode: "SERV-01" },
        commitmentNumber: "EJ-2026-0042",
      }),
    );
    expect(p.buyerReference).toBeNull();
    expect(p.orderReference).toBeNull();
  });

  it("buyer null conservé tel quel (Python le refusera en 422)", () => {
    const p = toFacturxPayload(issuedDto([dtoLine(0, "1", "10", "0.2000")], "NORMAL", { buyerSnapshot: null }));
    expect(p.buyer).toBeNull();
  });

  it("lève sur une facture non émise (snapshots/numéro absents)", () => {
    const draft = issuedDto([dtoLine(0, "1", "10", "0.2000")], "NORMAL", {
      status: "DRAFT",
      invoiceNumber: null,
      issuedAt: null,
      vatSnapshot: null,
      sellerSnapshot: null,
      htTotal: null,
      vatTotal: null,
      ttcTotal: null,
    });
    expect(() => toFacturxPayload(draft)).toThrow(/non émise/);
  });

  it("2 taux x 0.005 : HT = Σ bases (0.02), plus de BR-CO-10", () => {
    // Chaque base arrondit à 0.01 ; depuis D-GAP-01 l'HT figé = Σ bases = 0.02 (avant : round(0.01) = 0.01).
    const lines = [dtoLine(0, "1", "0.005", "0.2000"), dtoLine(1, "1", "0.005", "0.1000")];
    const p = toFacturxPayload(issuedDto(lines));
    expect(p.htTotal).toBe("0.02");
    expect(sum(p.lines.map((l) => l.lineTotal))).toBe("0.02");
  });

  it("CR-01 : 0.25 x 33.33 à 20 % + 5,5 % -> payload valide, HT 16.66 = Σ lineTotal", () => {
    // Arrange
    const lines = [dtoLine(0, "0.25", "33.33", "0.2000"), dtoLine(1, "0.25", "33.33", "0.0550")];
    // Act
    const p = toFacturxPayload(issuedDto(lines));
    // Assert
    expect([p.htTotal, p.vatTotal, p.ttcTotal]).toEqual(["16.66", "2.13", "18.79"]);
    expect(p.lines.map((l) => l.lineTotal)).toEqual(["8.33", "8.33"]);
    expect(sum(p.lines.map((l) => l.lineTotal))).toBe(p.htTotal);
    expect(p.vatSnapshot.tva.map((t) => t.base)).toEqual(["8.33", "8.33"]);
  });

  it("snapshot émis AVANT le correctif CR-01 (ht 16.67, bases 8.33 + 8.33) -> BR-CO-10 conservé (D-GAP-03)", () => {
    // Arrange : snapshot figé à l'ancienne règle, jamais recalculé.
    const lines = [dtoLine(0, "0.25", "33.33", "0.2000"), dtoLine(1, "0.25", "33.33", "0.0550")];
    const fixed = issuedDto(lines);
    const legacy = {
      ...fixed,
      vatSnapshot: { ...fixed.vatSnapshot!, ht: "16.67", ttc: "18.80" },
      htTotal: "16.67",
      ttcTotal: "18.80",
    };
    // Act / Assert
    expect(() => toFacturxPayload(legacy)).toThrow(/BR-CO-10/);
  });

  describe("identité de la réforme", () => {
    const lines = [dtoLine(0, "1", "100", "0.2000")];
    const newSeller = {
      name: "Kessel SAS",
      vatNumber: "FR12912345678",
      country: "FR",
      vatRegime: "NORMAL",
      siret: "91234567800019",
      vatOnDebits: true,
      routingAddress: null,
      legalStreet: "10 Rue de la Paix",
      legalPostalCode: "75002",
      legalCity: "Paris",
      legalCountry: "FR",
    };
    const delivery = { street: "3 rue du Dépôt", postalCode: "13001", city: "Marseille", country: "FR" };

    it("facture nouvelle : SIREN 9, SIRET, routage, catégorie et livraison recopiés", () => {
      const p = toFacturxPayload(
        issuedDto(lines, "NORMAL", {
          sellerSnapshot: newSeller,
          operationCategory: "SERVICES",
          deliveryAddress: delivery,
        }),
      );
      expect(p.seller).toMatchObject({ siren: "912345678", siret: "91234567800019", routingAddress: "912345678" });
      expect(p.seller).not.toHaveProperty("vatOnDebits");
      expect(p.buyer).toMatchObject({ siren: "852147963", siret: null, routingAddress: "852147963" });
      expect(p.operationCategory).toBe("SERVICES");
      expect(p.deliveryAddress).toEqual(delivery);
    });

    it("snapshot vendeur figé avec une surcharge de routage périmée : le payload porte le SIREN nu (02 WR-03)", () => {
      // Arrange
      const staleSeller = { ...newSeller, routingAddress: "999999999_OLD" };

      // Act
      const p = toFacturxPayload(issuedDto(lines, "NORMAL", { sellerSnapshot: staleSeller }));

      // Assert
      expect(p.seller.routingAddress).toBe("912345678");
    });

    it.each([
      ["SERVICES", true, "NORMAL", true],
      ["MIXED", true, "NORMAL", true],
      ["GOODS", true, "NORMAL", false],
      [null, true, "NORMAL", false],
      ["SERVICES", false, "NORMAL", false],
      ["SERVICES", true, "FRANCHISE", false],
    ] as const)("vatOnDebitsApplies : %s, option %s, %s -> %s", (category, option, regime, expected) => {
      const p = toFacturxPayload(
        issuedDto(lines, regime, {
          sellerSnapshot: { ...newSeller, vatOnDebits: option },
          operationCategory: category,
        }),
      );
      expect(p.vatOnDebitsApplies).toBe(expected);
    });

    it("snapshot v1.2 vendeur siren 14 chiffres : SIREN = 9 premiers (BT-30), SIRET conservé", () => {
      const p = toFacturxPayload(
        issuedDto(lines, "NORMAL", { sellerSnapshot: { ...newSeller, siret: undefined, siren: "91234567800019" } }),
      );
      expect(p.seller.siren).toBe("912345678");
      expect(p.seller.siret).toBe("91234567800019");
    });

    it("facture antérieure : catégorie null, pas de livraison, pas de débits", () => {
      const p = toFacturxPayload(issuedDto(lines));
      expect([p.operationCategory, p.deliveryAddress, p.vatOnDebitsApplies]).toEqual([null, null, false]);
    });
  });
});

describe("rôle de facturation et champs d'acompte (phase 3)", () => {
  const collectedAt = "2026-03-15T10:00:00.000Z";
  const reference = { number: "FA-2026-0001", issuedAt: "2026-03-15" };

  function sourced(position: number, sourceType: InvoiceLineDto["sourceType"], unitPrice: string): InvoiceLineDto {
    return { ...dtoLine(position, "1", unitPrice, "0.2000"), sourceType };
  }

  // Acompte de 100,00 TTC : 83,33 HT + 16,67 de TVA. `gapCents` = TTC de la facture - encaissé.
  function depositInvoice(
    overrides: Partial<InvoiceDto> = {},
    lines: InvoiceLineDto[] = [dtoLine(0, "1", "83.33", "0.2000")],
  ): InvoiceDto {
    return issuedDto(lines, "NORMAL", {
      operationCategory: "SERVICES",
      dueDate: null,
      depositPaymentId: "pay-1",
      depositSnapshot: { collectedAt, collectedCents: 10000, gapCents: 0 },
      ...overrides,
    });
  }

  function finalInvoice(
    overrides: Partial<InvoiceDto> = {},
    lines: InvoiceLineDto[] = [sourced(0, "BUDGET", "1000"), sourced(1, "DEPOSIT", "-83.33")],
  ): InvoiceDto {
    return issuedDto(lines, "NORMAL", {
      operationCategory: "SERVICES",
      priorInvoiceRefs: [reference],
      ...overrides,
    });
  }

  describe("invoiceBillingRole", () => {
    it("acompte émis : DEPOSIT_PAID", () => {
      expect(invoiceBillingRole(depositInvoice())).toBe("DEPOSIT_PAID");
    });

    it("facture avec une ligne DEPOSIT : FINAL_AFTER_DEPOSIT", () => {
      expect(invoiceBillingRole(finalInvoice())).toBe("FINAL_AFTER_DEPOSIT");
    });

    it("avoir de l'acompte (depositSnapshot non nul) : DEPOSIT_CREDIT_NOTE, avant la règle des lignes", () => {
      const creditNote = depositInvoice(
        { docType: "CREDIT_NOTE", series: "AV", depositPaymentId: null },
        [dtoLine(0, "-1", "83.33", "0.2000")],
      );
      expect(invoiceBillingRole(creditNote)).toBe("DEPOSIT_CREDIT_NOTE");
    });

    it("avoir de solde (ligne DEPOSIT, pas de depositSnapshot) : FINAL_AFTER_DEPOSIT", () => {
      const creditNote = finalInvoice({ docType: "CREDIT_NOTE", series: "AV" }, [
        sourced(0, "BUDGET", "-1000"),
        sourced(1, "DEPOSIT", "83.33"),
      ]);
      expect(invoiceBillingRole(creditNote)).toBe("FINAL_AFTER_DEPOSIT");
    });

    it("lignes BUDGET négatives sans ligne DEPOSIT : STANDARD (D-18)", () => {
      const legacy = issuedDto([sourced(0, "BUDGET", "1000"), sourced(1, "BUDGET", "-200")]);
      expect(invoiceBillingRole(legacy)).toBe("STANDARD");
    });

    it("facture ordinaire : STANDARD", () => {
      expect(invoiceBillingRole(issuedDto([dtoLine(0, "5", "19.99", "0.2000")]))).toBe("STANDARD");
    });
  });

  describe("toFacturxPayload", () => {
    it("acompte : paidAmount = TTC, reste à payer 0.00, échéance = date d'encaissement, faits d'encaissement", () => {
      const p = toFacturxPayload(depositInvoice());
      expect(p.billingRole).toBe("DEPOSIT_PAID");
      expect(p.ttcTotal).toBe("100.00");
      expect(p.paidAmount).toBe("100.00");
      expect(p.duePayableAmount).toBe("0.00");
      expect(p.dueDate).toBe("2026-03-15");
      expect(p.deposit).toEqual({ collectedAt: "2026-03-15", collectedAmount: "100.00", gapAmount: "0.00" });
      expect(p.priorInvoices).toEqual([]);
    });

    it("encaissement à 23 h 30 UTC un 31 décembre : date Paris du 1er janvier", () => {
      const p = toFacturxPayload(
        depositInvoice({ depositSnapshot: { collectedAt: "2026-12-31T23:30:00.000Z", collectedCents: 10000, gapCents: 0 } }),
      );
      expect(p.dueDate).toBe("2027-01-01");
      expect(p.deposit?.collectedAt).toBe("2027-01-01");
    });

    it("écart d'arrondi : gapAmount en valeur absolue, quel que soit le signe", () => {
      const over = toFacturxPayload(
        depositInvoice({ depositSnapshot: { collectedAt, collectedCents: 10000, gapCents: 1 } }, [
          dtoLine(0, "1", "83.34", "0.2000"),
        ]),
      );
      const under = toFacturxPayload(
        depositInvoice({ depositSnapshot: { collectedAt, collectedCents: 10000, gapCents: -2 } }, [
          dtoLine(0, "1", "83.32", "0.2000"),
        ]),
      );
      expect(over.deposit?.gapAmount).toBe("0.01");
      expect(under.deposit?.gapAmount).toBe("0.02");
    });

    it("encaissé converti en euros sans dérive flottante (centimes)", () => {
      const p = toFacturxPayload(
        depositInvoice({ depositSnapshot: { collectedAt, collectedCents: 10007, gapCents: 0 } }),
      );
      expect(p.deposit?.collectedAmount).toBe("100.07");
    });

    it("acompte sans depositSnapshot : lève plutôt que d'inventer une date d'encaissement", () => {
      expect(() => toFacturxPayload(depositInvoice({ depositSnapshot: null }))).toThrow(/encaissement/);
    });

    it("solde : FINAL_AFTER_DEPOSIT, références recopiées, ni paidAmount ni deposit ni duePayableAmount", () => {
      const refs = [reference, { number: "FA-2026-0002", issuedAt: "2026-04-02" }];
      const p = toFacturxPayload(finalInvoice({ priorInvoiceRefs: refs }));
      expect(p.billingRole).toBe("FINAL_AFTER_DEPOSIT");
      expect(p.priorInvoices).toEqual(refs);
      expect([p.paidAmount, p.duePayableAmount, p.deposit]).toEqual([null, null, null]);
      expect(p.dueDate).toBe("2026-08-04");
    });

    it("solde dont l'acompte est historique : aucune référence", () => {
      const p = toFacturxPayload(finalInvoice({ priorInvoiceRefs: [] }));
      expect(p.billingRole).toBe("FINAL_AFTER_DEPOSIT");
      expect(p.priorInvoices).toEqual([]);
    });

    it("la garde BR-CO-10 reste valable sur un solde à lignes négatives", () => {
      const fixed = finalInvoice();
      const stale = { ...fixed, vatSnapshot: { ...fixed.vatSnapshot!, ht: "916.68" }, htTotal: "916.68" };
      expect(() => toFacturxPayload(stale)).toThrow(/BR-CO-10/);
      expect(toFacturxPayload(fixed).lines.map((l) => l.lineTotal)).toEqual(["1000.00", "-83.33"]);
    });

    it("avoir de l'acompte : DEPOSIT_CREDIT_NOTE, facture d'origine en référence, sans paidAmount", () => {
      const p = toFacturxPayload(
        depositInvoice(
          {
            docType: "CREDIT_NOTE",
            series: "AV",
            invoiceNumber: "AV-2026-0001",
            depositPaymentId: null,
            priorInvoiceRefs: [reference],
          },
          [dtoLine(0, "-1", "83.33", "0.2000")],
        ),
      );
      expect(p.billingRole).toBe("DEPOSIT_CREDIT_NOTE");
      expect(p.priorInvoices).toEqual([reference]);
      expect([p.paidAmount, p.duePayableAmount, p.deposit]).toEqual([null, null, null]);
    });

    it("avoir de solde : FINAL_AFTER_DEPOSIT", () => {
      const p = toFacturxPayload(
        finalInvoice({ docType: "CREDIT_NOTE", series: "AV" }, [
          sourced(0, "BUDGET", "-1000"),
          sourced(1, "DEPOSIT", "83.33"),
        ]),
      );
      expect(p.billingRole).toBe("FINAL_AFTER_DEPOSIT");
    });

    it("facture antérieure à la phase, lignes BUDGET négatives : STANDARD, champs neutres (D-18)", () => {
      const p = toFacturxPayload(issuedDto([sourced(0, "BUDGET", "1000"), sourced(1, "BUDGET", "-200")]));
      expect(p.billingRole).toBe("STANDARD");
      expect(p.priorInvoices).toEqual([]);
      expect([p.paidAmount, p.duePayableAmount, p.deposit]).toEqual([null, null, null]);
    });
  });
});
