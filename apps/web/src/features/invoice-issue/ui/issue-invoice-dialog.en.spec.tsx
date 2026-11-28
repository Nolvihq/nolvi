import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InvoiceLineDto } from "@kessel/shared";
import { i18n } from "@/shared/i18n";
import {
  DepositPendingAlert,
  DepositRateFallbackNote,
  IssueInvoiceDialog,
  UndeductedDepositsAlert,
} from "./issue-invoice-dialog";

// Le portail Radix ne rend rien côté serveur : on le remplace par des conteneurs transparents pour lire le
// contenu du dialogue. Les hooks de mutation sont simulés, aucun appel réseau n'est possible en node.
vi.mock("@/shared/ui/alert-dialog", () => {
  const Passthrough = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    AlertDialog: Passthrough,
    AlertDialogContent: Passthrough,
    AlertDialogHeader: Passthrough,
    AlertDialogFooter: Passthrough,
    AlertDialogTitle: Passthrough,
    AlertDialogDescription: Passthrough,
    AlertDialogAction: Passthrough,
    AlertDialogCancel: Passthrough,
  };
});

vi.mock("@/entities/invoice/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/entities/invoice/api")>()),
  useIssueInvoice: () => ({ mutate: () => undefined, isPending: false }),
  useUpdateInvoice: () => ({ mutate: () => undefined, isPending: false }),
}));

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

afterEach(async () => {
  await i18n.changeLanguage("fr");
});

const FRENCH_ACCENT = /[éèêàçùôî]/;

type DialogInvoice = Parameters<typeof IssueInvoiceDialog>[0]["invoice"];

const PLAIN_INVOICE: DialogInvoice = {
  id: "inv-1",
  clientName: "Acme",
  isDeposit: false,
  docType: "INVOICE",
  lines: [],
  depositSnapshot: null,
};

function renderDialog(invoice: DialogInvoice): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <IssueInvoiceDialog invoice={invoice} open onOpenChange={() => undefined} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("IssueInvoiceDialog en anglais", () => {
  it("affiche le titre, l'avertissement d'irréversibilité et les boutons en anglais avec le verbe issue", () => {
    const html = renderDialog(PLAIN_INVOICE);

    expect(html).toContain("Issue this invoice?");
    expect(html).toContain(
      "A final number will be assigned and the invoice can no longer be edited. The only possible correction will be a credit note.",
    );
    expect(html).toContain("Issue the invoice");
    expect(html).toContain("Do not issue");
    expect(html).not.toMatch(/\bsend\b/i);
  });

  it("une facture d'acompte porte son propre titre et sa note d'émission", () => {
    const html = renderDialog({ ...PLAIN_INVOICE, isDeposit: true });

    expect(html).toContain("Issue this deposit invoice?");
    expect(html).toContain("It will be marked as paid on issue");
  });

  it("ne contient aucune lettre accentuée française", () => {
    expect(renderDialog(PLAIN_INVOICE)).not.toMatch(FRENCH_ACCENT);
    expect(renderDialog({ ...PLAIN_INVOICE, isDeposit: true })).not.toMatch(FRENCH_ACCENT);
  });
});

describe("DepositPendingAlert en anglais", () => {
  const render = (isBalance: boolean) =>
    renderToStaticMarkup(
      <MemoryRouter>
        <DepositPendingAlert depositInvoiceId="dep-42" isBalance={isBalance} onNavigate={() => undefined} />
      </MemoryRouter>,
    );

  it("facture libre : demande d'émettre l'acompte puis celle-ci", () => {
    const html = render(false);

    expect(html).toContain("A project deposit is waiting for its invoice.");
    expect(html).toContain("Issue the deposit invoice first, then issue this one.");
    expect(html).toContain("View the deposit draft");
    expect(html).not.toMatch(FRENCH_ACCENT);
  });

  it("solde : demande d'émettre l'acompte puis de le déduire", () => {
    expect(render(true)).toContain("You will then deduct it from this balance before issuing it.");
  });
});

describe("DepositRateFallbackNote en anglais", () => {
  const line = (sourceType: InvoiceLineDto["sourceType"], vatRate: string) => ({ sourceType, vatRate });

  it("formate les taux avec un point décimal, sans espace avant le signe pour cent, joints par and", () => {
    const html = renderToStaticMarkup(
      <DepositRateFallbackNote lines={[line("DEPOSIT", "0.2"), line("DEPOSIT", "0.055")]} />,
    );

    expect(html).toContain("VAT rate to check.");
    expect(html).toContain("calculated at 20% and 5.5%.");
    expect(html).not.toMatch(FRENCH_ACCENT);
  });

  it("taux corrigé (03 IN-07) : le libellé vient du catalogue anglais, avec la date et le taux", () => {
    const html = renderToStaticMarkup(
      <DepositRateFallbackNote lines={[line("DEPOSIT", "0.055")]} rateCorrectedAt="2026-11-20T10:00:00.000Z" />,
    );

    expect(html).toContain("VAT rate corrected.");
    expect(html).toContain("Rate corrected on 20/11/2026: 5.5%.");
    expect(html).not.toContain("could not be read");
    expect(html).not.toMatch(FRENCH_ACCENT);
  });
});

describe("UndeductedDepositsAlert en anglais", () => {
  it("le bouton de déduction est en anglais, au repos comme pendant l'appel", () => {
    const undeducted = { entries: [], depositRefs: [] };
    const render = (isDeducting: boolean) =>
      renderToStaticMarkup(
        <UndeductedDepositsAlert undeducted={undeducted} isDeducting={isDeducting} disabled={false} onDeduct={() => undefined} />,
      );

    expect(render(false)).toContain("Deduct from this invoice");
    expect(render(true)).toContain("Deducting…");
  });
});
