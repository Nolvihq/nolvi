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
  ])("libellé %s (%s) -> UNMATCHED", (label) => {
    expect(resultFor(credit(label))).toEqual({ kind: "UNMATCHED" });
  });

  it("un écart de 16 centimes n'est pas SAFE", () => {
    expect(resultFor(credit("VIR FA-2026-0001", { amountCents: 11_984 }))).toEqual({ kind: "UNMATCHED" });
  });

  it("un jour de valeur avant le jour d'émission n'est pas SAFE", () => {
    expect(resultFor(credit("VIR FA-2026-0001", { valueDay: "2026-03-09" }))).toEqual({ kind: "UNMATCHED" });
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
    expect(resultFor(credit("VIR FA-2026-1000"), [long])).toEqual({ kind: "UNMATCHED" });
  });

  it("classe chaque crédit d'une liste séparément", () => {
    const results = matchCredits(
      [credit("VIR FA-2026-0001", { id: "a" }), credit("VIR INCONNU", { id: "b" })],
      [INVOICE],
    );
    expect(results.get("a")).toEqual({ kind: "SAFE", invoiceId: "inv-1" });
    expect(results.get("b")).toEqual({ kind: "UNMATCHED" });
  });
});
