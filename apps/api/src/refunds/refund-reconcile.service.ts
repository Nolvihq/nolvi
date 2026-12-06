import { Inject, Injectable, Logger } from "@nestjs/common";
import { basePrisma, forOrg } from "@nolvi/db";
import { STRIPE_CLIENT, type StripeLike } from "@nolvi/payments";
import { RefundFailureCode, RefundStatus } from "@nolvi/shared";
import { LATE_FAILURE_WINDOW_MS, PENDING_RECHECK_MS, SUCCEEDED_RECHECK_MS } from "./refund-backoff";
import { boundedStripeCode } from "./refund-errors";
import { RefundSyncService } from "./refund-sync.service";

// RefundReconcileService : relevé périodique des remboursements dont l'état peut encore changer (RFD-02, D-15, C1).
//
// basePrisma revu ici (AGENTS.md : « un nouvel usage du client brut demande une revue ») : UNE lecture inter-organisations
// BORNÉE (RECONCILE_BATCH lignes, colonnes d'identification seulement) pour savoir quelles lignes relire. Ensuite chaque
// ligne est traitée avec son orgId explicite : le paiement se lit par forOrg et l'écriture passe par RefundSyncService,
// gardée par le statut lu. Le relevé ne balaie QUE les lignes Refund : il ne lit jamais un avoir et ne crée jamais de
// ligne (D-04), donc un avoir antérieur à la phase n'est jamais remboursé par ce chemin.
//
// Sans STRIPE_WEBHOOK_SECRET c'est le seul signal d'état ; avec lui, il rattrape un événement perdu et le retour bancaire
// tardif d'un débit SEPA (C1). Il relit aussi les lignes FAILED REQUIRES_ACTION (IN-04) : la ligne quitte la sélection dès que
// RefundSyncService a rafraîchi son code ou qu'elle change de statut. Journal : l'identifiant de l'avoir et un code borné seulement (D-12).

// Lignes relues par passage : les plus anciennement vérifiées d'abord, les jamais vérifiées en tête.
const RECONCILE_BATCH = 50;

@Injectable()
export class RefundReconcileService {
  private readonly logger = new Logger(RefundReconcileService.name);

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(STRIPE_CLIENT) private readonly stripe: StripeLike,
    @Inject(RefundSyncService) private readonly sync: RefundSyncService,
  ) {}

  // Retourne le nombre de lignes relues avec succès. Une erreur sur une ligne est journalisée et n'arrête pas les autres.
  async reconcile(now: Date): Promise<number> {
    const pendingBefore = new Date(now.getTime() - PENDING_RECHECK_MS);
    const succeededBefore = new Date(now.getTime() - SUCCEEDED_RECHECK_MS);
    const lateFailureSince = new Date(now.getTime() - LATE_FAILURE_WINDOW_MS);
    const due = await basePrisma.refund.findMany({
      where: {
        stripeRefundId: { not: null },
        OR: [
          { status: RefundStatus.PENDING, OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: pendingBefore } }] },
          // IN-04 : un remboursement parqué en requires_action que le client termine ou que Stripe abandonne reste détecté,
          // à la cadence de PENDING (D-15). Aucune autre ligne FAILED n'est relue.
          {
            status: RefundStatus.FAILED,
            failureCode: RefundFailureCode.REQUIRES_ACTION,
            OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: pendingBefore } }],
          },
          {
            status: RefundStatus.SUCCEEDED,
            succeededAt: { gt: lateFailureSince },
            OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: succeededBefore } }],
          },
        ],
      },
      select: { id: true, orgId: true, creditNoteId: true, stripeRefundId: true, paymentId: true },
      orderBy: { lastCheckedAt: { sort: "asc", nulls: "first" } },
      take: RECONCILE_BATCH,
    });

    let processed = 0;
    for (const row of due) {
      try {
        if (row.stripeRefundId == null || row.paymentId == null) {
          this.logger.warn(`Relevé du remboursement de l'avoir ${row.creditNoteId} ignoré : paiement ou remboursement Stripe absent.`);
          continue;
        }
        const payment = await forOrg(row.orgId).payment.findFirst({
          where: { id: row.paymentId },
          select: { stripePaymentIntentId: true },
        });
        if (payment == null) {
          this.logger.warn(`Relevé du remboursement de l'avoir ${row.creditNoteId} ignoré : paiement introuvable.`);
          continue;
        }
        const refund = await this.stripe.refunds.retrieve(row.stripeRefundId);
        await this.sync.applyStripeRefund({ id: row.id, orgId: row.orgId }, refund, { paymentIntentId: payment.stripePaymentIntentId });
        processed += 1;
      } catch (error: unknown) {
        this.logger.warn(`Relevé du remboursement de l'avoir ${row.creditNoteId} en échec (${boundedStripeCode(error)}).`);
      }
    }
    return processed;
  }
}
