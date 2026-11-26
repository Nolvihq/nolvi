import { describe, expect, it } from "vitest";
import { localeFromRequest, toApiLocale } from "./locale";

describe("toApiLocale", () => {
  it.each([
    ["en", "en"],
    ["en-GB", "en"],
    ["EN-us", "en"],
    ["fr", "fr"],
    ["fr-FR", "fr"],
    ["de", "fr"],
    ["english", "fr"],
    ["", "fr"],
    [undefined, "fr"],
    [null, "fr"],
  ] as const)("%s donne %s", (input, expected) => {
    expect(toApiLocale(input)).toBe(expected);
  });
});

describe("localeFromRequest", () => {
  it("lit le cookie kessel_lang dans le header cookie", () => {
    expect(localeFromRequest({ headers: { cookie: "a=1; kessel_lang=en; b=2" } })).toBe("en");
  });

  it("lit le cookie portal_lang", () => {
    expect(localeFromRequest({ headers: { cookie: "portal_lang=en" } })).toBe("en");
  });

  it("préfère un cookie déjà parsé", () => {
    expect(localeFromRequest({ cookies: { kessel_lang: "en" }, headers: {} })).toBe("en");
  });

  it("le cookie l'emporte sur Accept-Language", () => {
    expect(localeFromRequest({ headers: { cookie: "kessel_lang=fr", "accept-language": "en" } })).toBe("fr");
  });

  it("lit la première balise d'Accept-Language", () => {
    expect(localeFromRequest({ headers: { "accept-language": "en-GB,en;q=0.9,fr;q=0.8" } })).toBe("en");
    expect(localeFromRequest({ headers: { "accept-language": "fr-FR,fr;q=0.9,en;q=0.8" } })).toBe("fr");
  });

  it("retombe sur fr sans langue ou avec une langue non prise en charge", () => {
    expect(localeFromRequest({ headers: {} })).toBe("fr");
    expect(localeFromRequest({ headers: { "accept-language": "de" } })).toBe("fr");
    expect(localeFromRequest({ headers: { cookie: "kessel_lang=../../etc/passwd" } })).toBe("fr");
  });
});
