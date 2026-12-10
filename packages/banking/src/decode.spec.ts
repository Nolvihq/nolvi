import { describe, expect, it } from "vitest";
import { decodeBytes } from "./decode";

// Décodage des octets d'un relevé : BOM UTF-8 et UTF-16, UTF-8 strict, sinon windows-1252 (banques françaises).

describe("decodeBytes", () => {
  it("retire le BOM UTF-8 et garde les accents", () => {
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("Libellé", "utf8")]);
    const text = decodeBytes(bytes);
    expect(text).toBe("Libellé");
    expect(text.charCodeAt(0)).not.toBe(0xfeff);
  });

  it("lit un fichier en windows-1252 quand les octets ne sont pas de l'UTF-8 valide", () => {
    expect(decodeBytes(Buffer.from([0x4c, 0x69, 0x62, 0x65, 0x6c, 0x6c, 0xe9]))).toBe("Libellé");
  });

  it("lit l'octet 0x80 comme le symbole euro (windows-1252, pas ISO-8859-1)", () => {
    expect(decodeBytes(Buffer.from([0x80, 0x20, 0x31]))).toBe("€ 1");
  });

  it("lit un fichier UTF-16 petit-boutiste avec BOM", () => {
    const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Libellé €", "utf16le")]);
    expect(decodeBytes(bytes)).toBe("Libellé €");
  });

  it("lit un fichier UTF-16 gros-boutiste avec BOM", () => {
    const bytes = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from("Libellé €", "utf16le").swap16()]);
    expect(decodeBytes(bytes)).toBe("Libellé €");
  });

  it("garde un UTF-8 valide sans BOM tel quel", () => {
    expect(decodeBytes(Buffer.from([0xc3, 0xa9]))).toBe("é");
  });
});
