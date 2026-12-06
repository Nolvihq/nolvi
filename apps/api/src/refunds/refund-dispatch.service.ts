import { Inject, Injectable, Logger } from "@nestjs/common";
import { formatLoggedError } from "@nolvi/auth";
import { basePrisma, forOrg } from "@nolvi/db";
import { STRIPE_CLIENT, type StripeLike, type StripeRefundLike } from "@nolvi/payments";
import { RefundBlockReason, RefundFailureCode, RefundStatus, toCents, type InvoiceDto, type RefundChannel } from "@nolvi/shared";
import Decimal from "decimal.js";
import { BLOCKED_RECHECK_MS, CLAIM_BATCH, CLAIM_LEASE_MS, MAX_DISPATCH_ATTEMPTS, nextAttemptDelayMs } from "./refund-backoff";
import { boundedStripeCode, classifyStripeError } from "./refund-errors";
import { decidePreflight, type PreflightDecision } from "./refund-preflight";
import { isLiveStripeRefund } from "./refund-state";
import { RefundIntentHook } from "./refund-intent.hook";
import { RefundRowsWriter, type RefundTransition } from "./refund-rows.writer";
import { RefundSyncService } from "./refund-sync.service";

// RefundDispatchService : envoi du remboursement Stripe d'une ligne en file, une seule fois (RFD-01, RFD-05, D-02, D-03).
//
// basePrisma revu ici (AGENTS.md : « un nouvel usage du client brut demande une revue »), même gabarit que
// transmission-dispatch.service.ts : la réclamation est une requête inter-org BORNÉE (lot de CLAIM_BATCH lignes, gabarit
// $queryRaw paramétré, aucune concaténation, FOR UPDATE SKIP LOCKED). Ensuite chaque ligne est traitée avec son orgId
// explicite, et toute écriture d'état est conditionnée au statut attendu ET au bail réclamé (RefundRowsWriter.transition).
// Les lectures passent par forOrg.
//
// Sûreté de l'envoi : l'état SUBMITTING et l'heure de début sont écrits AVANT l'appel Stripe. Un envoi dont le résultat est
// inconnu (plantage, réponse perdue) se retrouve par list-and-match sur metadata.refundId avant tout nouvel envoi, et la
// clé d'idempotence refund:<id>:<keyAttempt> ne change qu'après cette recherche (C4).
// Pré-vol (RFD-03, D-16, D-17, A-05) : avant tout refunds.create, le PaymentIntent et ses litiges sont relus chez Stripe
// (lecture seule). Un litige ouvert ou perdu, ou un débit non réglé, met la ligne BLOCKED au lieu d'envoyer ; la reprise
// vient du cron (BLOCKED_RECHECK_MS) ou d'un webhook de litige, jamais d'une décision locale. Aucun accès brut de plus :
// les lectures du pré-vol sont des appels Stripe, les écritures passent par transition (gardée par statut et bail).
// Journal : l'identifiant de l'avoir et un code borné seulement, jamais un identifiant ni un message Stripe (D-12).

// Ligne réclamée : lockedUntil est le jeton de bail, relu de la base (jamais recalculé côté JS).
interface ClaimedRow {
  id: string;
  orgId: string;
  lockedUntil: Date;
}

// Ce que le traitement d'erreur lit de la ligne : de quoi journaliser, compter et retrouver le remboursement.
interface RowContext {
  creditNoteId: string;
  paymentIntentId: string;
  attemptsBefore: number;
  attempts: number;
}

// Ce que le pré-vol lit de la ligne réclamée.
interface PreflightRow {
  id: string;
  orgId: string;
  creditNoteId: string;
  paymentId: string | null;
  status: RefundStatus;
  blockReason: RefundBlockReason | null;
  attempts: number;
}

const DISPATCHABLE_STATUSES: readonly RefundStatus[] = [RefundStatus.QUEUED, RefundStatus.BLOCKED, RefundStatus.SUBMITTING];

