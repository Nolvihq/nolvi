import { describe, it, expect } from "vitest";
import { formatDecimalFr, neutralizeFormula, toExcelFrCsv } from "./csv";

const BOM_BYTES = [0xef, 0xbb, 0xbf];

function body(buffer: Buffer): string {
  return buffer.subarray(BOM_BYTES.length).toString("utf8");
}

describe("toExcelFrCsv", () => {
  it("commence par un BOM UTF-8, sépare par ';' et termine les lignes par CRLF", () => {
    const out = toExcelFrCsv(["A", "B"], [["x", "1,50"]]);
    expect([...out.subarray(0, 3)]).toEqual(BOM_BYTES);
    expect(body(out)).toBe("A;B\r\nx;1,50");
  });

  it("sépare plusieurs lignes par CRLF", () => {
    const out = toExcelFrCsv(["A"], [["1"], ["2"]]);
    expect(body(out)).toBe("A\r\n1\r\n2");
  });

  it("met entre guillemets les cellules contenant ';', '\"' ou un saut de ligne", () => {
    const out = toExcelFrCsv(["A"], [["a;b"], ['say "hi"'], ["l1\nl2"]]);
    expect(body(out)).toBe('A\r\n"a;b"\r\n"say ""hi"""\r\n"l1\nl2"');
  });

  it("sans ligne de données : en-tête seul, sans CRLF final", () => {
    expect(body(toExcelFrCsv(["A", "B"], []))).toBe("A;B");
  });

  it("conserve les accents en UTF-8", () => {
    expect(body(toExcelFrCsv(["Libellé"], [["Étude"]]))).toBe("Libellé\r\nÉtude");
  });

  it("laisse un montant d'avoir négatif numérique (escapeFormulae désactivé)", () => {
    const out = toExcelFrCsv(["Montant"], [[formatDecimalFr("-120.00")]]);
    expect(body(out)).toBe("Montant\r\n-120,00");
  });

  it("neutralise un texte commençant par '-' quand l'appelant le demande", () => {
    const out = toExcelFrCsv(["Client"], [[neutralizeFormula("-coupon")]]);
    expect(body(out)).toBe("Client\r\n'-coupon");
  });
});

describe("neutralizeFormula", () => {
  it("préfixe d'une apostrophe les déclencheurs de formule", () => {
    expect(neutralizeFormula('=HYPERLINK("x")')).toBe(`'=HYPERLINK("x")`);
    expect(neutralizeFormula("+1")).toBe("'+1");
    expect(neutralizeFormula("-1")).toBe("'-1");
    expect(neutralizeFormula("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(neutralizeFormula("\tcmd")).toBe("'\tcmd");
    expect(neutralizeFormula("\rcmd")).toBe("'\rcmd");
  });

  it("ne touche pas un texte normal", () => {
    expect(neutralizeFormula("Client normal")).toBe("Client normal");
    expect(neutralizeFormula("")).toBe("");
    expect(neutralizeFormula("a=b")).toBe("a=b");
  });
});

describe("formatDecimalFr", () => {
  it("remplace le point par une virgule sans séparateur de milliers", () => {
    expect(formatDecimalFr("-1234.50")).toBe("-1234,50");
    expect(formatDecimalFr("0.00")).toBe("0,00");
    expect(formatDecimalFr("1234567.89")).toBe("1234567,89");
  });

  it("laisse un entier inchangé", () => {
    expect(formatDecimalFr("42")).toBe("42");
  });
});
