import { describe, expect, it } from "vitest";
import { MCP_FIELD_MAX_CHARS, sanitizeToolOutput } from "./tool-output";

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

  it("rend une Date sous sa forme JSON (chaîne ISO), celle que la sérialisation donnait déjà", () => {
    const date = new Date("2026-11-28T00:00:00Z");

    expect(sanitizeToolOutput(date)).toBe("2026-11-28T00:00:00.000Z");
    expect(JSON.stringify(sanitizeToolOutput({ at: date }))).toBe(JSON.stringify({ at: date }));
  });

  it("rend la forme JSON d'une valeur exposant toJSON (type Decimal)", () => {
    const decimal = { toJSON: () => "12.50" };

    expect(sanitizeToolOutput(decimal)).toBe("12.50");
  });

  it("WR-07 : assainit le texte produit par toJSON (caractère invisible, longueur)", () => {
    class Carrier {
      toJSON() {
        return { note: "a​b", long: "x".repeat(MCP_FIELD_MAX_CHARS + 50) };
      }
    }

    const result = sanitizeToolOutput({ item: new Carrier() }) as { item: { note: string; long: string } };

    expect(result.item.note).toBe("ab");
    expect(result.item.long.length).toBeLessThanOrEqual(MCP_FIELD_MAX_CHARS + 1);
  });

  it("WR-07 : un toJSON qui rend une chaîne piégée est assaini", () => {
    expect(sanitizeToolOutput({ toJSON: () => "a​b" })).toBe("ab");
  });

  it("WR-07 : un toJSON qui rend l'objet lui-même ne boucle pas", () => {
    const self = { name: "a​b", toJSON(): unknown { return self; } };

    expect(sanitizeToolOutput(self)).toMatchObject({ name: "ab" });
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
