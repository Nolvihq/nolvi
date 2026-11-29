import { describe, expect, it, vi } from "vitest";
import { computeVatTotals } from "@kessel/shared";
import { renderVatBlock, wrapTemplate, type PdfTemplateInput } from "./pdf-template";
import { PdfService } from "./pdf.service";

// Aucun navigateur : le PdfService est observé à travers renderHtmlPdf, qui reçoit le HTML déjà construit.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
});

const normal = computeVatTotals([{ unitPrice: "1200", quantity: "1", vatRate: 0.2 }], "NORMAL");
const franchise = computeVatTotals([{ unitPrice: "1200", quantity: "1", vatRate: 0 }], "FRANCHISE");
const intracom = computeVatTotals([{ unitPrice: "1200", quantity: "1", vatRate: 0 }], "INTRACOM");

// Intl sépare parfois montant et symbole par des espaces insécables : on les normalise pour lire le texte.
const plain = (html: string): string => html.replace(/[\u00a0\u202f]/g, " ");

function input(overrides: Partial<PdfTemplateInput> = {}): PdfTemplateInput {
  return {
    orgName: "Kessel",
    date: "26 November 2026",
    title: "Website redesign",
    bodyHtml: "<p>Scope</p>",
    lines: [
      { description: "Design", quantity: "2", unitPriceFormatted: "€600.00", lineTotalFormatted: "€1,200.00" },
    ],
    grandTotalFormatted: "€1,440.00",
    vatTotals: normal,
    ...overrides,
  };
}

describe("wrapTemplate : langue du document", () => {
  it("anglais : section, en-têtes, totaux et lang en anglais", () => {
    const out = plain(wrapTemplate(input({ locale: "en" })));
    expect(out).toContain('<html lang="en">');
    expect(out).toContain(">QUOTE<");
    for (const header of ["Description", "Qty", "Unit price", "Total"]) expect(out).toContain(`>${header}</th>`);
    expect(out).toContain("Total excl. VAT");
    expect(out).toContain("VAT 20%");
    expect(out).toContain("Total incl. VAT");
    expect(out).toContain("€1,200.00");
    for (const french of ["DEVIS", "Qté", "Prix unit.", "Total HT", "Total TTC", "TVA 20"]) {
      expect(out).not.toContain(french);
    }
  });

  it("français par défaut : libellés historiques inchangés", () => {
    const out = plain(wrapTemplate(input({ date: "26 novembre 2026" })));
    expect(out).toContain('<html lang="fr">');
    expect(out).toContain(">DEVIS<");
    for (const header of ["Description", "Qté", "Prix unit.", "Total"]) expect(out).toContain(`>${header}</th>`);
    expect(out).toContain("Total HT");
    expect(out).toContain("TVA 20 %");
    expect(out).toContain("Total TTC");
    expect(wrapTemplate(input({ locale: "fr" }))).toBe(wrapTemplate(input()));
  });

  it("anglais : mention de franchise dérivée du régime, pas du texte français stocké", () => {
    const out = wrapTemplate(input({ locale: "en", vatTotals: franchise }));
    expect(out).toContain("VAT exempt under article 293B CGI");
    expect(out).not.toContain("TVA non applicable");
  });

  it("anglais : régime normal sans mention", () => {
    expect(wrapTemplate(input({ locale: "en" }))).not.toContain("legal-mention\">");
  });

  it("anglais : valeurs stockées échappées (organisation, titre, description, date)", () => {
    const out = wrapTemplate(
      input({
        locale: "en",
        orgName: "Acme <script>1</script>",
        title: "<img src=x onerror=1>",
        date: "<b>today</b>",
        lines: [{ description: "<i>x</i>", quantity: "<1>", unitPriceFormatted: "<2>", lineTotalFormatted: "<3>" }],
      }),
    );
    expect(out).toContain("Acme &lt;script&gt;1&lt;/script&gt;");
    expect(out).toContain("&lt;img src=x onerror=1&gt;");
    expect(out).toContain("&lt;b&gt;today&lt;/b&gt;");
    expect(out).toContain("&lt;i&gt;x&lt;/i&gt;");
    expect(out).not.toMatch(/<(script|img src=x|i)>/);
  });

  it("section de devis omise sans ligne, dans les deux langues", () => {
    expect(wrapTemplate(input({ lines: [], locale: "en" }))).not.toContain("QUOTE");
    expect(wrapTemplate(input({ lines: [] }))).not.toContain("DEVIS");
  });
});

describe("renderVatBlock : langue", () => {
  it("sans langue : français, mention stockée, appelants existants inchangés", () => {
    const out = plain(renderVatBlock(franchise));
    expect(out).toContain("Total HT");
    expect(out).toContain("Total TTC");
    expect(out).toContain("TVA non applicable, art. 293 B du CGI");
    expect(renderVatBlock(franchise, "fr")).toBe(renderVatBlock(franchise));
  });

  it("anglais : libellés, montants en-GB, mention d'autoliquidation dérivée du régime", () => {
    const out = plain(renderVatBlock(intracom, "en"));
    expect(out).toContain("Total excl. VAT");
    expect(out).toContain("Total incl. VAT");
    expect(out).toContain("€1,200.00");
    expect(out).toContain("Reverse charge: VAT due by recipient");
    expect(out).not.toContain("Autoliquidation");
  });

  it("anglais : taux et montants par taux", () => {
    const out = plain(renderVatBlock(normal, "en"));
    expect(out).toContain("VAT 20%");
    expect(out).toContain("€240.00");
    expect(out).toContain("€1,440.00");
  });

  it("vatTotals absent : rien, dans les deux langues", () => {
    expect(renderVatBlock(undefined)).toBe("");
    expect(renderVatBlock(undefined, "en")).toBe("");
  });
});

describe("PdfService.renderProposalPdf : langue de l'organisation", () => {
  async function render(locale: "fr" | "en" | undefined): Promise<string> {
    const service = new PdfService();
    const renderHtmlPdf = vi.spyOn(service, "renderHtmlPdf").mockResolvedValue(Buffer.from("%PDF"));
    // Le navigateur n'est jamais lancé : seul le HTML construit compte.
    (service as unknown as { browser: object }).browser = {};
    await service.renderProposalPdf({
      title: "Redesign",
      bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Scope" }] }] },
      lines: [{ id: "l1", description: "Design", quantity: "2", unitPrice: "600", lineTotal: "1200", position: 0 } as never],
      grandTotal: "1440",
      vatTotals: normal,
      org: { name: "Kessel" },
      locale,
    });
    return plain(renderHtmlPdf.mock.calls[0][0]);
  }

  it("anglais : montants en-GB, date en anglais, libellés anglais", async () => {
    const out = await render("en");
    expect(out).toContain('<html lang="en">');
    expect(out).toContain("€600.00");
    expect(out).toContain("€1,440.00");
    expect(out).toMatch(/\d{1,2} (January|February|March|April|May|June|July|August|September|October|November|December) \d{4}/);
    expect(out).toContain("Total incl. VAT");
  });

  it("sans langue : français", async () => {
    const out = await render(undefined);
    expect(out).toContain('<html lang="fr">');
    expect(out).toContain("600,00 €");
    expect(out).toContain("Total TTC");
  });
});
