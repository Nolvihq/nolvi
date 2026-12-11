import { describe, expect, it } from "vitest";
import { formatEur } from "./format-eur";

const norm = (s: string): string => s.replace(/[\u00a0\u202f]/g, " ");

describe("formatEur", () => {
  it("formate en fr-FR avec 2 décimales", () => {
    expect(norm(formatEur("1234.5"))).toBe("1 234,50 €");
  });
  it("renvoie un tiret cadratin pour null", () => {
    expect(formatEur(null)).toBe("—");
  });
  it("renvoie un tiret cadratin pour undefined et NaN", () => {
    expect(formatEur(undefined)).toBe("—");
    expect(formatEur("abc")).toBe("—");
  });
  it("préfixe les négatifs avec le moins typographique", () => {
    const out = formatEur("-1234.5");
    expect(out.startsWith("−")).toBe(true);
    expect(out.startsWith("-")).toBe(false);
    expect(norm(out)).toBe("−1 234,50 €");
  });
  it("formate zéro et les nombres", () => {
    expect(norm(formatEur(0))).toBe("0,00 €");
    expect(norm(formatEur(12))).toBe("12,00 €");
  });
});
