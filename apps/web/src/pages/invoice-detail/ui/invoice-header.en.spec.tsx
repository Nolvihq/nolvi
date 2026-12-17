import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { InvoiceDetailDto } from "@nolvi/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { InvoiceMeta } from "./invoice-header";

// Carte méta du détail facture : libellés et textes dérivés dans la langue active.

const NOW = new Date("2026-12-10T10:00:00.000Z");

const INVOICE = {
  id: "inv-1",
  docType: "INVOICE",
  status: "ISSUED",
  isDeposit: false,
  clientOrgId: null,
  clientName: null,
  projectId: null,
  projectTitle: null,
  issuedAt: "2026-11-25T09:00:00.000Z",
  dueDate: "2026-12-05T00:00:00.000Z",
  paidAt: null,
  paymentMethod: null,
  reminderCount: 2,
  lastReminderAt: "2026-12-08T09:00:00.000Z",
  autoEmail: null,
  operationCategory: "GOODS",
  deliveryAddress: null,
  citedBy: [],
  correctedInvoiceId: "inv-0",
  correctedInvoiceNumber: "F-2026-0001",
  creditNoteId: null,
  creditNoteNumber: null,
  netToPayTtc: "100.00",
  ttcTotal: "100.00",
  collectedAmountTtc: null,
  depositsDeducted: [],
  lines: [],
  bank: { statementUpTo: null, transferPending: false, statementBeforeDueDate: false },
} as unknown as InvoiceDetailDto;

function render(invoice: InvoiceDetailDto = INVOICE): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <InvoiceMeta invoice={invoice} now={NOW} />
    </MemoryRouter>,
  );
}

describe("InvoiceMeta en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("affiche les libellés et les textes dérivés en anglais", () => {
    const html = render();

    expect(html).toContain("Client");
    expect(html).toContain("Project");
    expect(html).toContain("Issue date");
    expect(html).toContain("Due date");
    expect(html).toContain("No client");
    expect(html).toContain("Category");
    expect(html).toContain("Delivery of goods");
    expect(html).toContain("5 days overdue");
    expect(html).toContain("2 reminders · last on 08/12/2026");
    expect(html).toContain("Original invoice:");
    expect(html).not.toContain("Échéance");
    expect(html).not.toContain("relance");
  });

  it("revient au français après restauration de la langue", async () => {
    await i18n.changeLanguage("fr");
    const html = render();

    expect(html).toContain("Date d&#x27;émission");
    expect(html).toContain("Échéance");
    expect(html).toContain("Aucun client");
    expect(html).toContain("Livraison de biens");
    expect(html).toContain("5 jours de retard");
    expect(html).toContain("2 relances · dernière le 08/12/2026");
    expect(html).toContain("Facture d&#x27;origine :");
  });
});

describe("InvoiceMeta, fraîcheur du relevé bancaire (BANK-05)", () => {
  const withStatement = {
    ...INVOICE,
    bank: { statementUpTo: "2026-11-30", transferPending: false, statementBeforeDueDate: true },
  } as unknown as InvoiceDetailDto;

  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("facture émise : la ligne de fraîcheur est en anglais avec la date du relevé", () => {
    const html = render(withStatement);

    expect(html).toContain("Bank statement taken into account up to 30/11/2026");
    expect(html).not.toContain("Relevé");
  });

  it("facture payée : la ligne de fraîcheur reste affichée", () => {
    const html = render({ ...withStatement, status: "PAID", paidAt: "2026-12-01T09:00:00.000Z" } as unknown as InvoiceDetailDto);

    expect(html).toContain("Bank statement taken into account up to 30/11/2026");
  });

  it("un brouillon n'affiche aucune ligne de fraîcheur", () => {
    const html = render({ ...withStatement, status: "DRAFT", issuedAt: null } as unknown as InvoiceDetailDto);

    expect(html).not.toContain("Bank statement");
    expect(html).not.toContain("No statement imported");
  });
});

describe("InvoiceMeta, références Chorus Pro figées (D-15)", () => {
  const issuedPublic = {
    ...INVOICE,
    commitmentNumber: "EJ-2026-01",
    buyerSnapshot: { name: "Mairie", isPublicEntity: true, serviceCode: "SERV-9" },
  } as unknown as InvoiceDetailDto;

  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("facture émise à un client public : n° d'engagement et code service, valeurs en mono", () => {
    const html = render(issuedPublic);

    expect(html).toContain("Commitment number");
    expect(html).toContain("Service code");
    expect(html).toContain(">EJ-2026-01<");
    expect(html).toContain(">SERV-9<");
    expect(html).toContain("min-w-0 break-all font-mono text-xs");
  });

  it("n'affiche que la référence renseignée", () => {
    const html = render({ ...issuedPublic, commitmentNumber: null } as unknown as InvoiceDetailDto);

    expect(html).not.toContain("Commitment number");
    expect(html).toContain("Service code");
  });

  it("client non public : aucune des deux références, même renseignées", () => {
    const html = render({
      ...issuedPublic,
      buyerSnapshot: { name: "Acme", isPublicEntity: false, serviceCode: "SERV-9" },
    } as unknown as InvoiceDetailDto);

    expect(html).not.toContain("Commitment number");
    expect(html).not.toContain("Service code");
  });

  it("aucune valeur : aucun libellé", () => {
    const html = render({
      ...issuedPublic,
      commitmentNumber: null,
      buyerSnapshot: { isPublicEntity: true },
    } as unknown as InvoiceDetailDto);

    expect(html).not.toContain("Commitment number");
    expect(html).not.toContain("Service code");
  });

  it("un brouillon n'affiche pas les références figées", () => {
    expect(render({ ...issuedPublic, status: "DRAFT", issuedAt: null } as unknown as InvoiceDetailDto)).not.toContain(
      "Commitment number",
    );
  });
});

describe("invoice-detail pluriels français", () => {
  it("accorde le singulier (1) et le pluriel (2) pour days_late, reminders_summary et ignored", () => {
    expect(i18n.t("invoice-detail:header.days_late", { count: 1 })).toBe("1 jour de retard");
    expect(i18n.t("invoice-detail:header.days_late", { count: 2 })).toBe("2 jours de retard");

    expect(
      i18n.t("invoice-detail:header.reminders_summary", { count: 1, date: "08/12/2026" }),
    ).toBe("1 relance · dernière le 08/12/2026");
    expect(
      i18n.t("invoice-detail:header.reminders_summary", { count: 2, date: "08/12/2026" }),
    ).toBe("2 relances · dernière le 08/12/2026");

    expect(i18n.t("invoice-detail:page.ignored", { count: 1 })).toBe(
      "1 saisie sélectionnée était déjà facturée et n'a pas été ajoutée à ce brouillon.",
    );
    expect(i18n.t("invoice-detail:page.ignored", { count: 2 })).toBe(
      "2 saisies sélectionnées étaient déjà facturées et n'ont pas été ajoutées à ce brouillon.",
    );
  });
});
