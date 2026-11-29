import { describe, expect, it } from "vitest";
import { ApiError } from "@/shared/api/client";
import { connectionCardState, connectionErrorFrom, connectionErrorKey, formatSiren } from "./connection-model";

describe("connectionErrorKey", () => {
  it.each([
    ["INVALID_CREDENTIALS", "einvoicing:error.invalid_credentials"],
    ["SIREN_MISMATCH", "einvoicing:error.siren_mismatch"],
    ["UNSUPPORTED_COMPANY", "einvoicing:error.unsupported_company"],
    ["UNAVAILABLE", "einvoicing:error.unavailable"],
    ["NOT_CONFIGURED", "einvoicing:error.not_configured"],
    ["UNKNOWN", "einvoicing:error.unknown"],
  ])("code %s donne %s", (code, key) => {
    expect(connectionErrorKey(code)).toBe(key);
  });

  it("un code absent ou inconnu donne la phrase générique", () => {
    expect(connectionErrorKey(undefined)).toBe("einvoicing:error.unknown");
    expect(connectionErrorKey("FOO")).toBe("einvoicing:error.unknown");
  });

  it("un nom de propriété d'objet n'est pas pris pour un code", () => {
    expect(connectionErrorKey("constructor")).toBe("einvoicing:error.unknown");
    expect(connectionErrorKey("toString")).toBe("einvoicing:error.unknown");
  });
});

describe("formatSiren", () => {
  it("groupe 9 chiffres par 3", () => {
    expect(formatSiren("552100554")).toBe("552 100 554");
  });

  it("renvoie une chaîne vide pour null", () => {
    expect(formatSiren(null)).toBe("");
  });

  it("rend telle quelle une valeur qui n'a pas 9 chiffres", () => {
    expect(formatSiren("12345")).toBe("12345");
    expect(formatSiren("55210055A")).toBe("55210055A");
    expect(formatSiren("5521005541")).toBe("5521005541");
  });
});

describe("connectionCardState", () => {
  it("le SIREN d'org manquant l'emporte quel que soit l'état", () => {
    expect(connectionCardState({ state: "none", orgSiren: null })).toBe("siren_missing");
    expect(connectionCardState({ state: "connected", orgSiren: null })).toBe("siren_missing");
    expect(connectionCardState({ state: "blocked", orgSiren: null })).toBe("siren_missing");
  });

  it("sinon l'état serveur donne l'état de la carte", () => {
    expect(connectionCardState({ state: "none", orgSiren: "552100554" })).toBe("empty");
    expect(connectionCardState({ state: "connected", orgSiren: "552100554" })).toBe("connected");
    expect(connectionCardState({ state: "blocked", orgSiren: "552100554" })).toBe("blocked");
  });
});

describe("connectionErrorFrom", () => {
  it("garde le code et les deux SIREN, jamais le message du serveur", () => {
    const error = new ApiError(422, {
      code: "SIREN_MISMATCH",
      message: "message brut de la plateforme",
      paSiren: "123456789",
      orgSiren: "552100554",
    });

    const result = connectionErrorFrom("connect", error);

    expect(result).toEqual({ during: "connect", code: "SIREN_MISMATCH", paSiren: "123456789", orgSiren: "552100554" });
    expect(JSON.stringify(result)).not.toContain("message brut");
  });

  it("ignore un champ qui n'est pas une chaîne", () => {
    const result = connectionErrorFrom("test", new ApiError(500, { code: 42, paSiren: { a: 1 } }));

    expect(result).toEqual({ during: "test", code: undefined, paSiren: undefined, orgSiren: undefined });
  });

  it("erreur réseau ou corps absent : seulement le contexte", () => {
    expect(connectionErrorFrom("connect", new Error("boom"))).toEqual({ during: "connect" });
    expect(connectionErrorFrom("test", new ApiError(503))).toEqual({ during: "test" });
  });
});
