import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { formatDateTime } from "@/shared/lib/format";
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

// T-06-126 : la phrase de consentement anglaise garde chaque élément de la française (qui signe, quoi,
// l'effet d'une signature électronique).
describe("consentement de signature", () => {
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("garde le sens complet du consentement en anglais", async () => {
    await i18n.changeLanguage("en");
    const consent = i18n.t("public-proposal:signing.consent");
    expect(consent).toContain("I have read the proposal");
    expect(consent).toContain("I consent");
    expect(consent).toContain("signing it electronically");
  });

  it("garde la phrase française inchangée", () => {
    expect(i18n.t("public-proposal:signing.consent")).toBe("J'ai lu la proposition et je consens à la signer électroniquement.");
  });

  it("formate la date de signature au fuseau Europe/Paris dans les deux langues", async () => {
    const iso = "2026-11-25T13:32:00.000Z";
    await i18n.changeLanguage("en");
    expect(i18n.t("public-proposal:signing.success.signed_by", { date: formatDateTime(iso), name: "Jane" })).toBe(
      "Signed on 25/11/2026, 14:32 by Jane. The document is time-stamped and kept on file.",
    );
    await i18n.changeLanguage("fr");
    expect(i18n.t("public-proposal:signing.success.signed_by", { date: formatDateTime(iso), name: "Jeanne" })).toBe(
      "Signé le 25/11/2026 14:32 par Jeanne. Document horodaté et conservé.",
    );
  });
});
