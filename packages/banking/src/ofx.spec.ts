import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BankParseError, type BankParseErrorCode } from "./errors";
import { parseOfx } from "./ofx";
import { parseStatement } from "./statement";

// Lecteur OFX 1.x (SGML) et 2.x (XML) (BANK-01). Les fixtures imitent des exports SUPPOSÉS (RESEARCH, libofx),
// anonymisés : le propriétaire vérifie un vrai export à la recette.

function fixture(name: string): string {
  return readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");
}

function expectFailure(text: string, code: BankParseErrorCode): BankParseError {
  try {
    parseOfx(text);
  } catch (error) {
    if (!(error instanceof BankParseError)) throw error;
    expect(error.code).toBe(code);
    return error;
  }
  throw new Error("parseOfx aurait dû refuser ce fichier");
}

describe("parseOfx : OFX 1.x SGML", () => {
  const result = parseOfx(fixture("ofx1-sgml.ofx"));

  it("lit le crédit : jour, montant, devise, référence, payeur et libellé", () => {
    expect(result.format).toBe("OFX");
    expect(result.credits).toHaveLength(1);
    expect(result.credits[0]).toMatchObject({
      valueDay: "2026-12-05",
      amountCents: 120000,
      currency: "EUR",
      bankRef: "20261205001",
      payerName: "SARL EXEMPLE",
      accountId: "01234567890",
    });
    expect(result.credits[0]?.label).toContain("VIR FA 2026 0001");
  });

  it("compte le débit, lit la période et masque le compte", () => {
    expect(result.skippedNonCredit).toBe(1);
    expect(result.periodFrom).toBe("2026-12-01");
    expect(result.periodTo).toBe("2026-12-08");
    expect(result.accountLabel).toBe("0123***7890");
  });

  it("donne le même résultat que le fichier OFX 2.x équivalent", () => {
    expect(parseOfx(fixture("ofx2.ofx"))).toEqual(result);
  });
});

describe("parseOfx : variantes", () => {
  it("lit un UTF-8 à virgule décimale, TRNTYPE OTHER, sans DTEND", () => {
    const result = parseOfx(fixture("ofx1-utf8-comma.ofx"));
    expect(result.credits).toHaveLength(1);
    expect(result.credits[0]).toMatchObject({
      valueDay: "2026-12-05",
      amountCents: 120000,
      payerName: "Société Exemple",
      bankRef: "A100",
    });
    expect(result.credits[0]?.label).toBe("Société Exemple Règlement FA-2026-0001");
    expect(result.skippedNonCredit).toBe(1);
    expect(result.periodFrom).toBe("2026-12-01");
    expect(result.periodTo).toBe("2026-12-07");
  });

  it("décide du crédit par le signe du montant, jamais par TRNTYPE", () => {
    const text = fixture("ofx1-sgml.ofx").replace("<TRNTYPE>CREDIT", "<TRNTYPE>DEBIT");
    expect(parseOfx(text).credits).toHaveLength(1);
  });

  it("décode les entités et accepte les balises de feuille fermées", () => {
    const text = fixture("ofx1-sgml.ofx").replace("<NAME>SARL EXEMPLE<MEMO>", "<NAME>DUPONT &amp; FILS</NAME><MEMO>");
    expect(parseOfx(text).credits[0]?.payerName).toBe("DUPONT & FILS");
  });

  it("lit les crédits de deux relevés, chacun avec son compte", () => {
    const base = fixture("ofx1-sgml.ofx");
    const start = base.indexOf("<STMTRS>");
    const end = base.indexOf("</STMTRS>") + "</STMTRS>".length;
    const block = base.slice(start, end);
    const second = block.replace("01234567890", "99999999999").replace("20261205001", "20261205777");
    const result = parseOfx(base.replace(block, block + second));
    expect(result.credits.map((credit) => credit.accountId)).toEqual(["01234567890", "99999999999"]);
    expect(result.skippedNonCredit).toBe(2);
  });

  it("lit un fichier encodé en windows-1252 par parseStatement : le payeur garde son é", () => {
    const text = fixture("ofx1-sgml.ofx").replace("SARL EXEMPLE", "Société Exemple");
    const result = parseStatement(Buffer.from(text, "latin1"));
    expect(result.credits[0]?.payerName).toBe("Société Exemple");
  });
});

describe("parseOfx : refus", () => {
  it("refuse un relevé de carte bancaire, SGML ou XML", () => {
    expectFailure("<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CURDEF>EUR</CCSTMTRS></OFX>", "ofx_credit_card_unsupported");
    expectFailure(`<?xml version="1.0"?><?OFX OFXHEADER="200"?><OFX><CREDITCARDMSGSRSV1/></OFX>`, "ofx_credit_card_unsupported");
  });

  it("refuse un fichier sans relevé bancaire", () => {
    expectFailure("<OFX><SIGNONMSGSRSV1><SONRS><DTSERVER>20261209</SONRS></SIGNONMSGSRSV1></OFX>", "ofx_no_statement");
    expectFailure(`<?xml version="1.0"?><?OFX OFXHEADER="200"?><OFX/>`, "ofx_no_statement");
  });

  it("nomme la ligne et l'élément d'un montant illisible, en SGML comme en XML", () => {
    const sgml = expectFailure(fixture("ofx1-sgml.ofx").replace("1200.00", "abc"), "ofx_invalid_value");
    expect(sgml.element).toBe("TRNAMT");
    expect(sgml.line).toBe(17);
    const xml = expectFailure(fixture("ofx2.ofx").replace("1200.00", "abc"), "ofx_invalid_value");
    expect(xml.element).toBe("TRNAMT");
    expect(xml.line).toBe(17);
  });

  it("refuse un montant à plus de deux décimales", () => {
    expectFailure(fixture("ofx1-sgml.ofx").replace("1200.00", "12.345"), "amount_too_precise");
  });

  it("refuse une date de transaction illisible", () => {
    const error = expectFailure(fixture("ofx1-sgml.ofx").replace("<DTPOSTED>20261205", "<DTPOSTED>hier"), "ofx_invalid_value");
    expect(error.element).toBe("DTPOSTED");
  });

  it("refuse un relevé sans date de période ni transaction", () => {
    expectFailure("<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>EUR<BANKACCTFROM><ACCTID>12345678</BANKACCTFROM></STMTRS></OFX>", "no_statement_date");
  });

  it("lit 50 000 transactions SGML sans temps quadratique, même sans balise fermante", () => {
    const row = "<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261205<TRNAMT>1.00<FITID>F<NAME>CLIENT<MEMO>VIR\n";
    const text = `<OFX><STMTRS><CURDEF>EUR<BANKACCTFROM><ACCTID>12345678</BANKACCTFROM><BANKTRANLIST>${row.repeat(50_000)}</BANKTRANLIST></STMTRS></OFX>`;
    const start = performance.now();
    const result = parseOfx(text);
    const elapsed = performance.now() - start;
    expect(result.credits).toHaveLength(50_000);
    expect(elapsed).toBeLessThan(2000);
  });

  it("refuse une charge XML hostile dans un OFX 2.x", () => {
    const text = fixture("ofx2.ofx").replace("<OFX>", `<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><OFX>`);
    expectFailure(text, "xml_forbidden_declaration");
  });
});
