import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { RefundDto } from "@nolvi/shared";
import { RefundCardView, type RefundCardViewProps } from "./refund-card";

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

const noop = () => undefined;

function render(dto: RefundDto, overrides: Partial<RefundCardViewProps> = {}): string {
  return renderToStaticMarkup(
    <RefundCardView
      refund={dto}
      creditNoteNumber="AV-2026-0001"
      isOwner
      onRetry={noop}
      retryPending={false}
      onMarkManual={noop}
      {...overrides}
    />,
  );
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

const RETRY = "Réessayer le remboursement";
const MARK = "Marquer comme remboursé hors Stripe";
const OWNER_ONLY = "Seul le propriétaire peut agir sur ce remboursement.";

describe("RefundCardView : panneaux et actions (S2)", () => {
  it("membre : aucun bouton, la ligne propriétaire seul", () => {
    const html = render(refund({ status: "FAILED", canRetry: true, canMarkManual: true }), { isOwner: false });
    expect(html).not.toContain("<button");
    expect(html).toContain(OWNER_ONLY);
    expect(html).toContain("Le remboursement a échoué.");
  });

  it("owner FAILED avec canRetry : les deux boutons", () => {
    const html = render(refund({ status: "FAILED", canRetry: true, canMarkManual: true }));
    expect(html).toContain(RETRY);
    expect(html).toContain(MARK);
    expect(html).not.toContain(OWNER_ONLY);
  });

  it("owner BLOCKED : seulement Marquer, jamais Réessayer", () => {
    const html = render(refund({ status: "BLOCKED", blockReason: "DISPUTE_OPEN", canMarkManual: true }));
    expect(html).not.toContain(RETRY);
    expect(html).toContain(MARK);
  });

  it("owner QUEUED : la ligne d'attente et aucun bouton", () => {
    const html = render(refund({ status: "QUEUED" }));
    expect(html).toContain("Une action sera possible si le remboursement échoue.");
    expect(html).not.toContain("<button");
  });

  it("le panneau d'échec porte role=alert au premier rendu, blocage et à-faire role=status", () => {
    expect(render(refund({ status: "FAILED" }))).toContain('role="alert"');
    expect(render(refund({ status: "BLOCKED", blockReason: "PAYMENT_UNSETTLED" }))).toContain('role="status"');
    expect(render(refund({ status: "MANUAL_REQUIRED" }))).toContain('role="status"');
    expect(render(refund({ status: "SUCCEEDED" }))).not.toContain('role="alert"');
  });

  it("relance en cours : aria-busy et spinner qui respecte la réduction de mouvement", () => {
    const html = render(refund({ status: "FAILED", canRetry: true }), { retryPending: true });
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("motion-reduce:animate-none");
  });

  it("échec tardif SEPA : le texte porte la date d'échec", () => {
    const html = render(
      refund({ status: "FAILED", failureCode: "LATE_FAILURE", channel: "SEPA_DEBIT", failedAt: "2026-12-05T09:00:00.000Z" }),
    );
    expect(html).toContain("puis la banque l&#x27;a rejeté le 05/12/2026");
  });

  it("échec tardif hors SEPA : formulation générique", () => {
    const html = render(refund({ status: "FAILED", failureCode: "LATE_FAILURE", channel: "CARD", failedAt: "2026-12-05T09:00:00.000Z" }));
    expect(html).toContain("puis il a échoué le 05/12/2026");
  });

  it("MANUAL_REQUIRED UNKNOWN : texte de dernier recours, jamais « réglée hors Stripe »", () => {
    const html = render(refund({ status: "MANUAL_REQUIRED", failureCode: "UNKNOWN", canMarkManual: true }));
    expect(html).toContain("n&#x27;a pas pu préparer le remboursement automatique");
    expect(html).not.toContain("réglée hors Stripe");
    expect(html).toContain(MARK);
  });

  it("BLOCKED : un texte par motif, DISPUTE_LOST compris, jamais un texte d'échec (RFD-03)", () => {
    expect(render(refund({ status: "BLOCKED", blockReason: "DISPUTE_OPEN" }))).toContain("a ouvert un litige");
    expect(render(refund({ status: "BLOCKED", blockReason: "DISPUTE_LOST" }))).toContain("Le litige est perdu");
    const unsettled = render(refund({ status: "BLOCKED", blockReason: "PAYMENT_UNSETTLED" }));
    expect(unsettled).toContain("pas encore réglé");
    expect(unsettled).not.toContain("a échoué");
  });

  it("SUCCEEDED : montant et date de réussite", () => {
    const html = render(refund({ status: "SUCCEEDED", succeededAt: "2026-12-02T10:00:00.000Z" }));
    expect(html).toMatch(/120,00.{1,3}€ remboursés au client le 02\/12\/2026\./);
  });

  it("SEPA en cours : la phrase SEPA s'ajoute au texte en cours", () => {
    const html = render(refund({ status: "PENDING", channel: "SEPA_DEBIT" }));
    expect(html).toContain("Le remboursement est en cours.");
    expect(html).toContain("plusieurs jours");
  });

  it("MANUAL_DONE : date, moyen et note en texte brut avec retour à la ligne", () => {
    const html = render(
      refund({
        status: "MANUAL_DONE",
        manual: { date: "2026-12-04", method: "TRANSFER", note: "<script>alert(1)</script> remboursé" },
      }),
    );
    expect(html).toContain("Remboursé hors Stripe le 04/12/2026 (Virement).");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; remboursé");
    expect(html).not.toContain("<script>");
    expect(html).toContain("break-words");
  });

  it("NOT_REQUIRED : texte neutre, aucun bouton", () => {
    const html = render(refund({ status: "NOT_REQUIRED" }));
    expect(html).toContain("n&#x27;a jamais été encaissé");
    expect(html).not.toContain("<button");
  });

  it("aucun paragraphe n'associe un mot d'échec à l'avoir (RFD-05)", () => {
    const statuses = ["QUEUED", "BLOCKED", "FAILED", "MANUAL_REQUIRED", "MANUAL_DONE", "NOT_REQUIRED", "SUCCEEDED"] as const;
    for (const status of statuses) {
      const paragraphs = render(refund({ status, failureCode: "UNKNOWN", manual: null })).match(/<p[^>]*>.*?<\/p>/g) ?? [];
      for (const p of paragraphs) {
        expect(p, p).not.toMatch(/avoir.*(échec|échoué)|(échec|échoué).*avoir/i);
      }
    }
  });
});

const event = (kind: RefundDto["events"][number]["kind"], day: number): RefundDto["events"][number] => ({
  kind,
  code: null,
  occurredAt: `2026-12-${String(day).padStart(2, "0")}T10:00:00.000Z`,
});

describe("RefundCardView : historique (S2, D-12)", () => {
  it("7 événements : 5 éléments, le bouton d'extension fermé avec le bon nombre et son aria-controls", () => {
    const events = [
      event("SUCCEEDED", 7),
      event("FAILED", 6),
      event("RETRIED", 5),
      event("FAILED", 4),
      event("SUBMITTED", 3),
      event("RESUMED", 2),
      event("CREATED", 1),
    ];
    const html = render(refund({ events }));
    const list = html.match(/<ol id="([^"]+)"[^>]*>(.*?)<\/ol>/);
    expect(list).not.toBeNull();
    expect((list?.[2].match(/<li/g) ?? []).length).toBe(5);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain(`aria-controls="${list?.[1]}"`);
    expect(html).toContain("Afficher les 2 événements précédents");
  });

  it("5 événements : pas de bouton d'extension", () => {
    const events = [event("FAILED", 5), event("RETRIED", 4), event("FAILED", 3), event("SUBMITTED", 2), event("CREATED", 1)];
    expect(render(refund({ events }))).not.toContain("aria-expanded");
  });

  it("une seule entrée CREATED : aucun historique", () => {
    const html = render(refund({ events: [event("CREATED", 1)] }));
    expect(html).not.toContain("Historique");
    expect(html).not.toContain("<ol");
  });

  it("libellé fixe et date, jamais un code ni un message", () => {
    const html = render(
      refund({ events: [{ kind: "FAILED", code: "card_declined: message Stripe", occurredAt: "2026-12-05T09:00:00.000Z" }, event("CREATED", 1)] }),
    );
    expect(html).toContain("Historique");
    expect(html).toContain("Remboursement en échec");
    expect(html).toContain('dateTime="2026-12-05T09:00:00.000Z"');
    expect(html).not.toContain("card_declined");
  });
});
