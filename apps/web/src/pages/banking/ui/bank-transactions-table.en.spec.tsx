import { renderToStaticMarkup } from "react-dom/server";
import { BankMatchKind, BankTransactionStatus, type BankTransactionDto } from "@nolvi/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { BankTransactionsTable } from "./bank-transactions-table";

// Liste des crédits reçus en anglais : aucun texte français ne doit fuir.

const REVIEW: BankTransactionDto = {
  id: "t-review",
  importId: "i1",
  valueDate: "2026-12-01",
  amount: "99.84",
  currency: "EUR",
  label: "TRANSFER BETA",
  payerName: "Beta Ltd",
  status: BankTransactionStatus.SUGGESTED,
  matchKind: BankMatchKind.REVIEW,
  gap: "-0.16",
  invoice: {
    id: "inv-2",
    invoiceNumber: "FA-2026-0002",
    clientName: "Beta Studio",
    ttcTotal: "100.00",
    status: "ISSUED",
    issuedDay: "2026-11-20",
  },
  invoiceSettled: false,
  confirmable: true,
  decidedAt: null,
};

function render(items: BankTransactionDto[], canAct = true, neverImported = false): string {
  return renderToStaticMarkup(
    <BankTransactionsTable
      items={items}
      selection={new Set()}
      canAct={canAct}
      pendingIds={new Set()}
      rowErrors={{}}
      invoiceChoices={[]}
      chosenInvoices={{}}
      neverImported={neverImported}
      onImport={() => undefined}
      onToggle={() => undefined}
      onConfirm={() => undefined}
      onIgnore={() => undefined}
      onChooseInvoice={() => undefined}
      onChooserOpen={() => undefined}
    />,
  );
}

describe("BankTransactionsTable en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("affiche les libellés en anglais", () => {
    const html = render([REVIEW]);

    expect(html).toContain("Value date");
    expect(html).toContain("Payer");
    expect(html).toContain("Proposed invoice");
    expect(html).toContain("To review");
    expect(html).toContain("Confirm");
    expect(html).toContain("Ignore");
    expect(html).toContain("Choose an invoice");
    expect(html).toContain("01/12/2026");
    expect(html).toMatch(/[-\u2212]€0\.16/);
  });

  it("ne laisse fuir aucune valeur française du catalogue", () => {
    const html = render([REVIEW]);

    for (const french of ["Date de valeur", "Payeur", "À vérifier", "Valider", "Ignorer", "Choisir une facture"]) {
      expect(html).not.toContain(french);
    }
  });

  it("affiche l'état vide en anglais", () => {
    expect(render([])).toContain("No transfer to display.");
  });

  it("invite à importer un premier relevé en anglais", () => {
    const html = render([], true, true);

    expect(html).toContain("No statement imported yet");
    expect(html).toContain("Import a bank statement");
    expect(html).not.toContain("No transfer to display.");
  });
});
