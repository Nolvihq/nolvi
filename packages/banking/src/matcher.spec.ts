import { describe, expect, it } from "vitest";
import { invoiceNumberPattern, matchCredits, type MatchInput, type OpenInvoice } from "./matcher";

// Règle SAFE du rapprocheur (BANK-03) : une facture ouverte dont le numéro figure dans le libellé, montant au centime,
// même devise, jour de valeur au plus tôt le jour d'émission. Fonction pure, aucun accès base.

const INVOICE: OpenInvoice = {
  id: "inv-1",
  invoiceNumber: "FA-2026-0001",
  ttcCents: 12_000,
  currency: "EUR",
  issuedDay: "2026-03-10",
};

function credit(label: string, overrides: Partial<MatchInput> = {}): MatchInput {
  return { id: "tx-1", amountCents: 12_000, currency: "EUR", valueDay: "2026-03-12", label, ...overrides };
}

function resultFor(input: MatchInput, invoices: readonly OpenInvoice[] = [INVOICE]) {
  return matchCredits([input], invoices).get(input.id);
}

describe("invoiceNumberPattern", () => {
  it("retourne null pour un numéro qui n'a pas la forme SERIE-ANNEE-SEQUENCE", () => {
    expect(invoiceNumberPattern("FACTURE 12")).toBeNull();
    expect(invoiceNumberPattern("")).toBeNull();
  });

  it("n'interprète jamais le numéro brut comme une expression régulière", () => {
    expect(invoiceNumberPattern("FA-2026-0001.*")).toBeNull();
  });
});

describe("matchCredits : règle SAFE", () => {
  it.each([
    ["VIR FA-2026-0001 SARL", "forme canonique"],
    ["VIR fa 2026 0001 SARL", "espaces et minuscules"],
    ["VIR FA20260001", "sans séparateur"],
    ["REGLEMENT 2026-0001", "sans préfixe de série"],
    ["VIR FA_2026.0001 SARL", "séparateurs underscore et point"],
  ])("libellé %s (%s) -> SAFE", (label) => {
    expect(resultFor(credit(label))).toEqual({ kind: "SAFE", invoiceId: "inv-1" });
  });

  it("un libellé accentué en minuscules est normalisé avant la recherche", () => {
    expect(resultFor(credit("Règlement facture fa-2026-0001 société"))).toEqual({ kind: "SAFE", invoiceId: "inv-1" });
  });

  it.each([
    ["VIR FA-2026-00012", "numéro plus long collé à la fin"],
    ["REF 202600012345", "numéro noyé dans une suite de chiffres"],
    ["FA2026000112", "séparateurs retirés qui feraient croire à la facture 1"],
    ["VIR 12026-0001", "chiffre collé avant l'année sans préfixe"],
    ["VIR SANS NUMERO", "aucun numéro"],
  ])("libellé %s (%s) : aucun numéro reconnu, montant différent -> UNMATCHED", (label) => {
    expect(resultFor(credit(label, { amountCents: 99_900 }))).toEqual({ kind: "UNMATCHED" });
  });

  it("un écart de 16 centimes n'est pas SAFE", () => {
    expect(resultFor(credit("VIR FA-2026-0001", { amountCents: 11_984 }))?.kind).not.toBe("SAFE");
  });

  it("un jour de valeur avant le jour d'émission n'est pas SAFE", () => {
    expect(resultFor(credit("VIR FA-2026-0001", { valueDay: "2026-03-09" }))?.kind).not.toBe("SAFE");
  });

  it("le jour d'émission lui-même est accepté", () => {
    expect(resultFor(credit("VIR FA-2026-0001", { valueDay: "2026-03-10" }))).toEqual({
      kind: "SAFE",
      invoiceId: "inv-1",
    });
  });

  it("une devise différente n'est pas SAFE", () => {
    expect(resultFor(credit("VIR FA-2026-0001", { currency: "USD" }))).toEqual({ kind: "UNMATCHED" });
  });

  it("deux factures ouvertes dont les numéros sont dans le libellé ne sont pas SAFE", () => {
    const second: OpenInvoice = { ...INVOICE, id: "inv-2", invoiceNumber: "FA-2026-0002" };
    expect(resultFor(credit("VIR FA-2026-0001 ET FA-2026-0002"), [INVOICE, second])).toEqual({ kind: "UNMATCHED" });
  });

  it("choisit la bonne facture parmi plusieurs ouvertes", () => {
    const second: OpenInvoice = { ...INVOICE, id: "inv-2", invoiceNumber: "FA-2026-0002" };
    expect(resultFor(credit("VIR FA-2026-0002"), [INVOICE, second])).toEqual({ kind: "SAFE", invoiceId: "inv-2" });
  });

  it("un numéro à cinq chiffres de séquence se reconnaît tel qu'écrit", () => {
    const long: OpenInvoice = { ...INVOICE, id: "inv-long", invoiceNumber: "FA-2026-10000" };
    expect(resultFor(credit("VIR FA-2026-10000"), [long])).toEqual({ kind: "SAFE", invoiceId: "inv-long" });
    expect(resultFor(credit("VIR FA-2026-1000", { amountCents: 99_900 }), [long])).toEqual({ kind: "UNMATCHED" });
  });

  it("classe chaque crédit d'une liste séparément", () => {
    const results = matchCredits(
      [credit("VIR FA-2026-0001", { id: "a" }), credit("VIR INCONNU", { id: "b", amountCents: 99_900 })],
      [INVOICE],
    );
    expect(results.get("a")).toEqual({ kind: "SAFE", invoiceId: "inv-1" });
    expect(results.get("b")).toEqual({ kind: "UNMATCHED" });
  });
});

