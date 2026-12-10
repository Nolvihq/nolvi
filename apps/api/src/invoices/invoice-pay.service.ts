import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { basePrisma, forOrg } from "@nolvi/db";
import Decimal from "decimal.js";
import {
  parisToday,
  toCents,
  type InvoicePayLinkDto,
  type InvoicePaymentMethod,
  type MarkInvoicePaidInput,
} from "@nolvi/shared";
import {
  PaymentService,
  STRIPE_CLIENT,
  type StripeLike,
  isPayablePaymentIntent,
} from "@nolvi/payments";
import { CollectionNoticeService } from "../einvoicing/collection-notice.service";
import { RefundRowsWriter } from "../refunds/refund-rows.writer";
import {
  buildKeyring,
  currentSecret,
  legacyFallbackWarning,
  redisplayToken,
  type Keyring,
} from "./payment-link-keyring";

// InvoicePayService — orchestration facturation <-> paiements (INV-08). Vit dans apps/api car le
// couplage cross-domaine invoicing<->payments est INTERDIT dans les packages domain (FOUND-05).
//
// createPayLink (CONTEXT Q2, D-10, D-20) : lien de paiement À LA DEMANDE — aucun PaymentIntent n'est
//   créé à l'émission. Crée (ou réutilise un PENDING existant) un PaymentIntent Stripe pour ttcTotal, lié
//   via Payment.invoiceId, et renvoie { clientSecret, paymentToken, url }. Le token public est DÉRIVÉ
//   (HMAC d'un secret du trousseau + id du Payment) : stable, expire à 30 jours (D-01), seul son hash est stocké.
//   regeneratePayLink (D-02) révoque l'ancien lien puis en crée un nouveau.
//   Facture avoirée / avoir : jamais payables (D-17). Le find-or-create du Payment s'exécute sous verrou
//   de ligne Invoice (deux demandes simultanées -> un seul Payment, un seul token). client_secret et
//   token JAMAIS loggés (T-3-card / T-02-27).
//
// cancelPendingPayments (D-17) : à la création d'un avoir, annule best-effort les PaymentIntents en
//   attente de la facture (Payments -> FAILED). Ne fait jamais échouer l'avoir. Retourne les ids des Payments encore
//   PENDING (annulation non confirmée : prélèvement en cours) : le contrôleur les passe au remboursement (entrée B, 02-07).
//
// markInvoicePaid (INV-08, T-02-25) : sur payment_intent.succeeded d'un Payment portant invoiceId, la
//   facture passe ISSUED->PAID forward-only + paidAt. IDEMPOTENT : updateMany gardé status='ISSUED' ->
//   0 ligne si déjà PAID (rejouer l'event = no-op). Org résolue via le Payment (jamais metadata, T-3-iso).
//   Si la facture est déjà avoirée, aucune transition : le paiement tardif est remboursé par une ligne Refund (entrée C,
//   02-07) ; sans paiement identifié, avertissement journalisé pour traitement humain.
//
// markInvoicePaidManually (D-13) : l'owner marque payée une facture réglée hors Stripe (virement, chèque,
//   autre) avec date et moyen. Même transition verrouillée que le webhook (transitionToPaid), mais ici chaque
//   refus lève une erreur explicite (404/400/409) là où le webhook se tait. IRRÉVERSIBLE : aucune méthode
//   inverse (cycle de vie unidirectionnel). Les PaymentIntents en attente sont annulés APRÈS le commit par
//   l'appelant (cancelPendingPayments) ; un payment_intent.succeeded tardif reste un no-op (status != ISSUED).
//   D-21 : refus 409 si un paiement carte est reçu (Payment PAID) ou en cours (PaymentIntent succeeded /
//   processing), vérifié AVANT le verrou (aucun appel Stripe sous FOR UPDATE) ; erreur Stripe -> 409 prudent
//   sans détail. Un succeeded tardif sur une facture payée manuellement est journalisé (remboursement à vérifier).

