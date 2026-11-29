import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { BudgetSnapshotLine, InvoiceListItemDto } from "@kessel/shared";
import { i18n } from "@/shared/i18n";
import { formatEur } from "@/shared/lib/format";
import { BudgetSection } from "./budget-section";

// Les libellés et les montants sont lus à l'appel : la langue active au rendu fait foi.

const LINES: readonly BudgetSnapshotLine[] = [
  { label: "Design", qty: "2", unitPrice: "1500.50", lineTotal: "3001.00" },
  { label: "Intégration", qty: "1", unitPrice: "800.00", lineTotal: "800.00" },
];

function renderOpen(): string {
  return renderToStaticMarkup(
    <BudgetSection
      lines={LINES}
      included
      onIncludedChange={() => undefined}
      existingBudgetInvoice={null}
      hasAvailableDeposits
    />,
  );
}

function renderLocked(invoice: Partial<InvoiceListItemDto>): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <BudgetSection
        lines={LINES}
        included={false}
        onIncludedChange={() => undefined}
        existingBudgetInvoice={{ id: "i1", ...invoice } as InvoiceListItemDto}
        hasAvailableDeposits={false}
      />
    </MemoryRouter>,
  );
}

describe("BudgetSection en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("affiche le titre, l'aide, le nombre de lignes et les en-têtes en anglais", () => {
    const html = renderOpen();
    expect(html).toContain("Budget lines");
    expect(html).toContain("2 lines");
    expect(html).toContain("All the project&#x27;s budget lines are added to the invoice.");
    expect(html).toContain("Collected deposits are offered under");
    expect(html).toContain(">Unit price excl. VAT<");
    expect(html).toContain(">Total excl. VAT<");
    expect(html).not.toContain("Lignes du budget");
  });

  it("formate les montants à la britannique", () => {
    const html = renderOpen();
    expect(formatEur("3001.00")).toBe("€3,001.00");
    expect(html).toContain("€3,001.00");
    expect(html).toContain("€1,500.50");
  });

  it("explique le verrou d'un budget déjà facturé, brouillon puis facture émise", () => {
    const draft = renderLocked({ status: "DRAFT", invoiceNumber: null });
    expect(draft).toContain("This project&#x27;s budget is already invoiced.");
    expect(draft).toContain("View draft");
    expect(draft).toContain("Delete this draft to invoice the budget another way.");

    const issued = renderLocked({ status: "ISSUED", invoiceNumber: "F-2026-0007" });
    expect(issued).toContain("View invoice F-2026-0007");
    expect(issued).toContain("Only a credit note on this invoice releases the budget.");
  });

  it("garde le français après restauration de la langue", async () => {
    await i18n.changeLanguage("fr");
    const html = renderOpen();
    expect(html).toContain("Lignes du budget");
    expect(html).toContain("2 lignes");
    expect(html).toContain("PU HT");
  });

  it("garde le pluriel français à zéro, comme avant l'extraction", async () => {
    await i18n.changeLanguage("fr");
    expect(i18n.t("invoice-compose:budget.lines", { count: 0 })).toBe("0 lignes");
    expect(i18n.t("invoice-compose:budget.lines", { count: 1 })).toBe("1 ligne");
    expect(i18n.t("invoice-compose:page.selected", { count: 0 })).toBe("0 éléments sélectionnés");
    expect(i18n.t("invoice-compose:page.draft_created_ignored", { count: 1 })).toBe(
      "Brouillon créé. 1 saisie(s) déjà facturée(s) ailleurs ont été ignorées.",
    );
    await i18n.changeLanguage("en");
    expect(i18n.t("invoice-compose:page.selected", { count: 1 })).toBe("1 item selected");
    expect(i18n.t("invoice-compose:time.chosen", { count: 2 })).toBe("2 time entries selected");
    expect(i18n.t("invoice-compose:deposits.count", { count: 1 })).toBe("1 deposit");
  });
});
