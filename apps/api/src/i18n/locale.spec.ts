import { describe, expect, it } from "vitest";
import type { ExecutionContext } from "@nestjs/common";
import { SupportedCookieResolver, localeFromRequest, requestedLocale, toApiLocale } from "./locale";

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

  it("un cookie de langue non pris en charge laisse décider Accept-Language (06 IN-03)", () => {
    expect(
      localeFromRequest({ cookies: { kessel_lang: "de" }, headers: { "accept-language": "en-GB,en;q=0.9" } }),
    ).toBe("en");
    expect(localeFromRequest({ cookies: { kessel_lang: "de" }, headers: {} })).toBe("fr");
  });

  it("un cookie en ou fr pris en charge reste prioritaire sur Accept-Language", () => {
    expect(
      localeFromRequest({ cookies: { kessel_lang: "en" }, headers: { "accept-language": "fr-FR,fr;q=0.9" } }),
    ).toBe("en");
    expect(
      localeFromRequest({ cookies: { kessel_lang: "fr" }, headers: { "accept-language": "en-GB,en;q=0.9" } }),
    ).toBe("fr");
  });

  it("un cookie non pris en charge laisse la main au cookie suivant", () => {
    expect(localeFromRequest({ headers: { cookie: "kessel_lang=de; portal_lang=en" } })).toBe("en");
  });
});

describe("requestedLocale", () => {
  it("renvoie undefined quand la requête ne demande aucune langue prise en charge", () => {
    expect(requestedLocale({ headers: {} })).toBeUndefined();
    expect(requestedLocale({ headers: { "accept-language": "de" }, cookies: { kessel_lang: "de" } })).toBeUndefined();
  });

  it("renvoie la langue du cookie, puis celle d'Accept-Language", () => {
    expect(requestedLocale({ cookies: { portal_lang: "en" }, headers: { "accept-language": "fr" } })).toBe("en");
    expect(requestedLocale({ headers: { "accept-language": "en-GB,en;q=0.9" } })).toBe("en");
    expect(requestedLocale({ headers: { "accept-language": "fr-FR,fr;q=0.9" } })).toBe("fr");
  });

  it("IN-07 : saute les balises non prises en charge au lieu de ne lire que la première", () => {
    expect(requestedLocale({ headers: { "accept-language": "de, en;q=0.8" } })).toBe("en");
    expect(requestedLocale({ headers: { "accept-language": "de-DE,de;q=0.9,fr;q=0.5" } })).toBe("fr");
    expect(requestedLocale({ headers: { "accept-language": "de, es;q=0.8" } })).toBeUndefined();
  });

  it("IN-07 : respecte la qualité et ignore une balise refusée (q=0)", () => {
    expect(requestedLocale({ headers: { "accept-language": "fr;q=0.4, en;q=0.9" } })).toBe("en");
    expect(requestedLocale({ headers: { "accept-language": "fr;q=0, en;q=0.1" } })).toBe("en");
    expect(requestedLocale({ headers: { "accept-language": "fr;q=0" } })).toBeUndefined();
  });

  it("IN-07 : lit la qualité quand des espaces entourent q et le signe =", () => {
    expect(requestedLocale({ headers: { "accept-language": "fr; q=0, en; q=0.1" } })).toBe("en");
    expect(requestedLocale({ headers: { "accept-language": "fr; q=0.4, en; q=0.9" } })).toBe("en");
    expect(requestedLocale({ headers: { "accept-language": "fr;q = 0.4 , en ; q = 0.9" } })).toBe("en");
  });
});

describe("SupportedCookieResolver", () => {
  function httpContext(request: object): ExecutionContext {
    return {
      getType: () => "http",
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
  }

  const resolver = new SupportedCookieResolver();

  it("ignore un cookie de langue non pris en charge", () => {
    expect(resolver.resolve(httpContext({ headers: {}, cookies: { kessel_lang: "de" } }))).toBeUndefined();
  });

  it("ignore une valeur qui ressemble à un chemin", () => {
    expect(resolver.resolve(httpContext({ headers: { cookie: "kessel_lang=../../etc/passwd" } }))).toBeUndefined();
  });

  it("réduit une balise avec région à la langue prise en charge", () => {
    expect(resolver.resolve(httpContext({ headers: {}, cookies: { kessel_lang: "en-US" } }))).toBe("en");
  });

  it("lit portal_lang", () => {
    expect(resolver.resolve(httpContext({ headers: {}, cookies: { portal_lang: "fr" } }))).toBe("fr");
  });

  it("lit le cookie dans le header cookie brut", () => {
    expect(resolver.resolve(httpContext({ headers: { cookie: "a=1; kessel_lang=en" } }))).toBe("en");
  });

  it("ne résout rien hors HTTP", () => {
    const rpc = { getType: () => "rpc" } as unknown as ExecutionContext;
    expect(resolver.resolve(rpc)).toBeUndefined();
  });
});
