import { Injectable } from "@nestjs/common";
import { forOrg } from "@nolvi/db";
import {
  REFUND_FAILURE_CODES,
  RefundStatus,
  type InvoicePaymentMethod,
  type RefundBlockReason,
  type RefundChannel,
  type RefundDto,
  type RefundEventKind,
  type RefundFailureCode,
  type RefundLookupDto,
} from "@nolvi/shared";
import { isRetryableFailure } from "./refund-state";

// RefundReadService : lecture du remboursement d'un avoir pour le web (RFD-02, D-11, D-12). Le web affiche ce que l'API
// dérive (canRetry, canMarkManual), sans recalcul. Toutes les lectures passent par forOrg(orgId) : un avoir d'une autre
// organisation est introuvable. Aucun identifiant Stripe (remboursement, PaymentIntent) n'est lu ni renvoyé.

// Borne de l'historique renvoyé : un remboursement ne renvoie jamais un journal sans fin.
const MAX_EVENTS = 50;

// Statuts à partir desquels l'owner peut clore le remboursement à la main (D-19).
const MARKABLE_STATUSES: readonly RefundStatus[] = [RefundStatus.MANUAL_REQUIRED, RefundStatus.FAILED, RefundStatus.BLOCKED];

// Un code nul reste nul (tâche manuelle D-09, aucun échec) ; seul un code non nul hors liste devient UNKNOWN.
function toFailureCode(value: string | null): RefundFailureCode | null {
  if (value == null) return null;
  return REFUND_FAILURE_CODES.find((code) => code === value) ?? "UNKNOWN";
}

@Injectable()
export class RefundReadService {
  // null : l'avoir n'existe pas dans l'org, ou l'identifiant n'est pas celui d'un avoir (404 côté contrôleur).
  // Sinon { refund } (null pour un avoir sans remboursement, par exemple antérieur à la phase, D-04).
  async lookup(orgId: string, creditNoteId: string): Promise<RefundLookupDto | null> {
    const scoped = forOrg(orgId);
    const creditNote = await scoped.invoice.findFirst({ where: { id: creditNoteId, docType: "CREDIT_NOTE" }, select: { id: true } });
    if (creditNote == null) return null;
    const row = await scoped.refund.findFirst({ where: { creditNoteId } });
    if (row == null) return { refund: null };

    const [events, lastFailure] = await Promise.all([
      scoped.refundEvent.findMany({
        where: { refundId: row.id },
        orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
        take: MAX_EVENTS,
        select: { kind: true, code: true, occurredAt: true },
      }),
      scoped.refundEvent.findFirst({
        where: { refundId: row.id, kind: "FAILED" },
        orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
        select: { occurredAt: true },
      }),
    ]);

    const failureCode = toFailureCode(row.failureCode);
    const refund: RefundDto = {
      id: row.id,
      creditNoteId: row.creditNoteId,
      invoiceId: row.invoiceId,
      status: row.status,
      blockReason: row.blockReason as RefundBlockReason | null,
      channel: row.channel as RefundChannel | null,
      failureCode,
      amountCents: row.amountCents,
      currency: row.currency,
      createdAt: row.createdAt.toISOString(),
      succeededAt: row.succeededAt?.toISOString() ?? null,
      failedAt: lastFailure?.occurredAt.toISOString() ?? null,
      manual:
        row.manualDate != null && row.manualMethod != null
          ? { date: row.manualDate.toISOString().slice(0, 10), method: row.manualMethod as InvoicePaymentMethod, note: row.manualNote }
          : null,
      canRetry: isRetryableFailure(row.status, failureCode),
      canMarkManual: MARKABLE_STATUSES.includes(row.status),
      events: events.map((event) => ({ kind: event.kind as RefundEventKind, code: event.code, occurredAt: event.occurredAt.toISOString() })),
    };
    return { refund };
  }
}