// Verrou de ligne + appel Stripe dans la même transaction : borne le temps de détention du verrou.
const PAY_LINK_TX_TIMEOUT_MS = 15_000;

// D-21 : messages 409 constants, sans détail Stripe.
const LINK_REVOKE_CONFLICT_MESSAGE = "Un paiement est en cours sur ce lien. Réessayez dans quelques minutes.";
const CARD_PAYMENT_RECEIVED_MESSAGE = "Un paiement par carte a déjà été reçu pour cette facture.";
const CARD_PAYMENT_IN_PROGRESS_MESSAGE =
  "Un paiement par carte est en cours ou reçu pour cette facture : à vérifier avant de la marquer payée.";
const CARD_PAYMENT_UNVERIFIED_MESSAGE = "Paiement par carte à vérifier : marquage manuel impossible pour le moment.";
// Statuts de PaymentIntent pour lesquels l'argent est capturé ou en cours de capture.
const CAPTURED_PAYMENT_INTENT_STATUSES: ReadonlySet<string> = new Set(["succeeded", "processing"]);

type InvoiceRow = {
  id: string;
  status: string;
  docType: string;
  projectId: string | null;
  ttcTotal: { toString(): string } | null;
};

// Transaction interactive basePrisma : type dérivé du client pour ne pas importer le runtime Prisma (FOUND-05).
export type BaseTransaction = Parameters<Parameters<typeof basePrisma.$transaction>[0]>[0];

// Seul le code d'erreur est lu, jamais le message (peut contenir des identifiants).
function isStripeResourceMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "resource_missing";
}

function stripeErrorCode(error: unknown): string {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" && /^[a-z0-9_]{1,64}$/.test(code) ? code : "inconnu";
}

type PendingPaymentRow = {
  id: string;
  stripePaymentIntentId: string;
  paymentTokenHash: string | null;
  tokenKid: string | null;
  tokenExpiresAt: Date | null;
  tokenRevokedAt: Date | null;
};

@Injectable()
export class InvoicePayService {
  private readonly logger = new Logger(InvoicePayService.name);

  // @Inject explicite : esbuild/SWC n'émet pas design:paramtypes de façon fiable -> token DI requis.
  constructor(
    @Inject(PaymentService) private readonly payments: PaymentService,
    @Inject(STRIPE_CLIENT) private readonly stripe: StripeLike,
    @Inject(CollectionNoticeService) private readonly collection: CollectionNoticeService,
    @Inject(RefundRowsWriter) private readonly refundRows: RefundRowsWriter,
  ) {
    // PROD-02 : repli sur le secret legacy signalé une seule fois par boot (service singleton).
    const warning = legacyFallbackWarning(buildKeyring(process.env));
    if (warning) this.logger.warn(warning);
  }

  // Trousseau relu à chaque appel pour suivre l'env (rotation PROD-02).
  private keyring(): Keyring {
    return buildKeyring(process.env);
  }

  // URL publique de la page de paiement (même origine que le lien de proposition).
  private payUrl(token: string): string {
    const origin = (process.env.APP_ORIGIN || process.env.BETTER_AUTH_URL || "").replace(/\/+$/, "");
    return `${origin}/pay/${token}`;
  }

