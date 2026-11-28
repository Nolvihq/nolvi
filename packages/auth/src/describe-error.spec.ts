import { describe, expect, it } from "vitest";
import { describeError, formatLoggedError } from "./describe-error";

// Forme bornée d'une erreur dans un journal (06 IN-05, T-07.1-24) : nom et code, jamais le message.

describe("describeError", () => {
  it("retourne le nom et le code d'une erreur qui en porte un", () => {
    expect(describeError(Object.assign(new Error("secret"), { code: "ECONNRESET" }))).toEqual({
      name: "Error",
      code: "ECONNRESET",
    });
  });

  it("ignore un code qui n'est pas une chaîne", () => {
    expect(describeError(Object.assign(new Error("x"), { code: 42 }))).toEqual({ name: "Error" });
  });
});

describe("formatLoggedError", () => {
  it("joint le nom et le code quand l'erreur porte un code", () => {
    const error = Object.assign(new Error("secret"), { code: "ECONNRESET" });

    expect(formatLoggedError(error)).toBe("Error ECONNRESET");
  });

  it("retourne le nom seul quand il n'y a pas de code", () => {
    expect(formatLoggedError(new TypeError("x"))).toBe("TypeError");
  });

  it("retourne UnknownError pour une valeur qui n'est pas une Error", () => {
    expect(formatLoggedError("oops")).toBe("UnknownError");
    expect(formatLoggedError(undefined)).toBe("UnknownError");
  });

  it("ne laisse jamais passer le message de l'erreur", () => {
    const error = Object.assign(new Error("mot de passe=hunter2 destinataire=a@b.fr"), { code: "ECONNRESET" });

    expect(formatLoggedError(error)).not.toContain("hunter2");
    expect(formatLoggedError(error)).not.toContain("a@b.fr");
  });
});
