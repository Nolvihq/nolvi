import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCsv } from "./csv";
import { BankParseError, type BankParseErrorCode } from "./errors";

// Lecteur CSV multi-banques (BANK-01) : séparateur et en-tête détectés par un dictionnaire d'alias, sans écran de
// correspondance de colonnes. Les fixtures imitent des profils SUPPOSÉS (RESEARCH A5), anonymisés, non vérifiés
// contre de vrais exports tant que le propriétaire n'a pas fait l'import de recette.

function fixture(name: string): string {
  return readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");
}

/** Lit un texte censé échouer et retourne l'erreur de lecture (échoue le test si rien n'est levé). */
function failureOf(text: string): BankParseError {
  try {
    parseCsv(text);
  } catch (error) {
    if (error instanceof BankParseError) return error;
    throw error;
  }
  throw new Error("parseCsv aurait dû refuser ce fichier");
}

function expectFailure(text: string, code: BankParseErrorCode, line?: number): void {
  const error = failureOf(text);
  expect(error.code).toBe(code);
  if (line !== undefined) expect(error.line).toBe(line);
}

describe("fixtures : un profil par fichier", () => {
  it("débit et crédit en colonnes séparées, préambule de compte, pied Solde", () => {
    const statement = parseCsv(fixture("csv-semicolon-debit-credit.csv"));
    expect(statement.format).toBe("CSV");
    expect(statement.credits).toHaveLength(2);
    expect(statement.credits[0]).toMatchObject({
      valueDay: "2026-12-05",
      amountCents: 120_000,
      currency: "EUR",
      label: "VIR SARL EXEMPLE FA-2026-0001",
      payerName: null,
      bankRef: null,
    });
    expect(statement.credits[1]).toMatchObject({ valueDay: "2026-12-15", amountCents: 35_050 });
    expect(statement.skippedNonCredit).toBe(3);
    expect(statement.periodFrom).toBe("2026-12-02");
    expect(statement.periodTo).toBe("2026-12-31");
  });

  it("montant signé, libellé et détail réunis (partie en double une seule fois), devise lue", () => {
    const statement = parseCsv(fixture("csv-semicolon-signed.csv"));
    expect(statement.credits.map((c) => c.label)).toEqual([
      "VIR SEPA RECU SARL EXEMPLE FA-2026-0003",
      "VIR SEPA RECU",
      "VIR INTERNATIONAL CLIENT DEMO INC FA-2026-0004",
    ]);
    expect(statement.credits.map((c) => c.amountCents)).toEqual([150_000, 4_200, 20_000]);
    expect(statement.credits.map((c) => c.currency)).toEqual(["EUR", "EUR", "USD"]);
    expect(statement.skippedNonCredit).toBe(2);
    expect(statement.periodTo).toBe("2026-12-11");
  });

  it("état de l'opération : date d'exécution, lignes en attente ou annulées ignorées, frais et solde jamais montants", () => {
    const statement = parseCsv(fixture("csv-comma-state.csv"));
    expect(statement.credits).toHaveLength(2);
    expect(statement.credits[0]).toMatchObject({
      valueDay: "2026-12-02",
      amountCents: 25_000,
      label: "Payment from SARL EXEMPLE FA-2026-0005",
    });
    expect(statement.credits[1]).toMatchObject({ valueDay: "2026-12-09", amountCents: 6_000 });
    expect(statement.skippedNonCredit).toBe(3);
    expect(statement.periodFrom).toBe("2026-12-02");
    expect(statement.periodTo).toBe("2026-12-09");
  });

  it("date de valeur prioritaire sur la date de comptabilisation, payeur et référence de paiement lus", () => {
    const statement = parseCsv(fixture("csv-comma-value-date.csv"));
    expect(statement.credits).toHaveLength(2);
    expect(statement.credits[0]).toMatchObject({
      valueDay: "2026-12-05",
      amountCents: 30_000,
      payerName: "SARL EXEMPLE",
      label: "Facture FA-2026-0008",
      currency: "EUR",
    });
    // La colonne en devise étrangère n'est jamais le montant.
    expect(statement.credits[1]).toMatchObject({ valueDay: "2026-12-08", amountCents: 10_000 });
    expect(statement.skippedNonCredit).toBe(1);
    expect(statement.periodFrom).toBe("2026-12-04");
    expect(statement.periodTo).toBe("2026-12-08");
  });

  it("date de règlement, contrepartie, référence, statut : un virement refusé est ignoré", () => {
    const statement = parseCsv(fixture("csv-settlement-counterparty.csv"));
    expect(statement.credits).toHaveLength(1);
    expect(statement.credits[0]).toMatchObject({
      valueDay: "2026-12-05",
      amountCents: 123_456,
      payerName: "SARL EXEMPLE",
      label: "Facture FA-2026-0010",
      bankRef: null,
    });
    expect(statement.skippedNonCredit).toBe(2);
    expect(statement.periodTo).toBe("2026-12-09");
  });
});