  // Une facture n'est payable que si elle est une facture (pas un avoir), ISSUED, non avoirée.
  private assertPayable(invoice: InvoiceRow, hasCreditNote: boolean): void {
    if (invoice.docType === "CREDIT_NOTE") {
      throw new BadRequestException({
        message: "Lien de paiement indisponible pour un avoir.",
        i18nKey: "api.pay_link.credit_note_unavailable",
      });
    }
    if (invoice.status !== "ISSUED") {
      throw new BadRequestException({
        message: "Lien de paiement disponible uniquement sur une facture émise.",
        i18nKey: "api.pay_link.invoice_not_issued",
      });
    }
    // D-17 : une facture annulée par un avoir n'est plus payable.
    if (hasCreditNote) {
      throw new BadRequestException({
        message: "Facture annulée par un avoir : paiement impossible.",
        i18nKey: "api.pay_link.cancelled_by_credit_note",
      });
    }
    if (invoice.ttcTotal == null) {
      throw new BadRequestException({
        message: "Facture sans total TTC : émission incomplète.",
        i18nKey: "api.pay_link.no_total",
      });
    }
    // D-11 / Pitfall 6 : facture nette nulle (acomptes déjà versés) -> rien à régler ; Stripe refuse < 0,50 €.
    // Le règlement passe alors par « marquer payée » (D-13).
    if (new Decimal(invoice.ttcTotal.toString()).lte(0)) {
      throw new BadRequestException({
        message: "Rien à régler : les acomptes déjà versés couvrent cette facture.",
        i18nKey: "api.pay_link.nothing_to_pay",
      });
    }
  }

  // INV-08 : génère/réutilise le lien de paiement d'une facture ÉMISE (D-01 : expire 30 jours après création).
  // 404 si absente/cross-org (forOrg), 400 si avoir, avoirée ou non ISSUED. Un lien actif, non expiré et
  // ré-affichable est renvoyé tel quel ; un lien expiré est révoqué puis remplacé. client_secret et token
  // JAMAIS loggés (T-3-card).
  async createPayLink(orgId: string, id: string): Promise<InvoicePayLinkDto> {
    return this.withLockedInvoice(orgId, id, async (tx, current) => {
      const now = new Date();
      const active = await this.findActiveLink(tx, orgId, id);
      if (active) {
        const reused = await this.tryReuse(active, now);
        if (reused) return reused;
        await this.revokeLink(tx, id, active, now);
      }
      return this.createLink(tx, orgId, current, now);
    });
  }

  // D-02 : révoque le lien actif (même valide) et en crée un nouveau. Un seul lien actif par facture,
  // tout sous le verrou de ligne Invoice (Pitfall 5). PI non annulable -> 409 sans écriture.
  async regeneratePayLink(orgId: string, id: string): Promise<InvoicePayLinkDto> {
    return this.withLockedInvoice(orgId, id, async (tx, current) => {
      const now = new Date();
      const active = await this.findActiveLink(tx, orgId, id);
      if (active) await this.revokeLink(tx, id, active, now);
      return this.createLink(tx, orgId, current, now);
    });
  }

