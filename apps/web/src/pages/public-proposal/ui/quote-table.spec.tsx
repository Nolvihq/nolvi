import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { QuoteTable } from "./proposal-render";

// Rendu HTML statique : sur /p/:token, une quantité collée au prix unitaire se lisait comme un seul
// montant (« 1 » + « 777,00 € » vu « 1 777,00 € »), et « Total » se collait au total.

const LINE = {
  id: "l1",
  description: "Prestation hors grille",
  quantity: "1",
  unitPrice: "777.00",
  lineTotal: "777.00",
  vatRate: "0.2000",
  position: 0,
};

function cellClasses(markup: string, tag: "th" | "td"): string[] {
  return [...markup.matchAll(new RegExp(`<${tag} [^>]*class="([^"]*)"`, "g"))].map((match) => match[1]);
}

describe("QuoteTable : colonnes chiffrées séparées", () => {
  const markup = renderToStaticMarkup(<QuoteTable lines={[LINE]} grandTotal="777.00" />);

  it("donne une marge gauche et interdit le retour à la ligne aux en-têtes Qté, Prix unit. et Total", () => {
    const numericHeads = cellClasses(markup, "th").slice(1);
    expect(numericHeads).toHaveLength(3);
    for (const classes of numericHeads) {
      expect(classes).toContain("pl-4");
      expect(classes).toContain("whitespace-nowrap");
    }
  });

  it("sépare la quantité, le prix unitaire et le total de chaque ligne", () => {
    const lineCells = cellClasses(markup, "td").slice(1, 4);
    for (const classes of lineCells) {
      expect(classes).toContain("pl-4");
      expect(classes).toContain("whitespace-nowrap");
    }
  });

  it("sépare le libellé « Total » du montant total", () => {
    const [label, amount] = cellClasses(markup, "td").slice(4);
    expect(label).toContain("pr-4");
    expect(amount).toContain("whitespace-nowrap");
  });
});
