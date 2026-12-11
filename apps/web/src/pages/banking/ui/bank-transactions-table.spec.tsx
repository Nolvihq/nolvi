import { renderToStaticMarkup } from "react-dom/server";
import { BankMatchKind, BankTransactionStatus, type BankTransactionDto, type BankTransactionInvoiceDto } from "@nolvi/shared";
import { describe, expect, it } from "vitest";
import { BankBatchButton } from "./bank-batch-button";
import { BankTransactionsTable, type BankTransactionsTableProps } from "./bank-transactions-table";

// Liste des crédits reçus : rendu statique en français (sans DOM, les interactions sont couvertes à l'UAT).

const SAFE_INVOICE: BankTransactionInvoiceDto = {
  id: "inv-1",
  invoiceNumber: "FA-2026-0001",
  clientName: "Acme",
  ttcTotal: "120.00",
  status: "ISSUED",
  issuedDay: "2026-11-20",
};

const SAFE: BankTransactionDto = {
  id: "t-safe",
  importId: "i1",
  valueDate: "2026-12-01",
  amount: "120.00",
  currency: "EUR",
  label: "VIR SEPA FA-2026-0001",
  payerName: "Acme SAS",
  status: BankTransactionStatus.SUGGESTED,
  matchKind: BankMatchKind.SAFE,
  gap: null,
  invoice: SAFE_INVOICE,
  invoiceSettled: false,
  confirmable: true,
  decidedAt: null,
};

const REVIEW: BankTransactionDto = {
  ...SAFE,
  id: "t-review",
  amount: "99.84",
  label: "VIR FACTURE BETA",
  payerName: "Beta SARL",
  matchKind: BankMatchKind.REVIEW,
  gap: "-0.16",
  invoice: { ...SAFE_INVOICE, id: "inv-2", invoiceNumber: "FA-2026-0002", clientName: "Beta Studio", ttcTotal: "100.00" },
};

const UNMATCHED: BankTransactionDto = {
  ...SAFE,
  id: "t-none",
  amount: "55.00",
  label: "VIR INCONNU",
  payerName: null,
  status: BankTransactionStatus.UNMATCHED,
  matchKind: null,
  invoice: null,
  confirmable: false,
};

function render(over: Partial<BankTransactionsTableProps> = {}): string {
  const props: BankTransactionsTableProps = {
    items: [SAFE, REVIEW, UNMATCHED],
    selection: new Set([SAFE.id]),
    canAct: true,
    pendingIds: new Set(),
    rowErrors: {},
    invoiceChoices: [],
    chosenInvoices: {},
    neverImported: false,
    onImport: () => undefined,
    onToggle: () => undefined,
    onConfirm: () => undefined,
    onIgnore: () => undefined,
    onChooseInvoice: () => undefined,
    onChooserOpen: () => undefined,
    ...over,
  };
  return renderToStaticMarkup(<BankTransactionsTable {...props} />);
}

