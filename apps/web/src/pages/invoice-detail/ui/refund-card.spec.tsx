import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { RefundDto } from "@nolvi/shared";
import { RefundCardView } from "./refund-card";

// Rendu statique (environnement node) de la carte Remboursement (02-UI-SPEC S2). La langue est forcée en fr par
// test-setup.ts. renderToStaticMarkup échappe l'apostrophe en entité HTML.
const esc = (text: string) => text.replaceAll("'", "&#x27;");

const refund = (overrides: Partial<RefundDto> = {}): RefundDto => ({
  id: "rf-1",
  creditNoteId: "cn-1",
  invoiceId: "inv-1",
  status: "SUCCEEDED",
  blockReason: null,
  channel: "CARD",
  failureCode: null,
  amountCents: 12000,
  currency: "eur",
  createdAt: "2026-12-01T10:00:00.000Z",
  succeededAt: "2026-12-02T10:00:00.000Z",
  failedAt: null,
  manual: null,
  canRetry: false,
  canMarkManual: false,
  events: [],
  ...overrides,
});

function render(dto: RefundDto): string {
  return renderToStaticMarkup(<RefundCardView refund={dto} creditNoteNumber="AV-2026-0001" />);
}

describe("RefundCardView : tracer (RFD-02, RFD-05)", () => {
  it("SUCCEEDED affiche le badge Remboursé, la ligne de réassurance avec le numéro et les faits par carte", () => {
    const html = render(refund());
    expect(html).toContain("Remboursement");
    expect(html).toContain("Remboursé");
    expect(html).toContain(esc("L'avoir AV-2026-0001 reste émis et valide, quel que soit l'état du remboursement."));
    expect(html).toContain("remboursés par carte, demandé le");
  });

  it("le balisage ne contient aucun identifiant Stripe (D-12)", () => {
    const html = render(refund());
    expect(html).not.toMatch(/\bre_/);
    expect(html).not.toMatch(/\bpi_/);
  });

  it("la ligne de réassurance est présente dans chaque statut", () => {
    for (const status of ["QUEUED", "FAILED", "BLOCKED", "MANUAL_REQUIRED", "MANUAL_DONE", "NOT_REQUIRED"] as const) {
      expect(render(refund({ status }))).toContain("reste émis et valide");
    }
  });

  it("SEPA et canal inconnu changent la ligne de faits", () => {
    expect(render(refund({ channel: "SEPA_DEBIT" }))).toContain("par prélèvement SEPA");
    expect(render(refund({ channel: null }))).toContain("à rembourser, demandé le");
  });

  it("la ligne Mise à jour automatique n'apparaît que tant que le statut va changer", () => {
    expect(render(refund({ status: "PENDING" }))).toContain("Mise à jour automatique.");
    expect(render(refund({ status: "SUCCEEDED" }))).not.toContain("Mise à jour automatique.");
  });
});