function invoice(id: string, number: string, overrides: Partial<OpenInvoice> = {}): OpenInvoice {
  return { ...INVOICE, id, invoiceNumber: number, ...overrides };
}

const SECOND = invoice("inv-2", "FA-2026-0002", { ttcCents: 25_000 });
const SAME_AMOUNT = invoice("inv-3", "FA-2026-0003");

interface DecisionCase {
  name: string;
  credit: MatchInput;
  invoices: OpenInvoice[];
  expected: ReturnType<typeof resultFor>;
}

const DECISION_CASES: DecisionCase[] = [
  {
    name: "un numéro, montant égal, même jour -> SAFE",
    credit: credit("VIR FA-2026-0001"),
    invoices: [INVOICE],
    expected: { kind: "SAFE", invoiceId: "inv-1" },
  },
  {
    name: "un numéro, 119,84 pour 120,00 -> à vérifier, écart -16",
    credit: credit("VIR FA-2026-0001", { amountCents: 11_984 }),
    invoices: [INVOICE],
    expected: { kind: "REVIEW", invoiceId: "inv-1", gapCents: -16, reason: "amount_gap" },
  },
  {
    name: "un numéro, 130,00 pour 120,00 -> à vérifier, écart 1000",
    credit: credit("VIR FA-2026-0001", { amountCents: 13_000 }),
    invoices: [INVOICE],
    expected: { kind: "REVIEW", invoiceId: "inv-1", gapCents: 1000, reason: "amount_gap" },
  },
  {
    name: "un numéro, montant égal, veille de l'émission -> à vérifier, date_before_issue",
    credit: credit("VIR FA-2026-0001", { valueDay: "2026-03-09" }),
    invoices: [INVOICE],
    expected: { kind: "REVIEW", invoiceId: "inv-1", gapCents: 0, reason: "date_before_issue" },
  },
  {
    name: "sans numéro, montant égal, une seule facture de ce montant -> à vérifier, amount_only",
    credit: credit("VIR SARL DUPONT"),
    invoices: [INVOICE, SECOND],
    expected: { kind: "REVIEW", invoiceId: "inv-1", gapCents: 0, reason: "amount_only" },
  },
  {
    name: "sans numéro, deux factures du même montant -> non rapproché",
    credit: credit("VIR SARL DUPONT"),
    invoices: [INVOICE, SAME_AMOUNT],
    expected: { kind: "UNMATCHED" },
  },
  {
    name: "sans numéro, la seule facture du montant est émise après le jour de valeur -> non rapproché",
    credit: credit("VIR SARL DUPONT", { valueDay: "2026-03-09" }),
    invoices: [INVOICE],
    expected: { kind: "UNMATCHED" },
  },
  {
    name: "deux numéros, un seul au montant exact -> à vérifier sur celui-là, amount_only",
    credit: credit("VIR FA-2026-0001 ET FA-2026-0002", { amountCents: 25_000 }),
    invoices: [INVOICE, SECOND],
    expected: { kind: "REVIEW", invoiceId: "inv-2", gapCents: 0, reason: "amount_only" },
  },
  {
    name: "deux numéros, aucun montant exact -> non rapproché",
    credit: credit("VIR FA-2026-0001 ET FA-2026-0002", { amountCents: 99_900 }),
    invoices: [INVOICE, SECOND],
    expected: { kind: "UNMATCHED" },
  },
  {
    name: "deux numéros, deux montants exacts -> non rapproché",
    credit: credit("VIR FA-2026-0001 ET FA-2026-0003"),
    invoices: [INVOICE, SAME_AMOUNT],
    expected: { kind: "UNMATCHED" },
  },
  {
    name: "devise USD avec un numéro et le même nombre de centimes -> non rapproché",
    credit: credit("VIR FA-2026-0001", { currency: "USD" }),
    invoices: [INVOICE],
    expected: { kind: "UNMATCHED" },
  },
  {
    name: "devise USD sans numéro, montant égal -> non rapproché",
    credit: credit("VIR SARL DUPONT", { currency: "USD" }),
    invoices: [INVOICE],
    expected: { kind: "UNMATCHED" },
  },
];

