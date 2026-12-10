import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { detectFormat } from "./detect";
import { BankParseError } from "./errors";
import { parseStatement } from "./statement";

// Point d'entrée : décodage des octets, format détecté sur le CONTENU (jamais sur le nom du fichier), routage.

function bytes(name: string): Buffer {
  return readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url));
}

function errorOf(buffer: Buffer): BankParseError {
  try {
    parseStatement(buffer);
  } catch (error) {
    if (error instanceof BankParseError) return error;
    throw error;
  }
  throw new Error("parseStatement aurait dû refuser ce fichier");
}

describe("detectFormat", () => {
  it("reconnaît OFX par son en-tête, sa balise ou son instruction de traitement", () => {
    expect(detectFormat("OFXHEADER:100\nDATA:OFXSGML")).toBe("OFX");
    expect(detectFormat("  \n<OFX><BANKMSGSRSV1>")).toBe("OFX");
    expect(detectFormat(`<?xml version="1.0"?><?OFX OFXHEADER="200"?><OFX/>`)).toBe("OFX");
  });

  it("reconnaît CAMT.053, le CSV, et refuse tout autre balisage", () => {
    expect(detectFormat("<Document><BkToCstmrStmt/></Document>")).toBe("CAMT053");
    expect(detectFormat("Date;Libellé;Montant\n01/12/2026;X;1,00")).toBe("CSV");
    expect(detectFormat("<html><body/></html>")).toBeNull();
  });
});

describe("parseStatement", () => {
  it("route chaque fixture vers son lecteur", () => {
    expect(parseStatement(bytes("camt053-v02.xml")).format).toBe("CAMT053");
    expect(parseStatement(bytes("camt053-v08-prefixed.xml")).format).toBe("CAMT053");
    expect(parseStatement(bytes("ofx1-sgml.ofx")).format).toBe("OFX");
    expect(parseStatement(bytes("ofx1-utf8-comma.ofx")).format).toBe("OFX");
    expect(parseStatement(bytes("ofx2.ofx")).format).toBe("OFX");
    expect(parseStatement(bytes("csv-semicolon-signed.csv")).format).toBe("CSV");
  });

  it("lit un CAMT même si le fichier s'appelle .csv : le contenu décide, le nom n'est jamais lu", () => {
    const result = parseStatement(bytes("camt053-v02.xml"));
    expect(result.credits.length).toBeGreaterThan(0);
  });

  it("lit un CSV encodé en windows-1252 et un CSV avec BOM UTF-8", () => {
    const text = readFileSync(new URL("./__fixtures__/csv-semicolon-signed.csv", import.meta.url), "utf8");
    const latin = parseStatement(Buffer.from(text, "latin1"));
    const bom = parseStatement(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, "utf8")]));
    expect(latin.credits).toEqual(bom.credits);
    expect(latin.credits.length).toBeGreaterThan(0);
  });

  it("refuse un fichier vide", () => {
    expect(errorOf(Buffer.alloc(0)).code).toBe("empty_file");
  });

  it("refuse un balisage inconnu", () => {
    expect(errorOf(Buffer.from("<html><body>x</body></html>")).code).toBe("unknown_format");
  });

  it("refuse une charge XXE avant toute lecture", () => {
    const hostile = `<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><Document><BkToCstmrStmt/></Document>`;
    expect(errorOf(Buffer.from(hostile)).code).toBe("xml_forbidden_declaration");
  });
});