  // Pré-contrôle sans verrou (échoue vite en 404/400), puis transaction sous SELECT ... FOR UPDATE.
  // Exception assumée à T-3-resilience (appel Stripe hors transaction) : le find-or-create/révocation doit
  // être atomique, sinon deux demandes simultanées créeraient deux PaymentIntents. Le verrou ne porte que
  // sur la ligne de CETTE facture et la transaction est bornée par PAY_LINK_TX_TIMEOUT_MS.
  private async withLockedInvoice(
    orgId: string,
    id: string,
    work: (tx: BaseTransaction, current: InvoiceRow) => Promise<InvoicePayLinkDto>,
  ): Promise<InvoicePayLinkDto> {
    const invoice = (await forOrg(orgId).invoice.findFirst({
      where: { id },
    })) as unknown as InvoiceRow | null;
    if (!invoice) {
      throw new NotFoundException({
        message: "Facture introuvable dans l'organisation.",
        i18nKey: "api.invoices.not_found",
      });
    }
    const early = await forOrg(orgId).invoice.findFirst({ where: { correctedInvoiceId: id } });
    this.assertPayable(invoice, early != null);

    return basePrisma.$transaction(
      async (tx): Promise<InvoicePayLinkDto> => {
        // forOrg ne scope pas le SQL brut (Pitfall 2) : orgId explicite.
        const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Invoice"
          WHERE "id" = ${id} AND "orgId" = ${orgId}
          FOR UPDATE`;
        if (locked.length === 0) {
          throw new NotFoundException({
            message: "Facture introuvable dans l'organisation.",
            i18nKey: "api.invoices.not_found",
          });
        }
        // Re-contrôle sous verrou : un avoir a pu être commité entre le pré-contrôle et le verrou.
        const current = (await tx.invoice.findFirst({
          where: { id, orgId },
        })) as unknown as InvoiceRow | null;
        if (!current) {
          throw new NotFoundException({
            message: "Facture introuvable dans l'organisation.",
            i18nKey: "api.invoices.not_found",
          });
        }
        const creditNote = await tx.invoice.findFirst({ where: { correctedInvoiceId: id, orgId } });
        this.assertPayable(current, creditNote != null);
        return work(tx, current);
      },
      { timeout: PAY_LINK_TX_TIMEOUT_MS },
    );
  }

  private async findActiveLink(
    tx: BaseTransaction,
    orgId: string,
    invoiceId: string,
  ): Promise<PendingPaymentRow | null> {
    return (await tx.payment.findFirst({
      where: { invoiceId, orgId, status: "PENDING", tokenRevokedAt: null },
      orderBy: { createdAt: "desc" },
    })) as unknown as PendingPaymentRow | null;
  }

  // D-05 : ré-affichage sans AUCUNE écriture (l'empreinte d'un lien déjà envoyé n'est jamais modifiée).
  // Réutilisable ssi non expiré, PaymentIntent encore payable (WR-10) et token re-dérivable (empreinte égale).
  private async tryReuse(link: PendingPaymentRow, now: Date): Promise<InvoicePayLinkDto | null> {
    if (!link.tokenExpiresAt || link.tokenExpiresAt.getTime() <= now.getTime()) return null;
    const pi = await this.stripe.paymentIntents.retrieve(link.stripePaymentIntentId);
    if (!pi.client_secret || !isPayablePaymentIntent(pi)) return null;
    const paymentToken = redisplayToken(this.keyring(), link);
    if (!paymentToken) return null;
    // T-3-card : client_secret JAMAIS loggé.
    return {
      clientSecret: pi.client_secret,
      paymentToken,
      url: this.payUrl(paymentToken),
      expiresAt: link.tokenExpiresAt.toISOString(),
    };
  }

  // D-02 : PI annulé et confirmé avant de poser tokenRevokedAt. Si Stripe n'annule pas (paiement en cours),
  // 409 sans écriture. PI déjà non payable (canceled/succeeded) : seul tokenRevokedAt est posé, le webhook
  // reste la source de vérité du paiement (CR-02).
  private async revokeLink(
    tx: BaseTransaction,
    invoiceId: string,
    link: PendingPaymentRow,
    now: Date,
  ): Promise<void> {
    let cancelled = false;
    try {
      const pi = await this.stripe.paymentIntents.retrieve(link.stripePaymentIntentId);
      if (isPayablePaymentIntent(pi)) {
        const result = await this.stripe.paymentIntents.cancel(link.stripePaymentIntentId);
        if (result.status !== "canceled") throw new Error("PaymentIntent non annulé");
        cancelled = true;
      }
    } catch (error: unknown) {
      // Jamais le message Stripe, l'id de PaymentIntent ni le token : id de facture et code seulement.
      this.logger.warn(
        `Révocation du lien de la facture ${invoiceId} impossible (code ${stripeErrorCode(error)})`,
      );
      throw new ConflictException({
        message: LINK_REVOKE_CONFLICT_MESSAGE,
        i18nKey: "api.pay_link.revoke_in_progress",
      });
    }
    await tx.payment.updateMany({
      where: { id: link.id, status: "PENDING" },
      data: cancelled ? { tokenRevokedAt: now, status: "FAILED" } : { tokenRevokedAt: now },
    });
  }

  private async createLink(
    tx: BaseTransaction,
    orgId: string,
    current: InvoiceRow,
    now: Date,
  ): Promise<InvoicePayLinkDto> {
    const keyring = this.keyring();
    // amountCents = ttcTotal server-side (T-3-amount). attempt lu sous verrou : la clé d'idempotence Stripe
    // change après un PI annulé/échoué.
    const attempt = await tx.payment.count({ where: { invoiceId: current.id, orgId } });
    const created = await this.payments.createInvoicePayLink(
      {
        orgId,
        invoiceId: current.id,
        projectId: current.projectId,
        amountCents: toCents(current.ttcTotal!.toString()),
        tokenSecret: currentSecret(keyring),
        tokenKid: keyring.currentKid,
        attempt,
        now,
      },
      tx,
    );
    return {
      clientSecret: created.clientSecret,
      paymentToken: created.paymentToken,
      url: this.payUrl(created.paymentToken),
      expiresAt: created.tokenExpiresAt.toISOString(),
    };
  }

  // D-17 : annule (best-effort) les PaymentIntents en attente d'une facture qui vient d'être avoirée.
  // Ne lève JAMAIS : l'avoir est déjà commité et ne doit pas échouer.
  async cancelPendingPayments(orgId: string, invoiceId: string): Promise<string[]> {
    let pending: PendingPaymentRow[];
    try {
      pending = (await forOrg(orgId).payment.findMany({
        where: { invoiceId, status: "PENDING" },
      })) as unknown as PendingPaymentRow[];
    } catch {
      this.logger.warn(
        `Annulation des paiements en attente de la facture ${invoiceId} incomplète (avoir) : à vérifier`,
      );
      return [];
    }
    const stillPending: string[] = [];
    for (const payment of pending) {
      if (!(await this.cancelPendingPayment(orgId, invoiceId, payment))) stillPending.push(payment.id);
    }
    return stillPending;
  }

  // CR-02 : Payment FAILED uniquement après annulation CONFIRMÉE par Stripe. Sinon il reste PENDING :
  // le PaymentIntent peut déjà être capturé, et le webhook reste la seule source de vérité du paiement.
  private async cancelPendingPayment(
    orgId: string,
    invoiceId: string,
    payment: PendingPaymentRow,
  ): Promise<boolean> {
    try {
      const cancelled = await this.stripe.paymentIntents.cancel(payment.stripePaymentIntentId);
      if (cancelled.status !== "canceled") {
        throw new Error("PaymentIntent non annulé");
      }
    } catch {
      // Jamais le message d'erreur Stripe ni d'identifiant sensible : id de facture uniquement.
      this.logger.warn(
        `PaymentIntent de la facture ${invoiceId} non annulé (avoir) : à vérifier dans Stripe`,
      );
      return false;
    }
    try {
      await forOrg(orgId).payment.updateMany({
        where: { id: payment.id, status: "PENDING" },
        data: { status: "FAILED" },
      });
    } catch {
      this.logger.warn(
        `Paiement de la facture ${invoiceId} annulé dans Stripe mais statut non mis à jour (avoir) : à vérifier`,
      );
    }
    // Annulation confirmée par Stripe : aucun argent n'est en route, même si l'écriture locale a échoué.
    return true;
  }

  // CR-03 : appelé pour chaque payment_intent.succeeded, y compris lorsque Stripe rejoue l'event après
  // un échec de markInvoicePaid (handleWebhookEvent ne re-traite plus un event déjà enregistré). Le Payment
  // déjà PAID entraîne alors la transition de la facture. Org résolue via le Payment (T-3-iso).
  async markInvoicePaidForPaymentIntent(paymentIntentId: string): Promise<void> {
    const payment = await basePrisma.payment.findUnique({
      where: { stripePaymentIntentId: paymentIntentId },
      select: { id: true, orgId: true, invoiceId: true, status: true },
    });
    if (!payment?.invoiceId || payment.status !== "PAID") return;
    await this.markInvoicePaid(payment.orgId, payment.invoiceId, payment.id);
  }

  // INV-08 (T-02-25) : transition forward-only ISSUED->PAID, idempotente. updateMany gardé
  // status='ISSUED' -> un rejeu (ou un Payment déjà PAID) ne re-transitionne jamais la facture.
  // WR-07 : vérification d'avoir et transition sous verrou FOR UPDATE (comme createCreditNote) : un avoir
  // commité pendant la capture ne peut plus être ignoré.
  // D-17 : facture déjà avoirée -> pas de transition (le Payment reste PAID, trace de l'encaissement).
  // Entrée C (02-07) : `paymentId` est le Payment PAID qui déclenche l'appel (webhook seulement) ; sur une facture déjà
  // avoirée il devient une ligne de remboursement. Les appelants manuels ne le passent pas.
  async markInvoicePaid(orgId: string, invoiceId: string, paymentId?: string): Promise<void> {
    await basePrisma.$transaction(async (tx) => {
      // forOrg ne scope pas le SQL brut (Pitfall 2) : orgId explicite.
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Invoice"
        WHERE "id" = ${invoiceId} AND "orgId" = ${orgId}
        FOR UPDATE`;
      if (locked.length === 0) return;

      const creditNote = await tx.invoice.findFirst({ where: { correctedInvoiceId: invoiceId, orgId } });
      if (creditNote) {
        const scheduled = paymentId != null && (await this.scheduleLateRefund(tx, orgId, invoiceId, creditNote.id, paymentId));
        if (scheduled) {
          this.logger.log(`Paiement reçu sur la facture ${invoiceId} annulée par un avoir : remboursement automatique programmé`);
        } else {
          this.logger.warn(
            `Paiement reçu sur la facture ${invoiceId} annulée par un avoir : remboursement manuel requis`,
          );
        }
        return;
      }
      const updated = await this.transitionToPaid(tx, orgId, invoiceId, new Date(), null);
      if (updated === 0) {
        // D-21 : encaissement carte arrivé sur une facture déjà payée manuellement -> traitement humain.
        const current = await tx.invoice.findFirst({
          where: { id: invoiceId, orgId },
          select: { status: true, paymentMethod: true },
        });
        if (current?.status === "PAID" && current.paymentMethod !== null) {
          this.logger.warn(
            `Paiement par carte reçu sur la facture ${invoiceId} déjà payée manuellement : remboursement à vérifier`,
          );
        }
      }
    });
  }

