import { describe, expect, it } from "vitest";
import { sanitizeToolOutput } from "./tool-output";

describe("sanitizeToolOutput : jeu complet de caractères invisibles (05 IN-07)", () => {
  it("retire U+2028 d'une chaîne imbriquée, via l'assainisseur partagé", () => {
    // Arrange
    const value = { items: [{ name: "Dupont SARL" }] };

    // Act
    const result = sanitizeToolOutput(value);

    // Assert
    expect(result).toEqual({ items: [{ name: "DupontSARL" }] });
  });
});
