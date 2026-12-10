import { Inject, Injectable, Logger } from "@nestjs/common";
import { basePrisma } from "@nolvi/db";
import { STRIPE_CLIENT, type StripeLike, type StripeRefundLike } from "@nolvi/payments";
import { RefundFailureCode, RefundStatus, type RefundEventKind } from "@nolvi/shared";
import { PENDING_RECHECK_MS } from "./refund-backoff";
import { RefundRowsWriter } from "./refund-rows.writer";
import { canTransition, mapStripeRefund } from "./refund-state";

// RefundSyncService : traduit un objet Refund de Stripe en changement d'état de la ligne locale (RFD-02, D-03).
//
// basePrisma revu ici (AGENTS.md : « un nouvel usage du client brut demande une revue ») : la lecture et l'écriture
// tiennent dans UNE transaction non scopée, orgId explicite dans chaque where (il vient toujours de la ligne, jamais de
// Stripe : T-02-14). Le statut cible se dérive TOUJOURS de l'objet Refund, jamais d'un type d'événement (les événements
// arrivent dans le désordre) et toute écriture est gardée par le statut lu (et par le bail quand l'appelant en porte un).
// Aucun appel réseau sous la transaction : le statut du PaymentIntent, utile pour `canceled`, est relu avant.
// Journal : l'identifiant de l'avoir et des statuts bornés seulement (D-12).

// Ligne ciblée. lockedUntil : jeton de bail du dispatch (absent pour le webhook et le relevé, qui n'en portent pas).
export interface RefundRef {
  id: string;
  orgId: string;
  lockedUntil?: Date | null;
}

@Injectable()
export class RefundSyncService {
  private readonly logger = new Logger(RefundSyncService.name);

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(STRIPE_CLIENT) private readonly stripe: StripeLike,
    @Inject(RefundRowsWriter) private readonly writer: RefundRowsWriter,
  ) {}

  // Retourne le statut de la ligne après l'application (inchangé si la transition est refusée ou déjà passée).
  async applyStripeRefund(
    ref: RefundRef,
    refund: StripeRefundLike,
    opts: { paymentIntentId: string; stripeEventId?: string },
  ): Promise<RefundStatus> {
    // `canceled` veut dire deux choses opposées : le PaymentIntent tranche (relu hors transaction).
    const paymentIntentStatus =
      refund.status === "canceled" ? ((await this.stripe.paymentIntents.retrieve(opts.paymentIntentId)).status ?? null) : null;
    const now = new Date();

    return basePrisma.$transaction(async (tx) => {
      const row = await tx.refund.findFirst({
        where: { id: ref.id, orgId: ref.orgId },
        select: { status: true, stripeRefundId: true, creditNoteId: true, failureCode: true },
      });
      if (row == null) throw new Error("Remboursement introuvable pour l'organisation.");
      const previous: RefundStatus = row.status;
      const mapped = mapStripeRefund(refund, { previous, paymentIntentStatus });

      // C1 : un échec ne défait un succès que s'il porte sur le remboursement que la ligne a adopté.
      if (previous === RefundStatus.SUCCEEDED && mapped.status === RefundStatus.FAILED && row.stripeRefundId !== refund.id) {
        this.logger.warn(`Échec d'un autre remboursement ignoré pour l'avoir ${row.creditNoteId}.`);
        return previous;
      }

      // Une ligne FAILED REQUIRES_ACTION garde un code périmé quand Stripe a ensuite abandonné (failed) ou annulé le
      // remboursement : on réécrit le code et on le journalise une fois (code borné, D-12 ; un événement Stripe rejoué est
      // dédoublonné par la clé unique). La règle ne vise QUE ce code, sur le remboursement propre de la ligne : mapStripeRefund
      // ne donne LATE_FAILURE que depuis SUCCEEDED, donc une règle plus large changerait LATE_FAILURE en UNKNOWN sur un
      // refund.failed rejoué, et écraserait les codes posés par l'envoi (RETRIES_EXHAUSTED, ALREADY_REFUNDED, ...).
      if (
        mapped.status === previous &&
        previous === RefundStatus.FAILED &&
        row.failureCode === RefundFailureCode.REQUIRES_ACTION &&
        row.stripeRefundId === refund.id &&
        mapped.failureCode !== row.failureCode
      ) {
        await this.writer.transition(tx, {
          id: ref.id,
          orgId: ref.orgId,
          from: [RefundStatus.FAILED],
          to: RefundStatus.FAILED,
          lockedUntil: ref.lockedUntil,
          data: { failureCode: mapped.failureCode, lastCheckedAt: now },
          event: { kind: RefundStatus.FAILED, code: mapped.failureCode, stripeEventId: opts.stripeEventId },
        });
        return previous;
      }

      if (mapped.status === previous) {
        await tx.refund.updateMany({
          where: { id: ref.id, orgId: ref.orgId, status: previous },
          data: { lastCheckedAt: now, ...(row.stripeRefundId == null ? { stripeRefundId: refund.id } : {}) },
        });
        return previous;
      }

      if (!canTransition(previous, mapped.status)) {
        this.logger.warn(`Transition refusée pour l'avoir ${row.creditNoteId} (${previous} vers ${mapped.status}), ligne conservée.`);
        // Vérifiée malgré le refus : sans cela le relevé la reprendrait à chaque passage.
        await tx.refund.updateMany({ where: { id: ref.id, orgId: ref.orgId, status: previous }, data: { lastCheckedAt: now } });
        return previous;
      }

      const applied = await this.writer.transition(tx, {
        id: ref.id,
        orgId: ref.orgId,
        from: [previous],
        to: mapped.status,
        lockedUntil: ref.lockedUntil,
        data: {
          stripeRefundId: refund.id,
          failureCode: mapped.failureCode,
          ...(mapped.status === RefundStatus.SUCCEEDED ? { succeededAt: now } : {}),
          lockedUntil: null,
          nextAttemptAt: mapped.status === RefundStatus.PENDING ? new Date(now.getTime() + PENDING_RECHECK_MS) : null,
          lastCheckedAt: now,
        },
        // mapStripeRefund ne produit que PENDING, SUCCEEDED, FAILED ou NOT_REQUIRED, quatre natures d'événement de même nom.
        event: { kind: mapped.status as Extract<RefundStatus, RefundEventKind>, code: mapped.failureCode, stripeEventId: opts.stripeEventId },
      });
      return applied ? mapped.status : previous;
    });
  }
}
