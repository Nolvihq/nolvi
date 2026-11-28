import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import type { InvoiceLineDto } from "@kessel/shared";
import { i18n } from "@/shared/i18n";
import { ApiError } from "@/shared/api/client";
import { CLIENT_ORGS_KEY } from "@/entities/client-org/api";
import { INVOICES_KEY } from "@/entities/invoice/api";
import { LEGAL_CHECKLIST_ID, legalMissingFromError, type UndeductedDeposits } from "@/entities/invoice/model";
import { ORG_SETTINGS_KEY } from "@/entities/legal/api";
import {
  DepositPendingAlert,
  DepositRateFallbackNote,
  PublicBuyerIssueNote,
  UndeductedDepositsAlert,
  focusLegalChecklist,
  invalidateAfterLegalRefusal,
} from "./issue-invoice-dialog";

// Rendu HTML statique : états des blocs du dialogue d'émission. Les interactions (clic, PATCH en échec) sont
// jouées dans un vrai navigateur par l'UAT 03-4.

const INVOICE_ENTRY = {
  ref: { kind: "INVOICE", id: "inv-1" },
  invoiceNumber: "FA-2026-0007",
  collectedAt: "2026-03-15T12:00:00.000Z",
} as const;
const PAYMENT_ENTRY = {
  ref: { kind: "PAYMENT", id: "pay-1" },
  invoiceNumber: null,
  collectedAt: "2026-03-16T12:00:00.000Z",
} as const;

function undeductedOf(...entries: UndeductedDeposits["entries"]): UndeductedDeposits {
  return { entries, depositRefs: entries.map((entry) => entry.ref) };
}

function renderUndeducted(undeducted: UndeductedDeposits, state: { isDeducting: boolean; disabled: boolean }): string {
  return renderToStaticMarkup(<UndeductedDepositsAlert undeducted={undeducted} onDeduct={() => undefined} {...state} />);
}

function renderPending(isBalance: boolean): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <DepositPendingAlert depositInvoiceId="dep-42" isBalance={isBalance} onNavigate={() => undefined} />
    </MemoryRouter>,
  );
}

describe("UndeductedDepositsAlert", () => {
  it("affiche le pluriel, les deux libellés et un bouton actif pour deux acomptes", () => {
    const html = renderUndeducted(undeductedOf(INVOICE_ENTRY, PAYMENT_ENTRY), { isDeducting: false, disabled: false });

    expect(html).toContain('role="alert"');
    expect(html).toContain("2 acomptes du projet ne sont pas déduits de ce solde.");
    expect(html).toContain("Le client les a déjà payés : déduisez-les de ce solde avant d&#x27;émettre.");
    expect(html).toContain("Acompte FA-2026-0007 · 15/03/2026");
    expect(html).toContain("Acompte encaissé le 16/03/2026 (sans facture)");
    expect(html).toContain("Déduire de cette facture");
    expect(html).not.toMatch(/<button[^>]*\sdisabled=""/);
  });

  it("affiche le singulier et désactive le bouton « Déduction… » pendant l'appel", () => {
    const html = renderUndeducted(undeductedOf(INVOICE_ENTRY), { isDeducting: true, disabled: true });

    expect(html).toContain("Un acompte du projet n&#x27;est pas déduit de ce solde.");
    expect(html).toContain("Le client l&#x27;a déjà payé : déduisez-le de ce solde avant d&#x27;émettre.");
    expect(html).toContain("Déduction…");
    expect(html).not.toContain("Déduire de cette facture");
    expect(html).toMatch(/<button[^>]*\sdisabled=""/);
    expect(html).toContain('aria-busy="true"');
  });

  it("échappe un numéro de facture piégé et laisse les libellés longs passer à la ligne", () => {
    const trapped = { ...INVOICE_ENTRY, invoiceNumber: "<b>x</b>" };

    const html = renderUndeducted(undeductedOf(trapped), { isDeducting: false, disabled: false });

    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).not.toContain("<b>x</b>");
    expect(html).toMatch(/<li[^>]*class="[^"]*break-words/);
  });
});

describe("DepositPendingAlert", () => {
  it("facture de temps ou libre : demande d'émettre l'acompte puis celle-ci, sans la phrase du solde", () => {
    const html = renderPending(false);

    expect(html).toContain("Émettez d&#x27;abord la facture d&#x27;acompte, puis émettez celle-ci.");
    expect(html).not.toContain("Vous la déduirez ensuite");
    expect(html).toContain('href="/invoices/dep-42"');
  });

  it("solde : demande d'émettre l'acompte puis de le déduire de ce solde", () => {
    const html = renderPending(true);

    expect(html).toContain(
      "Émettez d&#x27;abord la facture d&#x27;acompte. Vous la déduirez ensuite de ce solde avant de l&#x27;émettre.",
    );
    expect(html).not.toContain("puis émettez celle-ci");
    expect(html).toContain('href="/invoices/dep-42"');
  });
});

