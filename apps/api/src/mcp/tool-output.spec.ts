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

describe("sanitizeToolOutput : objets non ordinaires (05 IN-02)", () => {
  it("assainit un objet sans prototype", () => {
    // Arrange
    const value = Object.create(null) as Record<string, unknown>;
    value.name = "a\u200Bb";

    // Act
    const result = sanitizeToolOutput(value);

    // Assert
    expect(result).toEqual({ name: "ab" });
  });

  it("assainit une instance de classe", () => {
    // Arrange
    class Client {
      name = "a\u200Bb";
    }

    // Act
    const result = sanitizeToolOutput(new Client());

    // Assert
    expect(result).toEqual({ name: "ab" });
  });

  it("laisse une Date telle quelle", () => {
    const date = new Date("2026-11-28T00:00:00Z");

    expect(sanitizeToolOutput(date)).toBe(date);
  });

  it("laisse telle quelle une valeur exposant toJSON (type Decimal)", () => {
    const decimal = { toJSON: () => "12.50" };

    expect(sanitizeToolOutput(decimal)).toBe(decimal);
  });

  it("traite comme avant les tableaux imbriqués, null, les nombres et les booléens", () => {
    // Arrange
    const value = [["a\u200Bb", [null, 3, true]], { n: 1 }];

    // Act
    const result = sanitizeToolOutput(value);

    // Assert
    expect(result).toEqual([["ab", [null, 3, true]], { n: 1 }]);
  });
});
