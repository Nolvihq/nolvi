import { describe, expect, it } from "vitest";
import {
  CTA_FALLBACK_COLOR,
  ctaBackground,
  escapeHtml,
  formatMailDate,
  formatMailMoney,
  resolveMailLocale,
  safeLogoUrl,
  sanitizeDisplayName,
} from "./mail-helpers";

describe("escapeHtml", () => {
  it("échappe les 5 caractères sensibles", () => {
    expect(escapeHtml(`<script>"&'`)).toBe("&lt;script&gt;&quot;&amp;&#39;");
  });
});

describe("sanitizeDisplayName", () => {
  it("retire CR, LF et guillemets", () => {
    const out = sanitizeDisplayName('Acme\r\nBcc: x@y.z "quoted"');
    expect(out).toBeDefined();
    expect(out).not.toMatch(/[\r\n"]/);
    expect(out).not.toMatch(/ {2}/);
  });

  it("tronque à 100 caractères", () => {
    expect(sanitizeDisplayName("a".repeat(250))).toHaveLength(100);
  });

  it("renvoie undefined si vide ou absent", () => {
    expect(sanitizeDisplayName('  "" \r\n ')).toBeUndefined();
    expect(sanitizeDisplayName(null)).toBeUndefined();
    expect(sanitizeDisplayName(undefined)).toBeUndefined();
  });
});

describe("resolveMailLocale", () => {
  it("accepte en / en-GB", () => {
    expect(resolveMailLocale("en")).toBe("en");
    expect(resolveMailLocale("en-GB")).toBe("en");
  });

  it("replie sur fr", () => {
    for (const v of ["fr", "de", null, undefined]) expect(resolveMailLocale(v)).toBe("fr");
  });
});

describe("ctaBackground", () => {
  it("refuse un contraste insuffisant", () => {
    expect(ctaBackground("#ffffff")).toBe(CTA_FALLBACK_COLOR);
    expect(CTA_FALLBACK_COLOR).toBe("#0f172a");
  });

  it("accepte un contraste >= 4.5", () => {
    expect(ctaBackground("#1d4ed8")).toBe("#1d4ed8");
  });

  it("refuse une couleur invalide ou absente", () => {
    expect(ctaBackground("red")).toBe(CTA_FALLBACK_COLOR);
    expect(ctaBackground(null)).toBe(CTA_FALLBACK_COLOR);
    expect(ctaBackground("#fff;background:url(x)")).toBe(CTA_FALLBACK_COLOR);
  });
});

describe("safeLogoUrl", () => {
  it("garde https uniquement", () => {
    expect(safeLogoUrl("https://x.fr/l.png")).toBe("https://x.fr/l.png");
    expect(safeLogoUrl("http://x.fr/l.png")).toBeNull();
    expect(safeLogoUrl("javascript:alert(1)")).toBeNull();
    expect(safeLogoUrl("data:image/png;base64,AAA")).toBeNull();
    expect(safeLogoUrl("pas une url")).toBeNull();
    expect(safeLogoUrl(null)).toBeNull();
  });
});

describe("formatMailMoney", () => {
  it("formate en fr", () => {
    expect(formatMailMoney(123450, "fr")).toMatch(/^1\s?234,50\s?€$/u);
  });

  it("formate en en", () => {
    expect(formatMailMoney(123450, "en")).toBe("€1,234.50");
  });
});

describe("formatMailDate", () => {
  it("utilise Europe/Paris", () => {
    const d = new Date("2026-12-31T23:30:00Z");
    expect(formatMailDate(d, "fr")).toBe("01/01/2027");
    expect(formatMailDate(d, "en")).toBe("01/01/2027");
  });
});