describe("BankTransactionsTable en français", () => {
  it("affiche payeur, libellé, factures proposées, écart et statuts", () => {
    const html = render();

    expect(html).toContain("Acme SAS");
    expect(html).toContain("VIR SEPA FA-2026-0001");
    expect(html).toContain("FA-2026-0001");
    expect(html).toContain("FA-2026-0002");
    expect(html).toContain("Beta Studio");
    expect(html).toContain("-0,16");
    expect(html).toContain("Sûre");
    expect(html).toContain("À vérifier");
    expect(html).toContain("Sans correspondance");
    expect(html).toContain("01/12/2026");
  });

  it("pré-coche la seule correspondance sûre", () => {
    const html = render();

    expect(html.match(/type="checkbox"/g)).toHaveLength(1);
    expect(html.match(/checked=""/g)).toHaveLength(1);
  });

  it("propose les actions de l'owner par ligne", () => {
    const html = render();

    expect(html).toContain("Valider");
    expect(html).toContain("Ignorer");
    expect(html).toContain("Choisir une facture");
  });

  it("n'affiche ni action ni case à cocher à un non-owner", () => {
    const html = render({ canAct: false });

    expect(html).not.toContain("<button");
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain("Valider");
    expect(html).not.toContain("Ignorer");
    expect(html).toContain("Acme SAS");
  });

  it("affiche le texte d'une liste vide", () => {
    expect(render({ items: [] })).toContain("Aucun virement à afficher.");
  });

  it("invite à importer un premier relevé quand rien n'a jamais été importé", () => {
    const html = render({ items: [], neverImported: true });

    expect(html).toContain("Aucun relevé importé");
    expect(html).toContain("Importer un relevé");
    expect(html).not.toContain("Aucun virement à afficher.");
  });

  it("n'offre pas l'import à un non-owner au premier usage", () => {
    const html = render({ items: [], neverImported: true, canAct: false });

    expect(html).toContain("Aucun relevé importé");
    expect(html).not.toContain("<button");
  });

  it("garde le message simple quand des relevés existent mais que le filtre est vide", () => {
    const html = render({ items: [], neverImported: false });

    expect(html).toContain("Aucun virement à afficher.");
    expect(html).not.toContain("Aucun relevé importé");
  });

  it("n'offre pas Valider sur un crédit sans correspondance tant qu'aucune facture n'est choisie", () => {
    expect(render({ items: [UNMATCHED] })).not.toContain("Valider");
  });

  it("offre Valider sur un crédit sans correspondance une fois une facture choisie", () => {
    const html = render({ items: [UNMATCHED], chosenInvoices: { "t-none": "inv-9" } });

    expect(html).toContain("Valider");
  });

  it("échappe le nom du payeur et le libellé venus du fichier bancaire", () => {
    const hostile = { ...SAFE, payerName: "<img src=x onerror=alert(1)>", label: "<script>alert(1)</script>" };
    const html = render({ items: [hostile] });

    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;img");
  });
});

describe("actions par crédit", () => {
  it("propose valider et ignorer sur une ligne à vérifier", () => {
    const html = render({ items: [REVIEW] });

    expect(html).toContain("Valider");
    expect(html).toContain("Ignorer");
    expect(html).toContain("Choisir une facture");
  });

  it("propose seulement ignorer et choisir une facture sur un crédit sans correspondance", () => {
    const html = render({ items: [UNMATCHED] });

    expect(html).not.toContain("Valider");
    expect(html).toContain("Ignorer");
    expect(html).toContain("Choisir une facture");
  });

  it("n'offre aucune action sur un crédit déjà validé", () => {
    const html = render({ items: [{ ...SAFE, status: BankTransactionStatus.CONFIRMED, confirmable: false }] });

    expect(html).not.toContain("Ignorer");
    expect(html).not.toContain("Choisir une facture");
  });

  it("affiche le refus du serveur sous la ligne concernée", () => {
    const html = render({ rowErrors: { "t-review": "Facture déjà payée" } });

    expect(html).toContain("Facture déjà payée");
    expect(html).toContain('role="alert"');
  });

  it("désactive les contrôles d'une ligne en cours d'envoi", () => {
    const html = render({ items: [REVIEW], pendingIds: new Set(["t-review"]) });

    expect(html.match(/disabled=""/g)?.length).toBeGreaterThanOrEqual(2);
  });
});

describe("BankBatchButton", () => {
  it("annonce le nombre de correspondances sûres cochées", () => {
    const html = renderToStaticMarkup(<BankBatchButton count={3} pending={false} onClick={() => undefined} />);

    expect(html).toContain("Valider les 3 correspondances sûres");
    expect(html).not.toContain("disabled=\"\"");
  });

  it("est désactivé sans correspondance cochée", () => {
    const html = renderToStaticMarkup(<BankBatchButton count={0} pending={false} onClick={() => undefined} />);

    expect(html).toContain("disabled=\"\"");
  });
});
