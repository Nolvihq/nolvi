import { Injectable } from "@nestjs/common";
import type { Prisma } from "@nolvi/db";
import { RefundBlockReason, RefundStatus, type RefundEventKind, type RefundFailureCode } from "@nolvi/shared";
import { randomUUID } from "node:crypto";
import { canTransition } from "./refund-state";

// Intention de remboursement à persister (D-02, D-05 à D-09). QUEUED : un envoi Stripe est attendu. BLOCKED : réservé aux
// plans suivants (le crochet d'avoir n'en crée jamais, C2). MANUAL_REQUIRED : le propriétaire rembourse hors Stripe (D-09).
export interface RefundIntent {
  orgId: string;
  creditNoteId: string;
  invoiceId: string;
  paymentId: string | null;
  status: "QUEUED" | "BLOCKED" | "MANUAL_REQUIRED";
  blockReason: RefundBlockReason | null;
  amountCents: number;
  failureCode: RefundFailureCode | null;
}

// Événement à journaliser avec un changement d'état.
export interface RefundTransitionEvent {
  kind: RefundEventKind;
  code?: string | null;
  stripeEventId?: string | null;
  actorUserId?: string | null;
}

// Écriture d'un changement d'état : la clé de la ligne, les statuts de départ admis, le statut cible et l'événement à
// journaliser (absent pour un nouvel essai silencieux, seuls les compteurs changent ; une liste s'écrit dans l'ordre, ce
// qui sert à RESUMED puis SUBMITTING). lockedUntil, quand il est fourni, est le jeton de bail réclamé : l'écriture n'a
// lieu que si la ligne le porte encore.
export interface RefundTransition {
  id: string;
  orgId: string;
  from: readonly RefundStatus[];
  to: RefundStatus;
  // Unchecked : un changement d'état peut rattacher la ligne à un paiement (paymentId).
  data: Prisma.RefundUpdateManyMutationInput | Prisma.RefundUncheckedUpdateManyInput;
  event?: RefundTransitionEvent | readonly RefundTransitionEvent[];
  lockedUntil?: Date | null;
}

// Paiement encaissé après l'avoir (entrée C).
export interface LatePaymentArgs {
  orgId: string;
  creditNoteId: string;
  invoiceId: string;
  paymentId: string;
  amountCents: number;
}

// RefundRowsWriter : écrit la ligne Refund, son événement CREATED et ses changements d'état.
//
// Il tourne DANS la transaction de l'appelant (transaction non scopée par forOrg) : orgId est explicite dans chaque data,
// aucun appel réseau, aucun journal (le crochet journalise, avec l'identifiant de l'avoir seulement). Il n'importe pas le
// client brut : la transaction lui est passée.
@Injectable()
export class RefundRowsWriter {
  // createMany + skipDuplicates : le rejeu sur le même avoir (unique creditNoteId) n'ajoute rien et ne lève pas, ce qui
  // laisserait sinon la transaction Postgres avortée. Retourne true quand la ligne vient d'être créée.
  async insertIfAbsent(tx: Prisma.TransactionClient, intent: RefundIntent): Promise<boolean> {
    const id = randomUUID();
    const dispatchable = intent.status === "QUEUED" || intent.status === "BLOCKED";
    const { count } = await tx.refund.createMany({
      data: [
        {
          id,
          orgId: intent.orgId,
          creditNoteId: intent.creditNoteId,
          invoiceId: intent.invoiceId,
          paymentId: intent.paymentId,
          status: intent.status,
          blockReason: intent.blockReason,
          amountCents: intent.amountCents,
          failureCode: intent.failureCode,
          nextAttemptAt: dispatchable ? new Date() : null,
        },
      ],
      skipDuplicates: true,
    });
    if (count !== 1) return false;
    await tx.refundEvent.create({
      data: { orgId: intent.orgId, refundId: id, kind: "CREATED", code: intent.status },
    });
    return true;
  }

