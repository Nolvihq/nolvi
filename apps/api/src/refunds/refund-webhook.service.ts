import { Inject, Injectable, Logger } from "@nestjs/common";
import { basePrisma } from "@nolvi/db";
import { STRIPE_CLIENT, type StripeLike, type StripeRefundLike } from "@nolvi/payments";
import { RefundBlockReason, RefundStatus } from "@nolvi/shared";
import { isLiveStripeRefund } from "./refund-state";
import { RefundSyncService } from "./refund-sync.service";

// RefundWebhookService : réaction aux événements Stripe `refund.updated` et `refund.failed` (RFD-02, D-14, C5) et
// `charge.dispute.created` / `charge.dispute.closed` (RFD-03, D-16, D-17).
//
// basePrisma revu ici (AGENTS.md : « un nouvel usage du client brut demande une revue »), même règle que
// InvoicePayService.markInvoicePaidForPaymentIntent : l'organisation n'est pas connue avant la résolution, elle vient donc
// TOUJOURS d'une ligne de la base (Refund.stripeRefundId, sinon Payment.stripePaymentIntentId), jamais des métadonnées ni
// du corps de l'événement. Les lectures sont bornées (une ligne par clé unique, ou au plus CANDIDATE_LIMIT lignes d'un
// seul paiement) ; toute écriture passe par RefundSyncService, qui garde chaque changement par le statut lu.
//
// L'événement n'est qu'un DÉCLENCHEUR (les événements arrivent dans le désordre et peuvent être rejoués) : le statut
// appliqué est celui de `refunds.retrieve`, jamais le type ni la charge utile de l'événement. Une erreur de lecture Stripe
// remonte : le contrôleur répond 500 et Stripe relivre l'événement (traitement idempotent, rien n'est écrit avant).
// Journal : l'identifiant de l'avoir seulement, jamais un identifiant ni un message Stripe (D-12).
//
// Litiges (02-07) : l'organisation vient de Payment.stripePaymentIntentId (clé unique), jamais des métadonnées. L'événement
// ne décide de rien : il rend une ligne en attente échue (le prochain pré-vol relit les litiges chez Stripe) ou, sur un
// remboursement déjà parti, ajoute une note DISPUTE_NOTED pour que le propriétaire voie un possible double crédit.

const HANDLED_EVENT_TYPES: ReadonlySet<string> = new Set(["refund.updated", "refund.failed"]);
const DISPUTE_EVENT_TYPES: ReadonlySet<string> = new Set(["charge.dispute.created", "charge.dispute.closed"]);
const STRIPE_REFUND_ID_PREFIX = "re_";
// Un paiement porte au plus quelques avoirs : la borne protège seulement contre une donnée anormale.
const CANDIDATE_LIMIT = 20;

export interface StripeWebhookEvent {
  id: string;
  type: string;
  data: { object: unknown };
}

// Ligne locale ciblée par l'événement, avec de quoi journaliser et retrouver le PaymentIntent.
interface TargetRow {
  id: string;
  orgId: string;
  creditNoteId: string;
}