@Injectable()
export class RefundDispatchService {
  private readonly logger = new Logger(RefundDispatchService.name);

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(STRIPE_CLIENT) private readonly stripe: StripeLike,
    @Inject(RefundRowsWriter) private readonly writer: RefundRowsWriter,
    @Inject(RefundSyncService) private readonly sync: RefundSyncService,
    @Inject(RefundIntentHook) private readonly hook: RefundIntentHook,
  ) {}

  // Réclame les lignes dues et traite chacune. Une erreur inattendue sur une ligne est journalisée (nom et code
  // seulement) : son bail expire et la ligne suivante est traitée. Retourne le nombre de lignes réclamées.
  async dispatchDue(now: Date): Promise<number> {
    const claimed = await this.claim(now, null);
    for (const row of claimed) await this.processClaimed(row, now);
    return claimed.length;
  }

  // Envoi immédiat d'une ligne précise (clic sur l'avoir). Ne lève jamais : le cron reprend ce qui reste.
  async dispatchOne(orgId: string, refundId: string): Promise<void> {
    try {
      const now = new Date();
      for (const row of await this.claim(now, { orgId, id: refundId })) await this.processClaimed(row, now);
    } catch (error: unknown) {
      this.logger.error(`Envoi immédiat d'un remboursement en échec (${formatLoggedError(error)})`);
    }
  }

  // D-02 / C7 : appelé après le commit de l'avoir, ne lève jamais (l'avoir est déjà commité).
  //  1. seconde chance : le crochet a pu être défait par son SAVEPOINT, on le rejoue dans une transaction neuve ;
  //  2. entrée B (02-07, C2) : un paiement encore PENDING qui n'a pas pu être annulé (`unsettledPaymentIds`) est un argent
  //     peut-être encaissé : une ligne BLOCKED (ou MANUAL_REQUIRED s'ils sont plusieurs) est écrite ICI, après le commit ;
  //  3. une ligne QUEUED ou BLOCKED part tout de suite (le pré-vol décide) ;
  //  4. dernier recours, toujours la dernière étape de la méthode.
  async ensureAndDispatch(orgId: string, creditNote: InvoiceDto, opts?: { unsettledPaymentIds?: string[] }): Promise<void> {
    try {
      let row = await this.findRow(orgId, creditNote.id);
      if (row == null) {
        await basePrisma.$transaction((tx) => this.hook.onIssued(tx, creditNote));
        row = await this.findRow(orgId, creditNote.id);
      }
      const unsettled = opts?.unsettledPaymentIds ?? [];
      if (row == null && unsettled.length > 0) {
        await this.recordUnsettled(orgId, creditNote, unsettled);
        row = await this.findRow(orgId, creditNote.id);
      }
      if (row?.status === RefundStatus.QUEUED || row?.status === RefundStatus.BLOCKED) await this.dispatchOne(orgId, row.id);
      // Dernier recours (RFD-04, RFD-05, C7) : toujours la dernière étape de la méthode.
      if (row == null) await this.recordLastResortOrLog(orgId, creditNote);
    } catch (error: unknown) {
      this.logger.warn(`Remboursement de l'avoir ${creditNote.id} non lancé (${formatLoggedError(error)}), le cron reprendra.`);
    }
  }

  // Entrée B : un seul paiement non réglé donne une ligne BLOCKED PAYMENT_UNSETTLED (re-contrôlée toutes les heures par le
  // pré-vol), plusieurs donnent une tâche manuelle MULTIPLE_PAYMENTS (on ne devine pas lequel rembourser). Transaction
  // neuve, après le commit de l'avoir ; skipDuplicates garde une seule ligne par avoir.
  private async recordUnsettled(orgId: string, creditNote: InvoiceDto, paymentIds: string[]): Promise<void> {
    const originalId = creditNote.correctedInvoiceId;
    if (originalId == null) return;
    const single = paymentIds.length === 1 ? await forOrg(orgId).payment.findFirst({ where: { id: paymentIds[0] }, select: { amountCents: true } }) : null;
    const intent =
      single != null
        ? { paymentId: paymentIds[0], status: "BLOCKED" as const, blockReason: RefundBlockReason.PAYMENT_UNSETTLED, amountCents: single.amountCents, failureCode: null }
        : { paymentId: null, status: "MANUAL_REQUIRED" as const, blockReason: null, amountCents: this.creditNoteCents(creditNote), failureCode: RefundFailureCode.MULTIPLE_PAYMENTS };
    await basePrisma.$transaction((tx) => this.writer.insertIfAbsent(tx, { orgId, creditNoteId: creditNote.id, invoiceId: originalId, ...intent }));
  }

  // Ni ligne ni tâche : plus rien ne reprendra ce remboursement (D-04, aucun cron ne balaie les avoirs). L'échec est donc
  // une erreur nommant l'avoir, pas l'avertissement « le cron reprendra » du filet général (risque accepté T-02-40).
  private async recordLastResortOrLog(orgId: string, creditNote: InvoiceDto): Promise<void> {
    try {
      await this.recordLastResort(orgId, creditNote);
    } catch (error: unknown) {
      this.logger.error(
        `Tâche de remboursement manuel impossible à écrire pour l'avoir ${creditNote.id} (${formatLoggedError(error)}) : aucune reprise automatique.`,
      );
    }
  }

  // Dernier recours quand ni le crochet ni sa seconde chance n'ont laissé de ligne : si l'argent de l'original a été
  // encaissé, une tâche MANUAL_REQUIRED (code UNKNOWN) évite une carte vide sur un avoir émis. Elle ne tourne que sur la
  // requête d'avoir, pour l'avoir qui vient d'être émis, jamais depuis un cron qui balaierait les avoirs (D-04).
  // Écrite dans une transaction à part ; un échec ici tombe dans le try/catch de ensureAndDispatch (risque accepté T-02-40).
  private async recordLastResort(orgId: string, creditNote: InvoiceDto): Promise<void> {
    const originalId = creditNote.correctedInvoiceId;
    if (originalId == null || !(await this.refundOwed(orgId, creditNote))) return;
    await basePrisma.$transaction((tx) =>
      this.writer.insertIfAbsent(tx, {
        orgId,
        creditNoteId: creditNote.id,
        invoiceId: originalId,
        paymentId: null,
        status: RefundStatus.MANUAL_REQUIRED,
        blockReason: null,
        amountCents: this.creditNoteCents(creditNote),
        failureCode: RefundFailureCode.UNKNOWN,
      }),
    );
    // D-12 : l'identifiant de l'avoir seulement.
    this.logger.error(`Intention de remboursement non écrite pour l'avoir ${creditNote.id} : tâche de remboursement manuel créée.`);
  }

  // Un avoir porte un total négatif : le montant de référence est sa valeur absolue, en centimes (même règle que le crochet).
  private creditNoteCents(creditNote: InvoiceDto): number {
    return toCents(new Decimal(creditNote.ttcTotal ?? "0").abs());
  }

  // « Un remboursement est dû » : volontairement indépendant du crochet et de chooseRefundSource (un défaut de l'un ne doit
  // pas masquer son propre échec). C'est la condition non-NONE de chooseRefundSource sans montants ni fenêtre : TTC de
  // l'avoir au-dessus de 0 et original encaissé (PAID, ou un Payment PAID rattaché, acompte compris). Une facture ISSUED
  // non payée, un avoir net nul ou un paiement en attente annulé n'ont donc jamais de ligne (02-03, 02-07).
  private async refundOwed(orgId: string, creditNote: InvoiceDto): Promise<boolean> {
    if (creditNote.correctedInvoiceId == null || this.creditNoteCents(creditNote) <= 0) return false;
    const scoped = forOrg(orgId);
    const original = await scoped.invoice.findFirst({
      where: { id: creditNote.correctedInvoiceId },
      select: { status: true, depositPaymentId: true },
    });
    if (original == null) return false;
    if (original.status === "PAID") return true;
    const paid = await scoped.payment.count({
      where: {
        status: "PAID",
        OR: [
          { invoiceId: creditNote.correctedInvoiceId },
          ...(original.depositPaymentId != null ? [{ id: original.depositPaymentId }] : []),
        ],
      },
    });
    return paid > 0;
  }

  // list-and-match : le remboursement vivant de ce PaymentIntent dont metadata.refundId est la ligne. La métadonnée ne sert
  // qu'à recouper un remboursement déjà lié au PaymentIntent de la ligne (D-13) ; un remboursement échoué ou annulé
  // d'un essai antérieur n'est jamais adopté (C1).
  async findStripeMatch(paymentIntentId: string, refundId: string): Promise<StripeRefundLike | null> {
    const { data } = await this.stripe.refunds.list({ payment_intent: paymentIntentId, limit: 100 });
    return data.find((refund) => refund.metadata?.refundId === refundId && isLiveStripeRefund(refund)) ?? null;
  }

  private async findRow(orgId: string, creditNoteId: string) {
    return forOrg(orgId).refund.findFirst({ where: { creditNoteId }, select: { id: true, status: true } });
  }

  // Une seule requête : les lignes dues (bail absent ou expiré) sont verrouillées sans attente (SKIP LOCKED) puis
  // marquées d'un bail de 5 minutes. Deux travailleurs ne réclament jamais la même ligne. `scope` borne la réclamation à
  // une ligne (envoi immédiat) ; les deux paramètres nuls réclament le lot échu.
  private async claim(now: Date, scope: { orgId: string; id: string } | null): Promise<ClaimedRow[]> {
    const lease = new Date(now.getTime() + CLAIM_LEASE_MS);
    const onlyId = scope?.id ?? null;
    const onlyOrg = scope?.orgId ?? null;
    return basePrisma.$queryRaw<ClaimedRow[]>`
      WITH due AS (
        SELECT r."id"
        FROM "Refund" r
        WHERE r."status" IN ('QUEUED', 'BLOCKED', 'SUBMITTING')
          AND r."nextAttemptAt" <= ${now}
          AND (r."lockedUntil" IS NULL OR r."lockedUntil" < ${now})
          AND (${onlyId}::text IS NULL OR (r."id" = ${onlyId} AND r."orgId" = ${onlyOrg}))
        ORDER BY r."nextAttemptAt"
        LIMIT ${CLAIM_BATCH}
        FOR UPDATE OF r SKIP LOCKED
      )
      UPDATE "Refund" u
      SET "lockedUntil" = ${lease}
      FROM due
      WHERE u."id" = due."id"
      RETURNING u."id", u."orgId", u."lockedUntil"`;
  }

  private async processClaimed(claimed: ClaimedRow, now: Date): Promise<void> {
    try {
      await this.processRow(claimed, now);
    } catch (error: unknown) {
      this.logger.error(`Envoi d'un remboursement en échec (${formatLoggedError(error)})`);
    }
  }

  private async processRow(claimed: ClaimedRow, now: Date): Promise<void> {
    const row = await forOrg(claimed.orgId).refund.findFirst({
      where: { id: claimed.id },
      include: { payment: { select: { stripePaymentIntentId: true } } },
    });
    if (row == null || !DISPATCHABLE_STATUSES.includes(row.status)) {
      await this.release(claimed);
      return;
    }
    const paymentIntentId = row.payment?.stripePaymentIntentId;
    if (row.paymentId == null || paymentIntentId == null) {
      // Une ligne à envoyer sans paiement ne devrait pas exister : on la décale pour qu'elle ne bloque pas le lot.
      this.logger.warn(`Remboursement de l'avoir ${row.creditNoteId} sans paiement Stripe, envoi ignoré.`);
      await this.release(claimed, new Date(now.getTime() + nextAttemptDelayMs(row.attempts)));
      return;
    }

    // Un envoi a déjà commencé sans remboursement Stripe connu : on cherche AVANT tout nouvel envoi.
    let match: StripeRefundLike | null = null;
    if (row.submitStartedAt != null && row.stripeRefundId == null) {
      try {
        match = await this.findStripeMatch(paymentIntentId, row.id);
      } catch {
        // Recherche impossible : ni adoption ni envoi, la ligne repasse plus tard (jamais de clé neuve à l'aveugle).
        this.logger.warn(`Recherche du remboursement de l'avoir ${row.creditNoteId} impossible, nouvel essai plus tard.`);
        await this.release(claimed, new Date(now.getTime() + nextAttemptDelayMs(row.attempts + 1)));
        return;
      }
    }

    // Pré-vol : seulement avant un NOUVEL envoi. Un remboursement déjà retrouvé chez Stripe est adopté tel quel.
    let channel: RefundChannel | null = null;
    if (match == null) {
      channel = await this.preflight(claimed, row, paymentIntentId, now);
      if (channel == null) return;
    }

    // SUBMITTING et heure de début AVANT l'appel Stripe ; false : la ligne a changé (marquée à la main, bail perdu),
    // aucun appel. Une adoption ne compte pas comme un essai d'envoi. Une ligne qui sortait d'un blocage journalise RESUMED.
    const attempts = match == null ? row.attempts + 1 : row.attempts;
    const started = await this.transition({
      id: row.id,
      orgId: row.orgId,
      from: DISPATCHABLE_STATUSES,
      to: RefundStatus.SUBMITTING,
      lockedUntil: claimed.lockedUntil,
      data: {
        attempts,
        submitStartedAt: row.submitStartedAt ?? now,
        nextAttemptAt: new Date(now.getTime() + CLAIM_LEASE_MS),
        blockReason: null,
        ...(channel != null ? { channel } : {}),
      },
      event: row.status === RefundStatus.BLOCKED ? [{ kind: "RESUMED" }, { kind: "SUBMITTED" }] : { kind: "SUBMITTED" },
    });
    if (!started) return;

    const ref = { id: row.id, orgId: row.orgId, lockedUntil: claimed.lockedUntil };
    if (match != null) {
      await this.sync.applyStripeRefund(ref, match, { paymentIntentId });
      return;
    }
    let refund: StripeRefundLike;
    try {
      refund = await this.stripe.refunds.create(
        {
          payment_intent: paymentIntentId,
          amount: row.amountCents,
          reason: "requested_by_customer",
          metadata: { refundId: row.id, creditNoteId: row.creditNoteId },
        },
        { idempotencyKey: `refund:${row.id}:${row.keyAttempt}` },
      );
    } catch (error: unknown) {
      await this.handleCreateError(claimed, { creditNoteId: row.creditNoteId, paymentIntentId, attemptsBefore: row.attempts, attempts }, error, now);
      return;
    }
    await this.sync.applyStripeRefund(ref, refund, { paymentIntentId });
  }

  // Pré-vol d'un nouvel envoi. Retourne le canal du paiement quand le remboursement peut partir ; null quand la ligne a été
  // traitée ici (bloquée, close, ou reprise plus tard faute de réponse de Stripe). Aucun appel refunds.create n'a lieu
  // sans un `proceed` rendu par decidePreflight.
  private async preflight(claimed: ClaimedRow, row: PreflightRow, paymentIntentId: string, now: Date): Promise<RefundChannel | null> {
    let decision: PreflightDecision;
    try {
      decision = await this.readPreflight(paymentIntentId);
    } catch (error: unknown) {
      await this.deferPreflight(claimed, row, error, now);
      return null;
    }
    switch (decision.kind) {
      case "proceed":
        return decision.channel;
      case "block":
        await this.applyBlock(claimed, row, decision.reason, now);
        return null;
      case "not-required":
        await this.closeNotRequired(claimed, row, "NOT_REQUIRED", now);
        return null;
      case "cancel-and-close":
        await this.cancelAndClose(claimed, row, paymentIntentId, now);
        return null;
    }
  }

  // Stripe injoignable ou en erreur : rien n'est envoyé, la ligne repasse avec le même palier que la recherche d'un envoi
  // ambigu. Une erreur que Stripe ne rejouera pas (requête invalide) est journalisée en erreur, pas en avertissement.
  private async deferPreflight(claimed: ClaimedRow, row: PreflightRow, error: unknown, now: Date): Promise<void> {
    const message = `Pré-vol du remboursement de l'avoir ${row.creditNoteId} impossible (${boundedStripeCode(error)}), nouvel essai plus tard.`;
    if (classifyStripeError(error).kind === "failed") this.logger.error(message);
    else this.logger.warn(message);
    await this.release(claimed, new Date(now.getTime() + nextAttemptDelayMs(row.attempts + 1)));
  }

  // Lecture seule chez Stripe : le PaymentIntent (charge développée pour le canal) puis, s'il est encaissé, ses litiges.
  private async readPreflight(paymentIntentId: string): Promise<PreflightDecision> {
    const intent = await this.stripe.paymentIntents.retrieve(paymentIntentId, { expand: ["latest_charge"] });
    const disputes = intent.status === "succeeded" ? (await this.stripe.disputes.list({ payment_intent: paymentIntentId, limit: 100 })).data : [];
    return decidePreflight(intent, disputes);
  }

  // Blocage visible. L'événement BLOCKED n'est écrit que si le statut ou la raison change : un nouveau contrôle qui trouve
  // le même blocage ne met à jour que l'échéance et la date de contrôle. DISPUTE_LOST n'a pas d'échéance : seule la
  // saisie manuelle (plan 02-08) ferme la ligne.
  private async applyBlock(claimed: ClaimedRow, row: PreflightRow, reason: RefundBlockReason, now: Date): Promise<void> {
    const changed = row.status !== RefundStatus.BLOCKED || row.blockReason !== reason;
    await this.transition({
      id: row.id,
      orgId: row.orgId,
      from: [row.status],
      to: RefundStatus.BLOCKED,
      lockedUntil: claimed.lockedUntil,
      data: {
        blockReason: reason,
        nextAttemptAt: reason === RefundBlockReason.DISPUTE_LOST ? null : new Date(now.getTime() + BLOCKED_RECHECK_MS),
        lockedUntil: null,
        lastCheckedAt: now,
      },
      ...(changed ? { event: { kind: "BLOCKED" as const, code: reason } } : {}),
    });
  }

  // Le PaymentIntent est redevenu payable (le débit a échoué) : pas d'argent encaissé, donc rien à rembourser. La ligne ne
  // se clôt que si Stripe répond `canceled` (CR-02) ; toute autre réponse, ou une erreur, la laisse BLOCKED au prochain contrôle.
  private async cancelAndClose(claimed: ClaimedRow, row: PreflightRow, paymentIntentId: string, now: Date): Promise<void> {
    let canceled = false;
    try {
      canceled = (await this.stripe.paymentIntents.cancel(paymentIntentId)).status === "canceled";
    } catch (error: unknown) {
      this.logger.warn(`Annulation du PaymentIntent de l'avoir ${row.creditNoteId} impossible (${boundedStripeCode(error)}).`);
    }
    if (!canceled) {
      await this.applyBlock(claimed, row, RefundBlockReason.PAYMENT_UNSETTLED, now);
      return;
    }
    await this.closeNotRequired(claimed, row, "STRIPE_CANCELED", now);
  }

  // Aucun remboursement à faire : le paiement en attente passe FAILED (écrit avant la ligne : si la ligne échoue, le
  // contrôle suivant retrouve un PaymentIntent annulé et finit le travail), puis la ligne passe NOT_REQUIRED.
  private async closeNotRequired(claimed: ClaimedRow, row: PreflightRow, kind: "NOT_REQUIRED" | "STRIPE_CANCELED", now: Date): Promise<void> {
    if (row.paymentId != null) {
      await forOrg(row.orgId).payment.updateMany({ where: { id: row.paymentId, status: "PENDING" }, data: { status: "FAILED" } });
    }
    await this.transition({
      id: row.id,
      orgId: row.orgId,
      from: [row.status],
      to: RefundStatus.NOT_REQUIRED,
      lockedUntil: claimed.lockedUntil,
      data: { blockReason: null, nextAttemptAt: null, lockedUntil: null, lastCheckedAt: now },
      event: { kind },
    });
  }

  // Toute erreur de refunds.create passe par classifyStripeError (A4, C4). Journal : avoir + code borné seulement (D-12).
  private async handleCreateError(claimed: ClaimedRow, ctx: RowContext, error: unknown, now: Date): Promise<void> {
    const outcome = classifyStripeError(error);
    this.logger.warn(`Envoi du remboursement de l'avoir ${ctx.creditNoteId} refusé ou sans réponse (${boundedStripeCode(error)}).`);
    switch (outcome.kind) {
      case "retry-same-key":
        await this.scheduleRetry(claimed, ctx, now, false);
        return;
      case "retry-new-key": {
        // Issue ambiguë : Stripe a pu créer le remboursement. On le cherche AVANT de changer de clé ; si la recherche
        // elle-même échoue, on garde la clé (jamais de clé neuve à l'aveugle) et le prochain passage cherche à nouveau.
        let match: StripeRefundLike | null;
        try {
          match = await this.findStripeMatch(ctx.paymentIntentId, claimed.id);
        } catch {
          await this.scheduleRetry(claimed, ctx, now, false);
          return;
        }
        if (match != null) {
          await this.sync.applyStripeRefund({ ...claimed }, match, { paymentIntentId: ctx.paymentIntentId });
          return;
        }
        await this.scheduleRetry(claimed, ctx, now, true);
        return;
      }
      case "blocked":
        // Litige ouvert : la ligne attend (jamais FAILED, C3). L'essai ne compte pas, la clé change (l'ancienne rejouerait le refus).
        await this.transition({
          id: claimed.id,
          orgId: claimed.orgId,
          from: [RefundStatus.SUBMITTING],
          to: RefundStatus.BLOCKED,
          lockedUntil: claimed.lockedUntil,
          data: {
            blockReason: outcome.reason,
            attempts: ctx.attemptsBefore,
            keyAttempt: { increment: 1 },
            nextAttemptAt: new Date(now.getTime() + BLOCKED_RECHECK_MS),
            lockedUntil: null,
          },
          event: { kind: "BLOCKED", code: outcome.reason },
        });
        return;
      case "failed":
        await this.fail(claimed, outcome.code, true);
        return;
    }
  }

  // Nouvel essai silencieux : SUBMITTING redevient QUEUED, seuls les compteurs et l'échéance changent. Au dernier essai
  // autorisé la ligne passe FAILED RETRIES_EXHAUSTED. bumpKey : l'essai suivant utilise une clé neuve (C4).
  private async scheduleRetry(claimed: ClaimedRow, ctx: RowContext, now: Date, bumpKey: boolean): Promise<void> {
    if (ctx.attempts >= MAX_DISPATCH_ATTEMPTS) {
      await this.fail(claimed, RefundFailureCode.RETRIES_EXHAUSTED, bumpKey);
      return;
    }
    await this.transition({
      id: claimed.id,
      orgId: claimed.orgId,
      from: [RefundStatus.SUBMITTING],
      to: RefundStatus.QUEUED,
      lockedUntil: claimed.lockedUntil,
      data: {
        lockedUntil: null,
        nextAttemptAt: new Date(now.getTime() + nextAttemptDelayMs(ctx.attempts)),
        ...(bumpKey ? { keyAttempt: { increment: 1 } } : {}),
      },
    });
  }

  // État d'échec visible : code borné en base et dans l'événement FAILED (le web le traduit). La clé change : l'ancienne
  // rejouerait le même refus (C4).
  private async fail(claimed: ClaimedRow, code: RefundFailureCode, bumpKey: boolean): Promise<void> {
    await this.transition({
      id: claimed.id,
      orgId: claimed.orgId,
      from: [RefundStatus.SUBMITTING],
      to: RefundStatus.FAILED,
      lockedUntil: claimed.lockedUntil,
      data: { failureCode: code, lockedUntil: null, nextAttemptAt: null, ...(bumpKey ? { keyAttempt: { increment: 1 } } : {}) },
      event: { kind: "FAILED", code },
    });
  }

  private transition(args: RefundTransition): Promise<boolean> {
    return basePrisma.$transaction((tx) => this.writer.transition(tx, args));
  }

  // Rend le bail sans changer l'état (ligne qui n'est plus à envoyer), éventuellement avec une nouvelle échéance.
  private async release(claimed: ClaimedRow, nextAttemptAt?: Date): Promise<void> {
    await basePrisma.refund.updateMany({
      where: { id: claimed.id, orgId: claimed.orgId, lockedUntil: claimed.lockedUntil },
      data: { lockedUntil: null, ...(nextAttemptAt != null ? { nextAttemptAt } : {}) },
    });
  }
}