describe("disposition du plan 05-02 (régression)", () => {
  const TEXT = "Date;Libellé;Montant\n05/12/2026;VIR SARL EXEMPLE FA-2026-0001;120,00\n06/12/2026;PRLV;-10,00\n";

  it("lit Date;Libellé;Montant comme avant", () => {
    const statement = parseCsv(TEXT);
    expect(statement.credits).toEqual([
      {
        accountId: null,
        valueDay: "2026-12-05",
        amountCents: 12_000,
        currency: "EUR",
        label: "VIR SARL EXEMPLE FA-2026-0001",
        payerName: null,
        bankRef: null,
      },
    ]);
    expect(statement.skippedNonCredit).toBe(1);
    expect(statement.periodTo).toBe("2026-12-06");
  });

  it("ignore un BOM en tête de fichier", () => {
    expect(parseCsv(`${String.fromCharCode(0xfeff)}${TEXT}`).credits).toHaveLength(1);
  });
});

describe("séparateur détecté", () => {
  it.each([
    ["tabulation", "\t"],
    ["barre verticale", "|"],
  ])("une copie du fichier séparée par %s donne les mêmes crédits", (_name, delimiter) => {
    const original = fixture("csv-semicolon-debit-credit.csv");
    const copy = original.replaceAll(";", delimiter);
    expect(parseCsv(copy)).toEqual(parseCsv(original));
  });

  it("un libellé entre guillemets qui contient le séparateur reste un seul champ", () => {
    const statement = parseCsv('Date;Libellé;Montant\n05/12/2026;"VIR; SARL EXEMPLE FA-2026-0001";100,00\n');
    expect(statement.credits).toHaveLength(1);
    expect(statement.credits[0]?.label).toBe("VIR; SARL EXEMPLE FA-2026-0001");
  });

  it("la virgule décimale d'un fichier à point-virgule ne le fait pas lire comme un fichier à virgule", () => {
    const statement = parseCsv("Date;Libellé;Montant\n05/12/2026;A;1 234,56\n06/12/2026;B;7,5\n");
    expect(statement.credits.map((c) => c.amountCents)).toEqual([123_456, 750]);
  });
});

describe("colonne de sens (montant non signé)", () => {
  it.each([
    ["C et D", "C", "D"],
    ["CRÉDIT et DÉBIT", "CRÉDIT", "DÉBIT"],
    ["credit et debit", "credit", "debit"],
  ])("ne garde que les lignes de crédit (%s)", (_name, credit, debit) => {
    const text = [
      "Date;Libellé;Montant;Sens",
      `05/12/2026;ENTREE;100,00;${credit}`,
      `06/12/2026;SORTIE;40,00;${debit}`,
      `07/12/2026;ENTREE 2;12,50;${credit}`,
    ].join("\n");
    const statement = parseCsv(text);
    expect(statement.credits.map((c) => c.label)).toEqual(["ENTREE", "ENTREE 2"]);
    expect(statement.credits.map((c) => c.amountCents)).toEqual([10_000, 1_250]);
    expect(statement.skippedNonCredit).toBe(1);
    expect(statement.periodTo).toBe("2026-12-07");
  });
});

