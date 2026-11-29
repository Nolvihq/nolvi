import { describe, expect, it } from "vitest";
import { flagOffGridLines, normalizeForGridMatch } from "./grid-match";

const GRID = [{ name: "Journée de conception", unitPrice: "650" }];

function review(description: string, unitPrice: number, pricing = GRID): boolean {
  return flagOffGridLines([{ description, unitPrice }], pricing)[0].needsReview;
}

describe("normalizeForGridMatch", () => {
  it("met en minuscules, retire les accents et compacte les espaces", () => {
    expect(normalizeForGridMatch("  Journée   de\tCONCEPTION ")).toBe("journee de conception");
  });
});

describe("flagOffGridLines", () => {
  it("ne marque pas une ligne dont la description contient le nom de l'article au prix de la grille", () => {
    expect(review("Journée de conception (UX)", 650)).toBe(false);
  });

  it("marque une ligne au nom de la grille mais à un autre prix", () => {
    expect(review("Journée de conception (UX)", 540)).toBe(true);
  });

  it("ignore la casse et les accents", () => {
    expect(review("journee de CONCEPTION", 650)).toBe(false);
  });

  it("marque une ligne qui ne contient aucun nom de la grille", () => {
    expect(review("Atelier de cadrage", 650)).toBe(true);
  });

  it("marque toutes les lignes quand la grille est vide", () => {
    const flagged = flagOffGridLines(
      [
        { description: "Journée de conception", unitPrice: 650 },
        { description: "Autre", unitPrice: 10 },
      ],
      [],
    );

    expect(flagged.map((l) => l.needsReview)).toEqual([true, true]);
  });

  describe("noms qui se recouvrent", () => {
    const overlapping = [
      { name: "Journée", unitPrice: "400" },
      { name: "Journée de conception", unitPrice: "650" },
    ];

    it("accepte le prix du plus court des articles dont le nom est contenu", () => {
      expect(review("Journée de conception (UX)", 400, overlapping)).toBe(false);
    });

    it("accepte le prix du plus long des articles dont le nom est contenu", () => {
      expect(review("Journée de conception (UX)", 650, overlapping)).toBe(false);
    });

    it("marque un prix égal à aucun des articles dont le nom est contenu", () => {
      expect(review("Journée de conception (UX)", 500, overlapping)).toBe(true);
    });

    it("n'utilise pas le prix d'un article dont le nom n'est pas contenu", () => {
      const grid = [...overlapping, { name: "Atelier", unitPrice: "500" }];

      expect(review("Journée de conception (UX)", 500, grid)).toBe(true);
    });
  });

  describe("comparaison des prix en centimes", () => {
    it("arrondit au centime : 650.004 égale 650", () => {
      expect(review("Journée de conception", 650.004)).toBe(false);
    });

    it("distingue deux prix qui diffèrent d'un centime après arrondi", () => {
      expect(review("Journée de conception", 650.01)).toBe(true);
    });

    it("compare un prix décimal de la grille sans dérive de flottant", () => {
      const grid = [{ name: "Heure", unitPrice: "33.33" }];

      expect(review("Heure de support", 33.33, grid)).toBe(false);
    });
  });

  it("n'associe jamais une ligne à un article dont le nom est vide", () => {
    expect(review("Journée de conception", 650, [{ name: "  ", unitPrice: "650" }])).toBe(true);
  });

  it("ignore un article dont le prix n'est pas un nombre", () => {
    expect(review("Journée de conception", 650, [{ name: "Journée", unitPrice: "sur devis" }])).toBe(true);
  });

  it("renvoie de nouveaux objets sans muter les lignes d'entrée", () => {
    const input = [{ description: "Journée de conception", unitPrice: 650, quantity: 2 }];

    const output = flagOffGridLines(input, GRID);

    expect(output[0]).not.toBe(input[0]);
    expect(input[0]).not.toHaveProperty("needsReview");
    expect(output[0]).toEqual({ ...input[0], needsReview: false });
  });
});