  // Entrées C (02-07) : un paiement capturé après l'avoir. Appelé dans la transaction de markInvoicePaid, sous le verrou de
  // la facture. Sans ligne : QUEUED. Ligne NOT_REQUIRED sans remboursement Stripe : elle repart en QUEUED avec ce paiement.
  // Ligne BLOCKED PAYMENT_UNSETTLED de ce même paiement : elle devient échue. Toute autre ligne est laissée telle quelle.
  // Retourne true quand un remboursement est maintenant dû.
  async ensureForLatePayment(tx: Prisma.TransactionClient, args: LatePaymentArgs): Promise<boolean> {
    const { orgId, creditNoteId, invoiceId, paymentId, amountCents } = args;
    const row = await tx.refund.findFirst({
      where: { creditNoteId, orgId },
      select: { id: true, status: true, stripeRefundId: true, paymentId: true, blockReason: true },
    });
    if (row == null) {
      return this.insertIfAbsent(tx, { orgId, creditNoteId, invoiceId, paymentId, status: "QUEUED", blockReason: null, amountCents, failureCode: null });
    }
    if (row.status === RefundStatus.NOT_REQUIRED && row.stripeRefundId == null) {
      return this.transition(tx, {
        id: row.id,
        orgId,
        from: [RefundStatus.NOT_REQUIRED],
        to: RefundStatus.QUEUED,
        data: { paymentId, amountCents, blockReason: null, failureCode: null, lockedUntil: null, nextAttemptAt: new Date() },
        event: { kind: "RESUMED" },
      });
    }
    if (row.status === RefundStatus.BLOCKED && row.blockReason === RefundBlockReason.PAYMENT_UNSETTLED && row.paymentId === paymentId) {
      const { count } = await tx.refund.updateMany({
        where: { id: row.id, orgId, status: RefundStatus.BLOCKED, blockReason: RefundBlockReason.PAYMENT_UNSETTLED },
        data: { nextAttemptAt: new Date() },
      });
      return count === 1;
    }
    return false;
  }

  // Changement d'état gardé : updateMany conditionné par l'identifiant, l'organisation, le statut de départ et, quand il
  // est fourni, le bail réclamé. Un travailleur en retard ou une ligne déjà passée ailleurs (marquée à la main, par
  // exemple) n'écrase donc rien : false, et aucun événement. Un départ illégal selon la table d'états est un défaut de
  // programmation, pas une condition d'exécution : il lève.
  async transition(tx: Prisma.TransactionClient, args: RefundTransition): Promise<boolean> {
    const { id, orgId, from, to, data, event, lockedUntil } = args;
    for (const origin of from) {
      if (origin !== to && !canTransition(origin, to)) {
        throw new Error(`Transition de remboursement interdite : ${origin} vers ${to}`);
      }
    }
    const { count } = await tx.refund.updateMany({
      where: { id, orgId, status: { in: [...from] }, ...(lockedUntil !== undefined ? { lockedUntil } : {}) },
      data: { ...data, status: to },
    });
    if (count !== 1) return false;
    if (event == null) return true;
    const events = "kind" in event ? [event] : event;
    const base = Date.now();
    for (const [index, entry] of events.entries()) {
      // Horodatage croissant d'une liste : l'ordre du journal ne dépend pas de la milliseconde d'écriture.
      const occurredAt = events.length > 1 ? new Date(base + index) : undefined;
      const row = { orgId, refundId: id, kind: entry.kind, code: entry.code ?? null, actorUserId: entry.actorUserId ?? null, occurredAt };
      if (entry.stripeEventId != null) {
        // Un événement Stripe rejoué ne fait jamais échouer l'écriture (unique refundId + stripeEventId).
        await tx.refundEvent.createMany({ data: [{ ...row, stripeEventId: entry.stripeEventId }], skipDuplicates: true });
      } else {
        await tx.refundEvent.create({ data: row });
      }
    }
    return true;
  }
}
