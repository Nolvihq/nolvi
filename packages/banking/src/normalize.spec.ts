import { describe, expect, it } from "vitest";
import { cleanText, maskAccountId, normalizeForMatch, normalizeLabel } from "./normalize";

describe("normalizeLabel", () => {
  it("met en majuscules et retire espaces, tirets et accents", () => {
    const out = normalizeLabel("Vir. fa-2026-0001 Élise");
    expect(out).not.toMatch(/\s/);
    expect(out).not.toContain("-");
    expect(out).not.toMatch(/[̀-ͯ]/);
    expect(out).toBe(out.toUpperCase());
    expect(out).toBe("VIR.FA20260001ELISE");
  });
});

describe("normalizeForMatch", () => {
  it("garde les séparateurs pour que le rapprocheur contrôle les bornes de chiffres", () => {
    expect(normalizeForMatch("Vir. fa-2026-0001 Élise")).toBe("VIR. FA-2026-0001 ELISE");
  });
});

describe("cleanText", () => {
  it("retire les caractères de contrôle et invisibles", () => {
    expect(cleanText("a\u0000b​c‮d", 50)).toBe("abcd");
  });

  it("réduit les espaces et tabulations, rogne", () => {
    expect(cleanText("  a \t\n b  ", 50)).toBe("a b");
  });

  it("coupe à la longueur donnée", () => {
    expect(cleanText("abcdefghij", 4)).toBe("abcd");
  });

  it("ne laisse pas un demi-caractère après une coupure dans une paire de substitution", () => {
    expect(cleanText("ab\u{1f600}", 3)).toBe("ab");
  });
});

describe("maskAccountId", () => {
  it("garde les 4 premiers et 4 derniers caractères d'un IBAN", () => {
    const masked = maskAccountId("FR7612345678901234567890123");
    expect(masked.startsWith("FR76")).toBe(true);
    expect(masked.endsWith("0123")).toBe(true);
    expect(masked).toContain("*");
    expect(masked).not.toContain("5678901234567890");
  });

  it("masque presque tout un identifiant court", () => {
    expect(maskAccountId("12345678")).toBe("****78");
  });
});
