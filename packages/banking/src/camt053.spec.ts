import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCamt053 } from "./camt053";
import { BankParseError, type BankParseErrorCode } from "./errors";

// Lecteur CAMT.053 (BANK-01). Les fixtures imitent des exports SUPPOSÉS (RESEARCH, confiance moyenne), anonymisés :
// le propriétaire vérifie un vrai export à la recette.

function fixture(name: string): string {
  return readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");
}

function failureOf(text: string): BankParseError {
  try {
    parseCamt053(text);
  } catch (error) {
    if (error instanceof BankParseError) return error;
    throw error;
  }
  throw new Error("parseCamt053 aurait dû refuser ce fichier");
}

function expectFailure(text: string, code: BankParseErrorCode): BankParseError {
  const error = failureOf(text);
  expect(error.code).toBe(code);
  return error;
}

/** Document minimal : un relevé, des entrées libres. */
function statement(entries: string, extras = "<FrToDt><FrDtTm>2026-12-01T00:00:00</FrDtTm><ToDtTm>2026-12-08T00:00:00</ToDtTm></FrToDt>"): string {
  return `<Document><BkToCstmrStmt><Stmt>${extras}<Acct><Id><IBAN>FR7612345678901234567890123</IBAN></Id></Acct>${entries}</Stmt></BkToCstmrStmt></Document>`;
}

function creditEntry(amount: string, extra = ""): string {
  return `<Ntry><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>BOOK</Sts><ValDt><Dt>2026-12-05</Dt></ValDt>${extra}</Ntry>`;
}

describe("parseCamt053 : version .001.02", () => {
  const result = parseCamt053(fixture("camt053-v02.xml"));

  it("ne garde que les crédits comptabilisés et non annulés", () => {
    expect(result.format).toBe("CAMT053");
    expect(result.credits.map((credit) => credit.bankRef)).toEqual(["REF0001", null, "REF0004"]);
    expect(result.skippedNonCredit).toBe(3);
  });

  it("lit jour de valeur, montant, devise, payeur, référence et libellé du crédit FA-2026-0001", () => {
    const credit = result.credits[0];
    expect(credit).toMatchObject({
      valueDay: "2026-12-05",
      amountCents: 120000,
      currency: "EUR",
      payerName: "SARL EXEMPLE & FILS",
      bankRef: "REF0001",
      accountId: "FR7612345678901234567890123",
    });
    expect(credit?.label).toContain("PAIEMENT FACTURE FA-2026-0001");
  });

  it("traite NOTPROVIDED comme une référence absente et lit AddtlNtryInf", () => {
    const credit = result.credits[1];
    expect(credit?.bankRef).toBeNull();
    expect(credit?.amountCents).toBe(7550);
    expect(credit?.label).toBe("VIR RECU CLIENT DUPONT");
    expect(credit?.payerName).toBeNull();
  });

  it("lit un lot (plusieurs TxDtls) comme un seul crédit : montant de l'entrée, libellés joints", () => {
    const credit = result.credits[2];
    expect(credit?.amountCents).toBe(50000);
    expect(credit?.label).toBe("FA-2026-0002 FA-2026-0003");
    expect(credit?.payerName).toBe("CLIENT A");
  });

  it("masque l'IBAN du libellé de compte et lit la période de FrToDt", () => {
    expect(result.accountLabel).toMatch(/^FR76/);
    expect(result.accountLabel).toContain("*");
    expect(result.accountLabel).not.toContain("1234567890123");
    expect(result.periodFrom).toBe("2026-12-01");
    expect(result.periodTo).toBe("2026-12-08");
  });
});

