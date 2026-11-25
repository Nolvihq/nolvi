import { afterEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import {
  EM_DASH,
  MINUS_SIGN,
  formatDate,
  formatDateLong,
  formatDateTime,
  formatEur,
  formatHours,
  formatNumber,
  formatPercent,
  intlLocale,
} from "./format";

// Les espaces insécables que Intl émet dépendent de l'environnement : on compare à un formateur
// construit dans le spec plutôt qu'à un caractère codé en dur.
const frEur = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const enEur = new Intl.NumberFormat("en-GB", { style: "currency", currency: "EUR" });

afterEach(async () => {
  await i18n.changeLanguage("fr");
});

describe("intlLocale", () => {
  it("associe fr à fr-FR et en à en-GB", () => {
    expect(intlLocale("fr")).toBe("fr-FR");
    expect(intlLocale("en")).toBe("en-GB");
  });
});

describe("formatEur", () => {
  it("formate en fr puis en en selon la langue active, sur le même appel", async () => {
    expect(formatEur("1234.56")).toBe(frEur.format(1234.56));
    await i18n.changeLanguage("en");
    expect(formatEur("1234.56")).toBe("€1,234.56");
    expect(formatEur("1234.56")).toBe(enEur.format(1234.56));
  });

  it("préfixe les négatifs avec U+2212 dans les deux langues", async () => {
    expect(formatEur(-5)).toBe(`${MINUS_SIGN}${frEur.format(5)}`);
    await i18n.changeLanguage("en");
    expect(formatEur(-5)).toBe(`${MINUS_SIGN}€5.00`);
  });

  it("renvoie le tiret cadratin pour null, undefined et NaN", () => {
    expect(formatEur(null)).toBe(EM_DASH);
    expect(formatEur(undefined)).toBe(EM_DASH);
    expect(formatEur("abc")).toBe(EM_DASH);
  });
});

describe("formatPercent", () => {
  it("suit l'Intl de chaque langue", async () => {
    expect(formatPercent(0.2)).toBe(new Intl.NumberFormat("fr-FR", { style: "percent" }).format(0.2));
    await i18n.changeLanguage("en");
    expect(formatPercent(0.2)).toBe("20%");
  });

  it("respecte le nombre de décimales demandé sans polluer le cache", () => {
    expect(formatPercent(0.055, 1)).toContain("5,5");
    expect(formatPercent(0.055, 0)).toContain("6");
  });
});

describe("formatNumber et formatHours", () => {
  it("formate les heures avec l'unité h dans les deux langues", async () => {
    expect(formatHours(7.5)).toBe("7,5 h");
    await i18n.changeLanguage("en");
    expect(formatHours(7.5)).toBe("7.5 h");
  });

  it("n'applique pas les options d'un appel à l'autre", () => {
    expect(formatNumber(1.234, { maximumFractionDigits: 1 })).toBe("1,2");
    expect(formatNumber(1.234, { maximumFractionDigits: 3 })).toBe("1,234");
  });
});

describe("dates", () => {
  it("formate la date courte jour/mois/année dans les deux langues", async () => {
    expect(formatDate("2026-11-25")).toBe("25/11/2026");
    await i18n.changeLanguage("en");
    expect(formatDate("2026-11-25")).toBe("25/11/2026");
  });

  it("formate la date longue", async () => {
    expect(formatDateLong("2026-11-25")).toBe("25 novembre 2026");
    await i18n.changeLanguage("en");
    expect(formatDateLong("2026-11-25")).toBe("25 November 2026");
  });

  it("formate la date et l'heure à l'heure de Paris dans les deux langues", async () => {
    // 13:32 UTC en novembre = 14:32 à Paris (UTC+1).
    expect(formatDateTime("2026-11-25T13:32:00Z")).toMatch(/^25\/11\/2026,? 14:32$/);
    await i18n.changeLanguage("en");
    expect(formatDateTime("2026-11-25T13:32:00Z")).toMatch(/^25\/11\/2026,? 14:32$/);
  });

  it("renvoie le tiret cadratin pour une date absente ou invalide", () => {
    expect(formatDate(null)).toBe(EM_DASH);
    expect(formatDateLong("pas une date")).toBe(EM_DASH);
    expect(formatDateTime(undefined)).toBe(EM_DASH);
  });
});