describe("DepositRateFallbackNote", () => {
  const line = (sourceType: InvoiceLineDto["sourceType"], vatRate: string) => ({ sourceType, vatRate });

  it("signale le taux de 20 % appliqué en bloc de statut ambre", () => {
    const html = renderToStaticMarkup(<DepositRateFallbackNote lines={[line("DEPOSIT", "0.2000")]} />);

    expect(html).toContain('role="status"');
    expect(html).toContain("border-amber-300");
    expect(html).toContain("Taux de TVA à vérifier.");
    expect(html).toContain("au taux de 20 %");
    expect(html).toContain("Le budget du projet est illisible");
  });

  it("formate un taux décimal avec une virgule", () => {
    const html = renderToStaticMarkup(<DepositRateFallbackNote lines={[line("DEPOSIT", "0.0550")]} />);

    expect(html).toContain("au taux de 5,5 %");
  });

  it("joint les taux distincts des lignes d'acompte et ignore les autres lignes", () => {
    const lines = [line("DEPOSIT", "0.2"), line("DEPOSIT", "0.2"), line("DEPOSIT", "0.1"), line("TIME", "0.055")];

    const html = renderToStaticMarkup(<DepositRateFallbackNote lines={lines} />);

    expect(html).toContain("au taux de 20 % et 10 %");
    expect(html).not.toContain("5,5");
  });

  it("taux corrigé (03 IN-07) : dit la date et le taux de la correction, sans « budget illisible »", () => {
    const html = renderToStaticMarkup(
      <DepositRateFallbackNote lines={[line("DEPOSIT", "0.1")]} rateCorrectedAt="2026-11-20T10:00:00.000Z" />,
    );

    expect(html).toContain('role="status"');
    expect(html).toContain("border-slate-300");
    expect(html).not.toContain("border-amber-300");
    expect(html).toContain("Taux de TVA corrigé.");
    expect(html).toContain("Taux corrigé le 20/11/2026 : 10 %.");
    expect(html).not.toContain("Le budget du projet est illisible");
    expect(html).not.toContain("Taux de TVA à vérifier.");
  });

  it("WR-05 : une date de correction illisible retombe sur le texte d'origine, pas sur « corrigé le — »", () => {
    const html = renderToStaticMarkup(
      <DepositRateFallbackNote lines={[line("DEPOSIT", "0.1")]} rateCorrectedAt="pas-une-date" />,
    );

    expect(html).toContain("Taux de TVA à vérifier.");
    expect(html).toContain("border-amber-300");
    expect(html).not.toContain("Taux corrigé le");
    expect(html).not.toContain("—");
  });

  it("sans rateCorrectedAt (null ou absent) : le titre et le corps d'origine restent", () => {
    const absent = renderToStaticMarkup(<DepositRateFallbackNote lines={[line("DEPOSIT", "0.2")]} />);
    const nul = renderToStaticMarkup(<DepositRateFallbackNote lines={[line("DEPOSIT", "0.2")]} rateCorrectedAt={null} />);

    for (const html of [absent, nul]) {
      expect(html).toContain("Taux de TVA à vérifier.");
      expect(html).toContain("Le budget du projet est illisible");
      expect(html).not.toContain("Taux corrigé le");
    }
  });
});

describe("PublicBuyerIssueNote (D-14)", () => {
  it("mode manual : un paragraphe de rappel, sans bouton", () => {
    const html = renderToStaticMarkup(<PublicBuyerIssueNote mode="manual" />);

    expect(html).toContain(
      "Ce client est une entité publique : après l&#x27;émission, vous devrez déposer la facture vous-même sur Chorus Pro.",
    );
    expect(html).toContain("text-sm");
    expect(html).not.toContain("<button");
  });

  it.each([["via_pa" as const], [null], [undefined]])("mode %s : aucune note", (mode) => {
    expect(renderToStaticMarkup(<PublicBuyerIssueNote mode={mode} />)).toBe("");
  });
});

describe("refus d'émission du serveur (D-06, T-07-52)", () => {
  it("le texte du toast est celui de l'UI-SPEC S1", () => {
    expect(i18n.t("invoice-issue:issue.toast.legal_missing")).toBe(
      "Informations manquantes ou invalides. Corrigez-les puis réessayez.",
    );
  });

  it("un 400 LEGAL_IDENTITY_INCOMPLETE porte la liste serveur avec kind et group", () => {
    const error = new ApiError(400, {
      code: "LEGAL_IDENTITY_INCOMPLETE",
      missing: [{ scope: "invoice", field: "dueDate", kind: "invalid", group: "transmission" }],
    });

    expect(legalMissingFromError(error)).toEqual([
      { scope: "invoice", field: "dueDate", kind: "invalid", group: "transmission" },
    ]);
  });

  it("invalide la facture, l'identité vendeur et les clients", () => {
    const queryClient = new QueryClient();
    const spy = vi.spyOn(queryClient, "invalidateQueries");

    invalidateAfterLegalRefusal(queryClient);

    const keys = spy.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toEqual([INVOICES_KEY, ORG_SETTINGS_KEY, CLIENT_ORGS_KEY]);
  });

  it("donne le focus au titre de la checklist et le fait défiler", () => {
    const heading = { focus: vi.fn(), scrollIntoView: vi.fn() };
    const getElementById = vi.fn(() => heading as unknown as HTMLElement);

    focusLegalChecklist({ getElementById });

    expect(getElementById).toHaveBeenCalledWith(LEGAL_CHECKLIST_ID);
    expect(heading.focus).toHaveBeenCalledTimes(1);
    expect(heading.scrollIntoView).toHaveBeenCalledWith({ block: "center" });
  });

  it("ne plante pas quand la checklist n'est pas affichée", () => {
    expect(() => focusLegalChecklist({ getElementById: () => null })).not.toThrow();
  });
});