describe("colonnes crédit et débit : un nom de tiers n'est jamais la colonne des montants (WR-06)", () => {
  it.each([
    ["Creditor Name"],
    ["Creditor name"],
    ["Créditeur nom"],
    ["Créditeur"],
    ["Credit Card"],
    ["Credit Reference"],
    ["Carte de crédit"],
  ])("lit la vraie colonne Crédit malgré une colonne %j placée avant", (header) => {
    const text = [
      `Date;${header};Crédit;Débit`,
      "05/12/2026;ACME SARL;120,00;",
      "06/12/2026;FOURNISSEUR;;40,00",
    ].join("\n");
    const statement = parseCsv(text);
    expect(statement.credits.map((c) => c.amountCents)).toEqual([12_000]);
    expect(statement.skippedNonCredit).toBe(1);
  });

  it.each([["Crédit", "Débit"], ["Crédits", "Débits"], ["Crédit euros", "Débit euros"], ["Montant crédit", "Montant débit"]])(
    "lit les colonnes %j et %j",
    (credit, debit) => {
      const text = [`Date;${credit};${debit}`, "05/12/2026;120,00;", "06/12/2026;;40,00"].join("\n");
      const statement = parseCsv(text);
      expect(statement.credits.map((c) => c.amountCents)).toEqual([12_000]);
      expect(statement.skippedNonCredit).toBe(1);
    },
  );
});

describe("erreurs : aucune lecture partielle, la ligne fautive est nommée", () => {
  const HEADER = "Date;Libellé;Montant";

  it("aucun en-tête dans les 30 premières lignes : csv_header_not_found", () => {
    const filler = Array.from({ length: 35 }, (_, i) => `ligne;${i}`);
    expectFailure([...filler, HEADER, "05/12/2026;A;1,00"].join("\n"), "csv_header_not_found");
  });

  it("un texte sans colonne date ni montant : csv_header_not_found", () => {
    expectFailure("a;b;c\n1;2;3\n", "csv_header_not_found");
  });

  it("1.234 dans la colonne du montant : csv_ambiguous_amount avec la ligne", () => {
    expectFailure([HEADER, "05/12/2026;A;10,00", "06/12/2026;B;1.234"].join("\n"), "csv_ambiguous_amount", 3);
  });

  it("31/02/2026 : csv_invalid_date avec la ligne, lignes vides comprises dans le compte", () => {
    expectFailure([HEADER, "05/12/2026;A;10,00", "", "31/02/2026;B;5,00"].join("\n"), "csv_invalid_date", 4);
  });

  it("montant présent et date vide : csv_missing_value avec la ligne", () => {
    expectFailure([HEADER, ";A;10,00"].join("\n"), "csv_missing_value", 2);
  });

  it("date présente et montant vide : csv_missing_value avec la ligne", () => {
    expectFailure([HEADER, "05/12/2026;A;"].join("\n"), "csv_missing_value", 2);
  });

  it("trois décimales : amount_too_precise avec la ligne", () => {
    expectFailure([HEADER, "05/12/2026;A;12,345"].join("\n"), "amount_too_precise", 2);
  });

  it("montant illisible : csv_invalid_amount avec la ligne", () => {
    expectFailure([HEADER, "05/12/2026;A;abc"].join("\n"), "csv_invalid_amount", 2);
  });

  it("un débit illisible refuse aussi le fichier (rien n'est écarté en silence)", () => {
    expectFailure("Date;Libellé;Débit;Crédit\n05/12/2026;A;1.234;\n", "csv_ambiguous_amount", 2);
  });

  it("une mauvaise ligne après de bonnes lignes ne laisse aucun résultat partiel", () => {
    expect(() => parseCsv([HEADER, "05/12/2026;A;10,00", "06/12/2026;B;oups"].join("\n"))).toThrow(BankParseError);
  });

  it("en-tête seul, sans ligne de données : no_statement_date", () => {
    expectFailure(`${HEADER}\n`, "no_statement_date");
  });

  it("le message de l'erreur est le code, jamais du texte du fichier", () => {
    const error = failureOf([HEADER, "05/12/2026;SECRET CLIENT;abc"].join("\n"));
    expect(error.message).toBe("csv_invalid_amount");
  });

  it("guillemet ouvert jamais fermé : csv_unterminated_quote avec la ligne, jamais de crédits perdus (T-05-11)", () => {
    const text = [HEADER, '05/12/2026;"FA-2026-0001 oops;10,00', "06/12/2026;B;20,00", "07/12/2026;C;30,00"].join("\n");
    expectFailure(text, "csv_unterminated_quote", 2);
  });

  it("guillemet isolé au milieu d'un champ : lu littéralement, les trois lignes restent lues", () => {
    const text = [HEADER, '05/12/2026;VIR "ACME;10,00', "06/12/2026;B;20,00", "07/12/2026;C;30,00"].join("\n");
    expect(parseCsv(text).credits).toHaveLength(3);
  });
});