@Injectable()
export class RefundWebhookService {
  private readonly logger = new Logger(RefundWebhookService.name);

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(STRIPE_CLIENT) private readonly stripe: StripeLike,
    @Inject(RefundSyncService) private readonly sync: RefundSyncService,
  ) {}

  async onRefundEvent(event: StripeWebhookEvent): Promise<void> {
    if (!HANDLED_EVENT_TYPES.has(event.type)) return;
    const { refundId, paymentIntentId } = this.readTrigger(event.data.object);
    if (refundId == null) return;

    const known = await basePrisma.refund.findUnique({
      where: { stripeRefundId: refundId },
      select: { id: true, orgId: true, creditNoteId: true, payment: { select: { stripePaymentIntentId: true } } },
    });
    if (known != null) {
      await this.applyRetrieved(known, refundId, known.payment?.stripePaymentIntentId ?? paymentIntentId, event.id);
      return;
    }
    if (paymentIntentId == null) return;
    await this.adoptByPaymentIntent(refundId, paymentIntentId, event.id);
  }

  // Un litige s'ouvre ou se ferme : la ligne en attente est rendue échue, une ligne déjà envoyée reçoit une note.
  // Les erreurs remontent (500) : Stripe relivre l'événement, les deux écritures sont idempotentes.
  async onDisputeEvent(event: StripeWebhookEvent): Promise<void> {
    if (!DISPUTE_EVENT_TYPES.has(event.type)) return;
    const paymentIntentId = this.readDisputeIntent(event.data.object);
    if (paymentIntentId == null) return;
    const payment = await basePrisma.payment.findUnique({
      where: { stripePaymentIntentId: paymentIntentId },
      select: { id: true, orgId: true },
    });
    if (payment == null) return;
    const rows = await basePrisma.refund.findMany({
      where: { orgId: payment.orgId, paymentId: payment.id },
      select: { id: true, status: true, stripeRefundId: true },
      orderBy: { createdAt: "asc" },
      take: CANDIDATE_LIMIT,
    });
    for (const row of rows) {
      if (row.status === RefundStatus.SUCCEEDED || row.status === RefundStatus.PENDING) {
        // Remboursement déjà parti : seule une ouverture de litige est notée (une clôture ne change rien à l'argent versé).
        if (event.type === "charge.dispute.created") await this.noteDispute(payment.orgId, row.id, event.id);
        continue;
      }
      await this.wakeRow(payment.orgId, row.id);
    }
  }

  // Rend échue une ligne qui attend un envoi : en file, bloquée (sauf DISPUTE_LOST, que rien ne rouvre seul) ou en cours
  // d'envoi sans remboursement Stripe connu. Gardé par l'organisation et les statuts lus ; une ligne partie entre-temps
  // n'est pas touchée. Le cron d'envoi la reprend dans la minute et refait le pré-vol.
  private async wakeRow(orgId: string, refundId: string): Promise<void> {
    await basePrisma.refund.updateMany({
      where: {
        id: refundId,
        orgId,
        OR: [
          { status: RefundStatus.QUEUED },
          { status: RefundStatus.BLOCKED, OR: [{ blockReason: null }, { blockReason: { not: RefundBlockReason.DISPUTE_LOST } }] },
          { status: RefundStatus.SUBMITTING, stripeRefundId: null },
        ],
      },
      data: { nextAttemptAt: new Date() },
    });
  }

  // Note de litige sur un remboursement déjà parti ; un événement rejoué n'ajoute rien (unique refundId + stripeEventId).
  private async noteDispute(orgId: string, refundId: string, stripeEventId: string): Promise<void> {
    await basePrisma.refundEvent.createMany({
      data: [{ orgId, refundId, kind: "DISPUTE_NOTED", stripeEventId }],
      skipDuplicates: true,
    });
  }

  // Lecture défensive de la charge utile d'un litige : le seul champ lu est le PaymentIntent (chaîne ou objet).
  private readDisputeIntent(object: unknown): string | null {
    if (object == null || typeof object !== "object") return null;
    const pi = (object as { payment_intent?: unknown }).payment_intent;
    const intent = typeof pi === "string" ? pi : pi != null && typeof pi === "object" ? (pi as { id?: unknown }).id : null;
    return typeof intent === "string" && intent.length > 0 ? intent : null;
  }

  // Lecture défensive de la charge utile : seuls l'identifiant du remboursement et celui du PaymentIntent servent à
  // retrouver la ligne, tout autre champ est ignoré.
  private readTrigger(object: unknown): { refundId: string | null; paymentIntentId: string | null } {
    if (object == null || typeof object !== "object") return { refundId: null, paymentIntentId: null };
    const { id, payment_intent: pi } = object as { id?: unknown; payment_intent?: unknown };
    const refundId = typeof id === "string" && id.startsWith(STRIPE_REFUND_ID_PREFIX) ? id : null;
    const intent = typeof pi === "string" ? pi : pi != null && typeof pi === "object" ? (pi as { id?: unknown }).id : null;
    return { refundId, paymentIntentId: typeof intent === "string" && intent.length > 0 ? intent : null };
  }

  // Ligne déjà liée à ce remboursement : relire Stripe puis appliquer.
  private async applyRetrieved(row: TargetRow, refundId: string, paymentIntentId: string | null, stripeEventId: string): Promise<void> {
    const refund = await this.stripe.refunds.retrieve(refundId);
    const intent = paymentIntentId ?? this.intentOf(refund);
    if (intent == null) {
      this.logger.warn(`Événement de remboursement ignoré pour l'avoir ${row.creditNoteId} : paiement introuvable.`);
      return;
    }
    await this.sync.applyStripeRefund({ id: row.id, orgId: row.orgId }, refund, { paymentIntentId: intent, stripeEventId });
  }

  // Ligne pas encore liée (plantage après l'envoi) : le PaymentIntent désigne le paiement, donc l'organisation. Les métadonnées
  // ne font que recouper une ligne de CE paiement (D-13) ; un remboursement échoué ou annulé n'est jamais adopté (C1).
  private async adoptByPaymentIntent(refundId: string, paymentIntentId: string, stripeEventId: string): Promise<void> {
    const payment = await basePrisma.payment.findUnique({
      where: { stripePaymentIntentId: paymentIntentId },
      select: { id: true, orgId: true },
    });
    if (payment == null) return;
    const candidates = await basePrisma.refund.findMany({
      where: { orgId: payment.orgId, paymentId: payment.id, stripeRefundId: null },
      select: { id: true, orgId: true, creditNoteId: true },
      orderBy: { createdAt: "asc" },
      take: CANDIDATE_LIMIT,
    });
    if (candidates.length === 0) return;

    const refund = await this.stripe.refunds.retrieve(refundId);
    const row = candidates.find((candidate) => candidate.id === refund.metadata?.refundId);
    if (row == null || !isLiveStripeRefund(refund)) return;
    await this.sync.applyStripeRefund({ id: row.id, orgId: row.orgId }, refund, { paymentIntentId, stripeEventId });
  }

  private intentOf(refund: StripeRefundLike): string | null {
    const pi = refund.payment_intent;
    if (typeof pi === "string") return pi;
    return pi?.id ?? null;
  }
}