  // Entrée C : le Payment PAID qui arrive après l'avoir donne (ou réveille, ou rouvre) la ligne de remboursement, dans la
  // transaction verrouillée de la facture. Le statut de la facture n'est jamais changé. true : un remboursement est dû.
  private async scheduleLateRefund(
    tx: BaseTransaction,
    orgId: string,
    invoiceId: string,
    creditNoteId: string,
    paymentId: string,
  ): Promise<boolean> {
    const paid = await tx.payment.findFirst({
      where: { id: paymentId, orgId, invoiceId, status: "PAID" },
      select: { amountCents: true },
    });
    if (paid == null) return false;
    return this.refundRows.ensureForLatePayment(tx, { orgId, creditNoteId, invoiceId, paymentId, amountCents: paid.amountCents });
  }

  // D-13 : marquage manuel par l'owner. 404 cross-org (verrou orgId explicite), 400 avoir / DRAFT / date
  // hors bornes, 409 déjà payée ou avoirée. La date est un jour calendaire (Paris) stocké à minuit UTC :
  // le CA encaissé relit paidAt en UTC puis Paris, le jour reste identique (PROFIT-02).
  // `claimInTransaction` (optionnel) s'exécute sous le verrou de la facture, juste avant le passage à PAYÉE, dans la même
  // transaction : s'il lève, rien n'est payé. Le rapprochement bancaire y réserve son crédit (un crédit, une facture).
  async markInvoicePaidManually(
    orgId: string,
    invoiceId: string,
    input: MarkInvoicePaidInput,
    claimInTransaction?: (tx: BaseTransaction) => Promise<void>,
  ): Promise<void> {
    // D-21 : vérification Stripe hors transaction (aucun appel réseau sous FOR UPDATE).
    const checkedPendingIds = await this.assertNoCardPayment(orgId, invoiceId);
    await basePrisma.$transaction(async (tx) => {
      // forOrg ne scope pas le SQL brut (Pitfall 2) : orgId explicite.
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Invoice"
        WHERE "id" = ${invoiceId} AND "orgId" = ${orgId}
        FOR UPDATE`;
      if (locked.length === 0) {
        throw new NotFoundException({
          message: "Facture introuvable dans l'organisation.",
          i18nKey: "api.invoices.not_found",
        });
      }

      const invoice = await tx.invoice.findFirst({
        where: { id: invoiceId, orgId },
        select: { docType: true, status: true, issuedAt: true },
      });
      if (!invoice) {
        throw new NotFoundException({
          message: "Facture introuvable dans l'organisation.",
          i18nKey: "api.invoices.not_found",
        });
      }
      if (invoice.docType === "CREDIT_NOTE") {
        throw new BadRequestException({
          message: "Un avoir ne peut pas être marqué payé.",
          i18nKey: "api.pay_link.credit_note_not_payable",
        });
      }
      if (invoice.status === "PAID") {
        throw new ConflictException({ message: "Facture déjà payée.", i18nKey: "api.invoices.already_paid" });
      }
      if (invoice.status !== "ISSUED" || !invoice.issuedAt) {
        throw new BadRequestException({
          message: "Seule une facture émise peut être marquée payée.",
          i18nKey: "api.invoices.only_issued_markable_paid",
        });
      }
      const creditNote = await tx.invoice.findFirst({
        where: { correctedInvoiceId: invoiceId, orgId },
        select: { id: true },
      });
      if (creditNote) {
        throw new ConflictException({
          message: "Facture annulée par un avoir.",
          i18nKey: "api.invoices.cancelled_by_credit_note",
        });
      }
      // D-21 : re-contrôle DB seule sous verrou (aucun appel réseau). Couvre « webhook commité » (Payment PAID)
      // et « nouveau Payment PENDING créé » (createPayLink) entre le pré-contrôle et le verrou.
      // Risque résiduel NON fermé : un PaymentIntent déjà vérifié qui passe à succeeded/processing après la
      // lecture Stripe, sans qu'aucun Payment ne change ici. Filet : warn « remboursement à vérifier » au
      // webhook (markInvoicePaid) ; le remboursement reste manuel.
      const paidPayment = await tx.payment.findFirst({
        where: { invoiceId, orgId, status: "PAID" },
        select: { id: true },
      });
      if (paidPayment) {
        throw new ConflictException({
          message: CARD_PAYMENT_RECEIVED_MESSAGE,
          i18nKey: "api.pay_link.card_payment_received",
        });
      }
      const pendingNow = await tx.payment.findMany({
        where: { invoiceId, orgId, status: "PENDING" },
        select: { id: true },
      });
      if (pendingNow.some((payment) => !checkedPendingIds.has(payment.id))) {
        throw new ConflictException({
          message: CARD_PAYMENT_UNVERIFIED_MESSAGE,
          i18nKey: "api.pay_link.card_payment_unverified",
        });
      }

      const now = new Date();
      const today = parisToday(now);
      const day = input.paidAt ? input.paidAt.slice(0, 10) : today;
      if (day > today) {
        throw new BadRequestException({
          message: "La date de paiement ne peut pas être dans le futur.",
          i18nKey: "api.pay_link.paid_date_future",
        });
      }
      if (day < parisToday(invoice.issuedAt)) {
        throw new BadRequestException({
          message: "La date de paiement ne peut pas précéder l'émission de la facture.",
          i18nKey: "api.pay_link.paid_date_before_issue",
        });
      }

      if (claimInTransaction) await claimInTransaction(tx);

      const updated = await this.transitionToPaid(
        tx,
        orgId,
        invoiceId,
        new Date(`${day}T00:00:00.000Z`),
        input.method,
      );
      if (updated === 0) {
        throw new ConflictException({ message: "Facture déjà payée.", i18nKey: "api.invoices.already_paid" });
      }
    });
  }

  // Transition ISSUED->PAID partagée (webhook et manuel). updateMany gardé status='ISSUED' : renvoie 0 si la
  // facture n'est plus ISSUED (rejeu, course). paymentMethod = NULL pour Stripe.
  private async transitionToPaid(
    tx: BaseTransaction,
    orgId: string,
    invoiceId: string,
    paidAt: Date,
    paymentMethod: InvoicePaymentMethod | null,
  ): Promise<number> {
    const result = await tx.invoice.updateMany({
      where: { id: invoiceId, orgId, status: "ISSUED" },
      data: { status: "PAID", paidAt, paymentMethod },
    });
    // EINV-04 (D-01) : la notice d'encaissement (212) naît dans la même transaction que le passage PAYÉ, sans appel
    // réseau. Un rejeu (count 0) ne recrée rien ; l'insertion est de toute façon ON CONFLICT DO NOTHING.
    if (result.count > 0) await this.collection.onPaid(tx, orgId, invoiceId);
    return result.count;
  }

  // D-21 : refuse (409) le marquage manuel si un paiement carte est reçu (Payment PAID) ou en cours
  // (PaymentIntent succeeded/processing). Scopé forOrg : facture d'une autre org -> rien lu, 404 porté par la
  // transaction. Jamais d'erreur Stripe, d'id de PaymentIntent ni de client_secret dans les logs ou la réponse.
  // Renvoie les ids des Payment PENDING vérifiés (re-contrôle de l'ensemble sous verrou).
  private async assertNoCardPayment(orgId: string, invoiceId: string): Promise<ReadonlySet<string>> {
    const payments = await forOrg(orgId).payment.findMany({
      where: { invoiceId, status: { in: ["PAID", "PENDING"] } },
      select: { id: true, status: true, stripePaymentIntentId: true },
    });
    if (payments.some((payment) => payment.status === "PAID")) {
      throw new ConflictException({
        message: CARD_PAYMENT_RECEIVED_MESSAGE,
        i18nKey: "api.pay_link.card_payment_received",
      });
    }
    for (const payment of payments) {
      let status: string | undefined;
      try {
        const pi = await this.stripe.paymentIntents.retrieve(payment.stripePaymentIntentId);
        status = pi.status;
      } catch (error: unknown) {
        // PaymentIntent inexistant côté Stripe : aucun encaissement possible pour ce Payment (il reste
        // traité par l'annulation post-commit). Toute autre erreur reste un refus prudent.
        if (isStripeResourceMissing(error)) continue;
        // Jamais le message, l'id de PaymentIntent ni l'objet d'erreur : code Stripe et id de facture seulement.
        this.logger.warn(
          `Vérification du paiement par carte de la facture ${invoiceId} impossible (code ${stripeErrorCode(error)}) : marquage manuel refusé`,
        );
        throw new ConflictException({
          message: CARD_PAYMENT_UNVERIFIED_MESSAGE,
          i18nKey: "api.pay_link.card_payment_unverified",
        });
      }
      if (status !== undefined && CAPTURED_PAYMENT_INTENT_STATUSES.has(status)) {
        throw new ConflictException({
          message: CARD_PAYMENT_IN_PROGRESS_MESSAGE,
          i18nKey: "api.pay_link.card_payment_in_progress",
        });
      }
    }
    return new Set(payments.filter((payment) => payment.status === "PENDING").map((payment) => payment.id));
  }
}
