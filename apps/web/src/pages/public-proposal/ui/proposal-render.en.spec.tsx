import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import type { VatTotalsDto } from "../api";
import { QuoteTable, VatTotalsBlock } from "./proposal-render";

// Rendu de la proposition publique en anglais : en-têtes, montants en-GB et mention TVA dérivée du régime.
// Le corps Tiptap (ReadOnlyBody) n'est pas rendu ici : useEditor exige un DOM, les blocs testés n'en dépendent pas.

const LINE = {
  id: "l1",
  description: "Prestation hors grille",
  quantity: "2",
  unitPrice: "1234.50",
  lineTotal: "2469.00",
  vatRate: "0.0000",
  position: 0,
};

const FR_MENTION = "TVA non applicable, art. 293 B du CGI";

function vatTotals(overrides: Partial<VatTotalsDto> = {}): VatTotalsDto {
  return {
    ht: "2469.00",
    tva: [],
    ttc: "2469.00",
    regime: "FRANCHISE",
    legalMention: FR_MENTION,
    ...overrides,
  };
}

describe("proposition publique en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("affiche le devis avec des en-têtes anglais et des montants en-GB", () => {
    const markup = renderToStaticMarkup(<QuoteTable lines={[LINE]} grandTotal="2469.00" />);
    expect(markup).toContain(">Quote<");
    expect(markup).toContain(">Qty<");
    expect(markup).toContain(">Unit price<");
    expect(markup).toContain("€1,234.50");
    expect(markup).toContain("€2,469.00");
    expect(markup).not.toContain("Devis");
    expect(markup).not.toContain("Qté");
  });

  it("dérive la mention franchise du régime, sans traduire la chaîne française stockée", () => {
    const markup = renderToStaticMarkup(<VatTotalsBlock vatTotals={vatTotals()} />);
    expect(markup).toContain("VAT exempt under article 293B CGI");
    expect(markup).not.toContain(FR_MENTION);
    expect(markup).toContain('aria-label="VAT summary"');
  });

  it("dérive la mention d'autoliquidation du régime INTRACOM", () => {
    const markup = renderToStaticMarkup(
      <VatTotalsBlock vatTotals={vatTotals({ regime: "INTRACOM", legalMention: "Autoliquidation : TVA due par le preneur" })} />,
    );
    expect(markup).toContain("Reverse charge: VAT due by recipient");
    expect(markup).not.toContain("Autoliquidation");
  });

  it("n'affiche aucune mention pour le régime NORMAL", () => {
    const markup = renderToStaticMarkup(
      <VatTotalsBlock vatTotals={vatTotals({ regime: "NORMAL", legalMention: null, tva: [{ rate: 20, amount: "493.80" }], ttc: "2962.80" })} />,
    );
    expect(markup).not.toContain("border-l-2");
    expect(markup).toContain("VAT 20%");
    expect(markup).toContain("€493.80");
  });
});

describe("proposition publique en français", () => {
  it("affiche la mention stockée telle quelle", () => {
    const markup = renderToStaticMarkup(<VatTotalsBlock vatTotals={vatTotals()} />);
    expect(markup).toContain(FR_MENTION);
    expect(markup).toContain('aria-label="Récapitulatif TVA"');
  });

  it("affiche la mention stockée d'un document même si elle diffère du texte du catalogue", () => {
    const markup = renderToStaticMarkup(<VatTotalsBlock vatTotals={vatTotals({ legalMention: "Mention historique du document" })} />);
    expect(markup).toContain("Mention historique du document");
  });

  it("garde les en-têtes du devis en français", () => {
    const markup = renderToStaticMarkup(<QuoteTable lines={[LINE]} grandTotal="2469.00" />);
    expect(markup).toContain(">Devis<");
    expect(markup).toContain(">Qté<");
    expect(markup).toContain(">Prix unit.<");
  });
});
