import { describe, expect, it } from "vitest";
import { fingerprintCredits, isUsableBankRef } from "./fingerprint";
import type { ParsedCredit } from "./types";

// Empreintes de dédoublonnage (BANK-02) : stables à la réimportation, distinctes pour deux crédits identiques d'un
// même fichier, scopées par compte, référence inutilisable = repli sur le contenu.

function credit(overrides: Partial<ParsedCredit> = {}): ParsedCredit {
  return {
    accountId: "FR7600000000000000000000000",
    valueDay: "2026-12-05",
    amountCents: 12_000,
    currency: "EUR",
    label: "VIR SARL EXEMPLE FA-2026-0001",
    payerName: null,
    bankRef: null,
    ...overrides,
  };
}

const HEX_FINGERPRINT = /^[0-9a-f]{64}(#\d+)?$/;

describe("isUsableBankRef", () => {
  it.each([["REF0001"], ["TX-2026-77"], ["123456"]])("%j est utilisable", (ref) => {
    expect(isUsableBankRef(ref)).toBe(true);
  });

  it.each([["NOTPROVIDED"], ["NONREF"], ["NOREF"], ["NON-REF"], ["not provided"], [""], ["   "], ["12345"], ["7"]])(
    "%j n'est pas utilisable",
    (ref) => {
      expect(isUsableBankRef(ref)).toBe(false);
    },
  );

  it("refuse null et undefined", () => {
    expect(isUsableBankRef(null)).toBe(false);
    expect(isUsableBankRef(undefined)).toBe(false);
  });
});

describe("fingerprintCredits", () => {
  it("redonne les mêmes empreintes pour les mêmes crédits (réimport du même fichier)", () => {
    const credits = [credit(), credit({ amountCents: 500, label: "AUTRE" })];
    const first = fingerprintCredits(credits).map((c) => c.fingerprint);
    const second = fingerprintCredits(credits).map((c) => c.fingerprint);
    expect(second).toEqual(first);
  });

  it("garde deux empreintes différentes (#0 et #1) pour deux crédits identiques sans référence", () => {
    const [a, b] = fingerprintCredits([credit(), credit()]);
    expect(a?.fingerprint).toMatch(/#0$/);
    expect(b?.fingerprint).toMatch(/#1$/);
    expect(a?.fingerprint).not.toBe(b?.fingerprint);
    expect(a?.fingerprint.split("#")[0]).toBe(b?.fingerprint.split("#")[0]);
  });

  it("donne une empreinte indépendante du libellé quand la référence est utilisable", () => {
    const [a, b] = fingerprintCredits([
      credit({ bankRef: "REF0001" }),
      credit({ bankRef: "REF0001", label: "AUTRE LIBELLE" }),
    ]);
    expect(a?.fingerprint.split("#")[0]).toBe(b?.fingerprint.split("#")[0]);
  });

  it("garde deux crédits de même référence mais de montants différents dans un même fichier (WR-01)", () => {
    const [a, b] = fingerprintCredits([
      credit({ bankRef: "FITID-2026", amountCents: 12_000 }),
      credit({ bankRef: "FITID-2026", amountCents: 50_000 }),
    ]);
    expect(a?.fingerprint).not.toBe(b?.fingerprint);
  });

  it("garde deux crédits de même référence mais de jours différents (WR-01)", () => {
    const [a, b] = fingerprintCredits([
      credit({ bankRef: "FITID-2026" }),
      credit({ bankRef: "FITID-2026", valueDay: "2026-12-06" }),
    ]);
    expect(a?.fingerprint).not.toBe(b?.fingerprint);
  });

  it("garde deux crédits strictement identiques de même référence grâce à l'indice d'occurrence (WR-01)", () => {
    const [a, b] = fingerprintCredits([credit({ bankRef: "FITID-2026" }), credit({ bankRef: "FITID-2026" })]);
    expect(a?.fingerprint).toMatch(/#0$/);
    expect(b?.fingerprint).toMatch(/#1$/);
  });

  it("redonne les mêmes empreintes au réimport d'un fichier à référence réutilisée (WR-01)", () => {
    const file = [
      credit({ bankRef: "FITID-2026", amountCents: 12_000 }),
      credit({ bankRef: "FITID-2026", amountCents: 50_000 }),
    ];
    expect(fingerprintCredits(file).map((c) => c.fingerprint)).toEqual(
      fingerprintCredits(file).map((c) => c.fingerprint),
    );
  });

  it.each([["NOTPROVIDED"], ["NONREF"], ["NOREF"], [""], ["12345"]])(
    "retombe sur le hachage de contenu pour la référence %j",
    (ref) => {
      const withRef = fingerprintCredits([credit({ bankRef: ref })])[0];
      const withoutRef = fingerprintCredits([credit({ bankRef: null })])[0];
      expect(withRef?.fingerprint).toBe(withoutRef?.fingerprint);
      expect(withRef?.fingerprint).toMatch(/#0$/);
    },
  );

  it("sépare la même référence sur deux comptes", () => {
    const [a, b] = fingerprintCredits([
      credit({ bankRef: "REF0001", accountId: "FR7600000000000000000000001" }),
      credit({ bankRef: "REF0001", accountId: "FR7600000000000000000000002" }),
    ]);
    expect(a?.fingerprint).not.toBe(b?.fingerprint);
  });

  it("ne contient ni le compte brut ni le libellé : hachage sha256 hexadécimal de 64 caractères", () => {
    const results = fingerprintCredits([credit(), credit({ bankRef: "REF0001" })]);
    for (const result of results) {
      expect(result.fingerprint).toMatch(HEX_FINGERPRINT);
      expect(result.fingerprint).not.toContain("FR76");
      expect(result.fingerprint).not.toContain("SARL");
    }
  });

  it("distingue deux crédits qui ne diffèrent que par le jour de valeur", () => {
    const [a, b] = fingerprintCredits([credit(), credit({ valueDay: "2026-12-06" })]);
    expect(a?.fingerprint).not.toBe(b?.fingerprint);
  });
});