describe("parseCamt053 : version .001.08, espace de noms préfixé", () => {
  const result = parseCamt053(fixture("camt053-v08-prefixed.xml"));

  it("donne la même extraction : Sts/Cd, Dbtr/Pty/Nm, CDATA, référence numérique, ValDt/DtTm", () => {
    expect(result.credits).toHaveLength(1);
    expect(result.credits[0]).toMatchObject({
      valueDay: "2026-12-05",
      amountCents: 120000,
      currency: "EUR",
      payerName: "Société Exemple & Fils",
      bankRef: "REF0001",
      accountId: "00012345678",
    });
    expect(result.credits[0]?.label).toBe("PAIEMENT FACTURE FA-2026-0001 & co");
    expect(result.skippedNonCredit).toBe(1);
  });

  it("sans FrToDt, la période suit les dates des entrées, débits compris", () => {
    expect(result.periodFrom).toBe("2026-12-05");
    expect(result.periodTo).toBe("2026-12-09");
    expect(result.accountLabel).toBe("0001***5678");
  });
});

describe("parseCamt053 : cas limites", () => {
  it("lit les crédits de deux relevés, chacun avec son compte", () => {
    const second = `<Stmt><FrToDt><FrDtTm>2026-12-02T00:00:00</FrDtTm><ToDtTm>2026-12-10T00:00:00</ToDtTm></FrToDt><Acct><Id><IBAN>FR7699999999999999999999999</IBAN></Id></Acct>${creditEntry("10.00")}</Stmt>`;
    const text = statement(creditEntry("20.00")).replace("</BkToCstmrStmt>", `${second}</BkToCstmrStmt>`);
    const result = parseCamt053(text);
    expect(result.credits.map((credit) => credit.accountId)).toEqual([
      "FR7612345678901234567890123",
      "FR7699999999999999999999999",
    ]);
    expect(result.periodFrom).toBe("2026-12-01");
    expect(result.periodTo).toBe("2026-12-10");
    expect(result.accountLabel).toMatch(/^FR76/);
  });

  it("utilise CreDtTm comme dernier recours pour la période", () => {
    const text = statement(creditEntry("5.00").replace("<ValDt><Dt>2026-12-05</Dt></ValDt>", ""), "<CreDtTm>2026-12-09T06:00:00</CreDtTm>");
    expect(failureOf(text).code).toBe("camt_invalid_value");
    const noEntries = statement("", "<CreDtTm>2026-12-09T06:00:00</CreDtTm>");
    expect(parseCamt053(noEntries)).toMatchObject({ periodFrom: null, periodTo: "2026-12-09", credits: [] });
  });

  it("refuse un relevé sans aucune date de période", () => {
    expectFailure(statement("", ""), "no_statement_date");
  });

  it("refuse un document sans relevé", () => {
    expectFailure(`<Document><BkToCstmrStmt><GrpHdr/></BkToCstmrStmt></Document>`, "camt_no_statement");
  });

  it("refuse un montant à plus de deux décimales, avec la ligne et l'élément", () => {
    const error = expectFailure(`<Document>\n<BkToCstmrStmt>\n<Stmt>\n<FrToDt><ToDtTm>2026-12-08T00:00:00</ToDtTm></FrToDt>\n${creditEntry("12.345")}</Stmt></BkToCstmrStmt></Document>`, "amount_too_precise");
    expect(error.element).toBe("Amt");
    expect(error.line).toBe(5);
  });

  it("refuse un montant illisible ou négatif avec la ligne et l'élément", () => {
    const abc = expectFailure(statement(creditEntry("abc")), "camt_invalid_value");
    expect(abc.element).toBe("Amt");
    expect(abc.line).toBe(1);
    expectFailure(statement(creditEntry("-5.00")), "camt_invalid_value");
  });

  it("refuse une date de valeur illisible en nommant l'élément", () => {
    const text = statement(creditEntry("5.00").replace("2026-12-05", "05 décembre"));
    const error = expectFailure(text, "camt_invalid_value");
    expect(error.element).toBe("Dt");
  });

  it("compte un montant nul parmi les lignes qui ne sont pas des crédits", () => {
    const result = parseCamt053(statement(creditEntry("0.00")));
    expect(result.credits).toHaveLength(0);
    expect(result.skippedNonCredit).toBe(1);
  });

  it("refuse une charge hostile : le lecteur XML a le dernier mot", () => {
    expectFailure(`<!DOCTYPE a [<!ENTITY x "y">]>${statement(creditEntry("1.00"))}`, "xml_forbidden_declaration");
  });
});