describe("matchCredits : table de décision (BANK-03)", () => {
  it.each(DECISION_CASES)("$name", ({ credit: input, invoices, expected }) => {
    expect(resultFor(input, invoices)).toEqual(expected);
  });

  it.each(DECISION_CASES)("au plus une facture SAFE par crédit et une seule cible SAFE : $name", ({ credit: input, invoices }) => {
    const results = [...matchCredits([input], invoices).values()];
    const safeTargets = results.flatMap((result) => (result.kind === "SAFE" ? [result.invoiceId] : []));
    expect(new Set(safeTargets).size).toBe(safeTargets.length);
  });

  it.each([
    ["VIR FA-2026-00012"],
    ["FA2026000112"],
    ["REF 202600012345"],
    ["VIR AV-2026-0001"],
  ])("libellé %s ne désigne pas FA-2026-0001 (montant égal, un seul numéro candidat)", (label) => {
    const result = resultFor(credit(label, { amountCents: 99_900 }));
    expect(result).toEqual({ kind: "UNMATCHED" });
  });

  it.each([["fa 2026 0001"], ["Fa.2026.0001"], ["facture FA_2026_0001"], ["2026/0001"]])(
    "libellé %s désigne FA-2026-0001",
    (label) => {
      expect(resultFor(credit(label))).toEqual({ kind: "SAFE", invoiceId: "inv-1" });
    },
  );

  it("un numéro collé à une suite de chiffres n'est jamais SAFE, même au montant exact", () => {
    expect(resultFor(credit("VIR FA-2026-00012"))).toEqual({
      kind: "REVIEW",
      invoiceId: "inv-1",
      gapCents: 0,
      reason: "amount_only",
    });
  });

  it("le numéro d'un avoir d'une autre série (AV-2026-0001) n'est pas un numéro de la facture FA-2026-0001", () => {
    const pattern = invoiceNumberPattern("FA-2026-0001");
    expect(pattern?.test("VIR AV-2026-0001")).toBe(false);
    expect(pattern?.test("VIR AV2026-0001")).toBe(false);
  });
});

describe("matchCredits : double paiement d'une même facture", () => {
  it("deux crédits sûrs pour la même facture passent tous deux à vérifier (duplicate_claim)", () => {
    const results = matchCredits(
      [credit("VIR FA-2026-0001", { id: "a" }), credit("RELANCE FA-2026-0001", { id: "b" })],
      [INVOICE],
    );
    const expected = { kind: "REVIEW", invoiceId: "inv-1", gapCents: 0, reason: "duplicate_claim" };
    expect(results.get("a")).toEqual(expected);
    expect(results.get("b")).toEqual(expected);
  });

  it("un crédit sûr reste sûr quand l'autre crédit de la facture est à vérifier", () => {
    const results = matchCredits(
      [credit("VIR FA-2026-0001", { id: "a" }), credit("VIR FA-2026-0001", { id: "b", amountCents: 11_984 })],
      [INVOICE],
    );
    expect(results.get("a")).toEqual({ kind: "SAFE", invoiceId: "inv-1" });
    expect(results.get("b")).toMatchObject({ kind: "REVIEW", reason: "amount_gap" });
  });

  it("seule la paire de la facture réclamée deux fois est rétrogradée", () => {
    const results = matchCredits(
      [
        credit("VIR FA-2026-0001", { id: "a1" }),
        credit("VIR FA-2026-0001", { id: "a2" }),
        credit("VIR FA-2026-0002", { id: "b", amountCents: 25_000 }),
      ],
      [INVOICE, SECOND],
    );
    expect(results.get("a1")).toMatchObject({ kind: "REVIEW", reason: "duplicate_claim", invoiceId: "inv-1" });
    expect(results.get("a2")).toMatchObject({ kind: "REVIEW", reason: "duplicate_claim", invoiceId: "inv-1" });
    expect(results.get("b")).toEqual({ kind: "SAFE", invoiceId: "inv-2" });
  });

  it.each(DECISION_CASES)("aucune facture n'est la cible de plusieurs SAFE, deux fois le même crédit : $name", ({ credit: input, invoices }) => {
    const twin: MatchInput = { ...input, id: "tx-twin" };
    const results = [...matchCredits([input, twin], invoices).values()];
    const targets = results.flatMap((result) => (result.kind === "SAFE" ? [result.invoiceId] : []));
    expect(new Set(targets).size).toBe(targets.length);
  });

  it("2 000 crédits contre 2 000 factures ouvertes se rapprochent en moins d'une seconde", () => {
    const count = 2000;
    const invoices = Array.from({ length: count }, (_, index) =>
      invoice(`inv-${index}`, `FA-2026-${String(index + 1).padStart(4, "0")}`, { ttcCents: 10_000 + index }),
    );
    const credits = Array.from({ length: count }, (_, index) =>
      credit(`VIR FA-2026-${String(index + 1).padStart(4, "0")}`, { id: `tx-${index}`, amountCents: 10_000 + index }),
    );
    const start = performance.now();
    const results = matchCredits(credits, invoices);
    const elapsedMs = performance.now() - start;
    expect(results.size).toBe(count);
    expect(results.get("tx-1999")).toEqual({ kind: "SAFE", invoiceId: "inv-1999" });
    expect(elapsedMs).toBeLessThan(1000);
  });
});
