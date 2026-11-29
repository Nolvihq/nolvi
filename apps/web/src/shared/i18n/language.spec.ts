import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { publicApi } from "@/shared/api/public-client";
import { getSession } from "@/shared/lib/auth";
import { i18n } from "./index";
import { applyOrgLanguage, detectInitialLanguage, languageHeaders, readStoredLanguage, toAppLanguage } from "./language";

function stubStorage(value: string | null): void {
  vi.stubGlobal("localStorage", { getItem: () => value });
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await i18n.changeLanguage("fr");
});

describe("toAppLanguage", () => {
  it("réduit un tag en-* à en, sans tenir compte de la casse", () => {
    expect(toAppLanguage("EN-gb")).toBe("en");
  });

  it("renvoie fr pour null, undefined et toute autre langue", () => {
    expect(toAppLanguage(null)).toBe("fr");
    expect(toAppLanguage(undefined)).toBe("fr");
    expect(toAppLanguage("de-DE")).toBe("fr");
  });
});

describe("detectInitialLanguage", () => {
  it("le choix mémorisé l'emporte sur le navigateur", () => {
    expect(detectInitialLanguage({ stored: "en", navigatorLanguage: "fr-FR" })).toBe("en");
  });

  it("suit navigator.language sans choix mémorisé : en, puis fr, puis repli fr", () => {
    expect(detectInitialLanguage({ stored: null, navigatorLanguage: "en-US" })).toBe("en");
    expect(detectInitialLanguage({ stored: null, navigatorLanguage: "fr-CA" })).toBe("fr");
    expect(detectInitialLanguage({ stored: null, navigatorLanguage: "de-DE" })).toBe("fr");
  });

  it("ignore un choix mémorisé invalide et retombe sur la règle du navigateur", () => {
    expect(detectInitialLanguage({ stored: "xx", navigatorLanguage: "en-GB" })).toBe("en");
  });
});

describe("readStoredLanguage", () => {
  it("renvoie null sans localStorage (environnement node)", () => {
    expect(readStoredLanguage()).toBeNull();
  });

  it("renvoie null pour une valeur hors fr/en et la valeur pour fr/en", () => {
    stubStorage("xx");
    expect(readStoredLanguage()).toBeNull();
    stubStorage("en");
    expect(readStoredLanguage()).toBe("en");
  });

  it("renvoie null quand l'accès au stockage lève", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
    });
    expect(readStoredLanguage()).toBeNull();
  });
});

describe("applyOrgLanguage", () => {
  it("passe en anglais quand aucun choix n'est mémorisé", async () => {
    await applyOrgLanguage("en");
    expect(i18n.language).toBe("en");
  });

  it("ne fait rien quand un choix est mémorisé", async () => {
    stubStorage("fr");
    await applyOrgLanguage("en");
    expect(i18n.language).toBe("fr");
  });
});

describe("languageHeaders", () => {
  it("porte la langue active, fr par défaut puis en après bascule", async () => {
    expect(languageHeaders()).toEqual({ "Accept-Language": "fr" });
    await i18n.changeLanguage("en");
    expect(languageHeaders()).toEqual({ "Accept-Language": "en" });
  });
});

describe("Accept-Language sur les clients API", () => {
  async function sentHeaders(call: () => Promise<unknown>): Promise<Record<string, string>> {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await call();
    return (fetchMock.mock.calls[0]?.[1] as { headers: Record<string, string> }).headers;
  }

  it("le client authentifié, le client public et auth portent la langue active", async () => {
    await i18n.changeLanguage("en");
    expect((await sentHeaders(() => api.get("/x")))["Accept-Language"]).toBe("en");
    expect((await sentHeaders(() => publicApi.get("/public/x")))["Accept-Language"]).toBe("en");
    expect((await sentHeaders(() => getSession()))["Accept-Language"]).toBe("en");
  });

  it("conserve Content-Type sur une requête avec corps", async () => {
    const headers = await sentHeaders(() => api.post("/x", { a: 1 }));
    expect(headers).toEqual({ "Accept-Language": "fr", "Content-Type": "application/json" });
  });
});
