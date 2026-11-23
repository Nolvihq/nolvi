import { describe, expect, it } from "vitest";
import { sanitizeUntrustedText } from "./untrusted-text";

const MAX = 200;

describe("sanitizeUntrustedText : caractères invisibles et de contrôle", () => {
  it("retire un espace de largeur nulle", () => {
    expect(sanitizeUntrustedText("a\u200Bb", MAX)).toEqual({ text: "ab", sanitized: true });
  });

  it("retire un caractère de contrôle bidirectionnel", () => {
    expect(sanitizeUntrustedText("a\u202Eb", MAX)).toEqual({ text: "ab", sanitized: true });
  });

  it("retire un isolat bidirectionnel et le BOM", () => {
    expect(sanitizeUntrustedText("a\u2066b\uFEFFc", MAX)).toEqual({ text: "abc", sanitized: true });
  });

  it("retire un tag Unicode (U+E0041), hors plan multilingue de base", () => {
    expect(sanitizeUntrustedText("a\u{E0041}b", MAX)).toEqual({ text: "ab", sanitized: true });
  });

  it("retire un caractère de contrôle C0 (U+0007) et C1 (U+0085)", () => {
    expect(sanitizeUntrustedText("a\u0007b\u0085c", MAX)).toEqual({ text: "abc", sanitized: true });
  });

  it("conserve les sauts de ligne et les tabulations", () => {
    expect(sanitizeUntrustedText("ligne\nsuite\tok", MAX)).toEqual({ text: "ligne\nsuite\tok", sanitized: false });
  });

  it("renvoie une chaîne vide quand il ne reste rien après assainissement", () => {
    expect(sanitizeUntrustedText("\u200B\u200B", MAX)).toEqual({ text: "", sanitized: true });
  });
});

describe("sanitizeUntrustedText : troncature", () => {
  it("tronque à 59 caractères + « … » pour un plafond de 60", () => {
    const result = sanitizeUntrustedText("x".repeat(70), 60);
    expect(result.text).toBe(`${"x".repeat(59)}…`);
    expect(Array.from(result.text)).toHaveLength(60);
    expect(result.sanitized).toBe(true);
  });

  it("ne coupe jamais une paire de substitution", () => {
    const result = sanitizeUntrustedText("😀".repeat(10), 5);
    expect(result.text).toBe(`${"😀".repeat(4)}…`);
    expect(result.sanitized).toBe(true);
  });

  it("laisse intact un texte exactement au plafond", () => {
    expect(sanitizeUntrustedText("y".repeat(60), 60)).toEqual({ text: "y".repeat(60), sanitized: false });
  });
});

describe("sanitizeUntrustedText : normalisation", () => {
  it("applique NFC avant le comptage : « e » + accent combinant compte pour un caractère", () => {
    const decomposed = "e\u0301".repeat(60);
    const result = sanitizeUntrustedText(decomposed, 60);
    expect(result.text).toBe("é".repeat(60));
    expect(result.sanitized).toBe(false);
  });
});
