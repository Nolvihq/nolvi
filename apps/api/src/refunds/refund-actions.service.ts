import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { basePrisma, forOrg } from "@nolvi/db";
import { STRIPE_CLIENT, type StripeLike } from "@nolvi/payments";
import { parisToday, RefundFailureCode, RefundStatus, type MarkRefundManualInput } from "@nolvi/shared";
import { isUUID } from "class-validator";
import { RefundDispatchService } from "./refund-dispatch.service";
import { RefundRowsWriter, type RefundTransition } from "./refund-rows.writer";
import { isLiveStripeRefund, isRetryableFailure } from "./refund-state";
import { RefundSyncService } from "./refund-sync.service";

// RefundActionsService : les deux actions de l'owner sur le remboursement d'un avoir (RFD-04, D-18, D-19).
//
// basePrisma revu ici (AGENTS.md : « un nouvel usage du client brut demande une revue ») : la ligne Refund est verrouillée
// par `SELECT ... FOR UPDATE` (gabarit $queryRaw paramétré, aucune concaténation, orgId EXPLICITE dans le where, car forOrg
// ne scope pas le SQL brut) dans une transaction non scopée, puis changée par RefundRowsWriter.transition, gardée par le
// statut de départ. Toutes les lectures passent par forOrg(orgId), et l'identifiant de l'avoir de l'URL n'est jamais
// utilisé comme clé d'écriture : la ligne est résolue d'abord (D-03, creditNoteId unique), puis verrouillée par son id.
// Aucun appel réseau sous le verrou : les vérifications Stripe se font avant.
// Marquer à la main ne déplace jamais d'argent : aucune méthode Stripe qui crée un remboursement n'est appelée ici (T-02-31).
// Journal : événements MANUAL_MARKED et RETRIED avec l'auteur (T-02-32), jamais d'identifiant ni de message Stripe (D-12).

// Forme d'un jour calendaire saisi par l'owner.
const CALENDAR_DAY = /^\d{4}-\d{2}-\d{2}$/;

// Statuts à partir desquels l'owner peut clore le remboursement à la main (D-19).
const MARKABLE_STATUSES: readonly RefundStatus[] = [RefundStatus.MANUAL_REQUIRED, RefundStatus.FAILED, RefundStatus.BLOCKED];

// Corps d'erreur : message français et clé i18n, que le filtre global traduit dans la langue de la requête.
function notFound(): NotFoundException {
  return new NotFoundException({ message: "Avoir introuvable dans l'organisation.", i18nKey: "api.refunds.not_found" });
}
function markNotAllowed(): ConflictException {
  return new ConflictException({
    message: "Ce remboursement ne peut plus être marqué comme fait à la main.",
    i18nKey: "api.refunds.mark_not_allowed",
  });
}
function retryNotAllowed(): ConflictException {
  return new ConflictException({
    message: "Ce remboursement ne peut pas être relancé.",
    i18nKey: "api.refunds.retry_not_allowed",
  });
}
function stateChanged(): ConflictException {
  return new ConflictException({
    message: "Le statut du remboursement a changé. Vérifiez-le avant de recommencer.",
    i18nKey: "api.refunds.state_changed",
  });
}
function stripeUnverifiable(): ConflictException {
  return new ConflictException({
    message: "Stripe ne répond pas : impossible de vérifier qu'aucun remboursement n'est parti. Réessayez plus tard.",
    i18nKey: "api.refunds.stripe_unverifiable",
  });
}
function dateOutOfRange(): BadRequestException {
  return new BadRequestException({
    message: "La date doit être comprise entre l'émission de l'avoir et aujourd'hui.",
    i18nKey: "api.refunds.date_out_of_range",
  });
}

// Ligne résolue par l'identifiant de l'avoir, avec ce qu'il faut pour interroger Stripe.
interface ResolvedRefund {
  id: string;
  status: RefundStatus;
  stripeRefundId: string | null;
  submitStartedAt: Date | null;
  failureCode: string | null;
  paymentIntentId: string | null;
  creditNoteIssuedAt: Date | null;
}

@Injectable()
export class RefundActionsService {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(STRIPE_CLIENT) private readonly stripe: StripeLike,
    @Inject(RefundRowsWriter) private readonly writer: RefundRowsWriter,
    @Inject(RefundSyncService) private readonly sync: RefundSyncService,
    @Inject(RefundDispatchService) private readonly dispatch: RefundDispatchService,
  ) {}

  // D-19 : l'owner déclare le remboursement fait hors Stripe. MANUAL_DONE est terminal : Nolvi n'enverra plus rien.
  async markManual(orgId: string, creditNoteId: string, userId: string, input: MarkRefundManualInput): Promise<void> {
    const row = await this.resolve(orgId, creditNoteId);
    if (!MARKABLE_STATUSES.includes(row.status)) throw markNotAllowed();
    // Date vérifiée avant toute vérification Stripe : une requête refusée ne doit rien annuler chez Stripe.
    const day = this.checkDay(input.date, row.creditNoteIssuedAt);
    await this.settleStripe(orgId, row);

    const done = await this.lockAndTransition(orgId, row.id, {
      from: MARKABLE_STATUSES,
      to: RefundStatus.MANUAL_DONE,
      data: {
        // Jour calendaire stocké à minuit UTC, comme la date d'un paiement manuel.
        manualDate: new Date(`${day}T00:00:00.000Z`),
        manualMethod: input.method,
        manualNote: input.note ?? null,
        manualByUserId: userId,
        nextAttemptAt: null,
        lockedUntil: null,
      },
      event: { kind: "MANUAL_MARKED", actorUserId: userId },
    });
    // La ligne a bougé entre la lecture et le verrou (envoi du dispatch, relance, webhook) : rien n'a été écrasé.
    if (!done) throw stateChanged();
  }

  // D-18 : l'owner relance un remboursement FAILED (hors ALREADY_REFUNDED). La ligne repart en file avec une clé d'idempotence
  // neuve, des essais remis à zéro et sans l'ancien id Stripe (C1) : un remboursement échoué ou annulé de Stripe n'est
  // jamais ré-adopté, la recherche de l'envoi suivant ne retient que les remboursements vivants. submitStartedAt est
  // conservé : le prochain envoi liste d'abord chez Stripe, c'est sans danger. Le remboursement part tout de suite.
  async retry(orgId: string, creditNoteId: string, userId: string): Promise<void> {
    const row = await this.resolve(orgId, creditNoteId);
    if (!isRetryableFailure(row.status, row.failureCode)) throw retryNotAllowed();
    // Un remboursement REQUIRES_ACTION est relu chez Stripe avant tout : annulé s'il attend encore le client, ignoré
    // s'il est déjà terminal, adopté (409) si le client a agi. Jamais de second remboursement tant que le premier peut payer.
    await this.cancelRequiresAction(orgId, row);

    const done = await this.lockAndTransition(orgId, row.id, {
      from: [RefundStatus.FAILED],
      to: RefundStatus.QUEUED,
      data: {
        keyAttempt: { increment: 1 },
        attempts: 0,
        failureCode: null,
        stripeRefundId: null,
        nextAttemptAt: new Date(),
        lockedUntil: null,
      },
      event: { kind: "RETRIED", actorUserId: userId },
    });
    if (!done) throw stateChanged();
    // Après le commit, sans lever : ce qui ne part pas ici est repris par le cron d'envoi.
    await this.dispatch.dispatchOne(orgId, row.id);
  }

  // Ligne du remboursement de l'avoir, ou 404 : identifiant invalide, avoir d'une autre org, id qui n'est pas celui d'un
  // avoir, avoir sans ligne. Toutes ces réponses sont identiques (aucune fuite entre organisations).
  private async resolve(orgId: string, creditNoteId: string): Promise<ResolvedRefund> {
    if (!isUUID(creditNoteId)) throw notFound();
    const scoped = forOrg(orgId);
    const creditNote = await scoped.invoice.findFirst({ where: { id: creditNoteId, docType: "CREDIT_NOTE" }, select: { issuedAt: true } });
    if (creditNote == null) throw notFound();
    const row = await scoped.refund.findFirst({
      where: { creditNoteId },
      select: {
        id: true,
        status: true,
        stripeRefundId: true,
        submitStartedAt: true,
        failureCode: true,
        payment: { select: { stripePaymentIntentId: true } },
      },
    });
    if (row == null) throw notFound();
    return {
      id: row.id,
      status: row.status,
      stripeRefundId: row.stripeRefundId,
      submitStartedAt: row.submitStartedAt,
      failureCode: row.failureCode,
      paymentIntentId: row.payment?.stripePaymentIntentId ?? null,
      creditNoteIssuedAt: creditNote.issuedAt,
    };
  }

  // Jour AAAA-MM-JJ de la saisie, borné entre l'émission de l'avoir et aujourd'hui (Europe/Paris, comme le marquage payé).
  // Le DTO accepte aussi les formes ISO ordinale, semaine et basique, qui ne sont pas un jour AAAA-MM-JJ (WR-01) : la forme
  // et l'existence du jour au calendrier sont vérifiées ici, avant les bornes et avant tout appel Stripe.
  private checkDay(date: string, issuedAt: Date | null): string {
    const day = date.slice(0, 10);
    if (!CALENDAR_DAY.test(day)) throw dateOutOfRange();
    const parsed = new Date(`${day}T00:00:00.000Z`);
    // Les dépassements de calendrier (30 février) sont reportés par Date au mois suivant : l'aller-retour les démasque.
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) throw dateOutOfRange();
    if (day > parisToday(new Date())) throw dateOutOfRange();
    if (issuedAt != null && day < parisToday(issuedAt)) throw dateOutOfRange();
    return day;
  }

  // Aucun remboursement vivant ne doit rester chez Stripe quand la ligne est close à la main (T-02-31). Lectures et
  // annulations AVANT le verrou (jamais de réseau sous FOR UPDATE).
  //  - FAILED, envoi commencé, aucun id Stripe : l'issue de l'envoi est inconnue. On cherche ; un remboursement vivant est
  //    adopté (la ligne reflète Stripe) et l'owner est prévenu que son statut a changé ;
  //  - FAILED REQUIRES_ACTION avec un id Stripe : voir cancelRequiresAction (lecture Stripe d'abord, quatre issues).
  // Stripe en erreur : on ne devine pas, l'owner réessaie plus tard (stripe_unverifiable).
  private async settleStripe(orgId: string, row: ResolvedRefund): Promise<void> {
    if (row.status !== RefundStatus.FAILED) return;
    if (row.stripeRefundId == null) {
      if (row.submitStartedAt == null || row.paymentIntentId == null) return;
      const found = await this.findLiveRefund(row.paymentIntentId, row.id);
      if (found != null) {
        await this.sync.applyStripeRefund({ id: row.id, orgId }, found, { paymentIntentId: row.paymentIntentId });
        throw stateChanged();
      }
      return;
    }
    await this.cancelRequiresAction(orgId, row);
  }

  // Une ligne FAILED REQUIRES_ACTION garde un code qui peut dater : depuis, le remboursement Stripe a pu être terminé par
  // le client, abandonné par Stripe ou rester en attente. Stripe ne sait annuler qu'un remboursement `requires_action`,
  // alors on le relit AVANT d'agir (jamais sous le verrou), avec quatre issues :
  //  - lecture impossible : stripe_unverifiable, la ligne ne change pas ;
  //  - `failed` ou `canceled` : rien à annuler, l'appelant clôt ou relance la ligne ;
  //  - `requires_action` : on l'annule, puis l'appelant continue (un second appel, après un verrou refusé, retombe sur
  //    `canceled` et n'annule donc pas deux fois) ;
  //  - `pending`, `succeeded` ou inconnu : le client a agi et le remboursement est vivant. La ligne adopte l'état Stripe et
  //    l'owner est prévenu (state_changed) : ni annulation, ni nouvel envoi, ni clôture à la main, sinon le client serait
  //    remboursé deux fois (D-18, D-19, T-02-41).
  private async cancelRequiresAction(orgId: string, row: ResolvedRefund): Promise<void> {
    if (row.status !== RefundStatus.FAILED || row.failureCode !== RefundFailureCode.REQUIRES_ACTION || row.stripeRefundId == null) return;
    let current;
    try {
      current = await this.stripe.refunds.retrieve(row.stripeRefundId);
    } catch {
      throw stripeUnverifiable();
    }
    if (!isLiveStripeRefund(current)) return;
    if (current.status === "requires_action") {
      try {
        await this.stripe.refunds.cancel(row.stripeRefundId);
      } catch {
        throw stripeUnverifiable();
      }
      return;
    }
    if (row.paymentIntentId == null) throw stripeUnverifiable();
    await this.sync.applyStripeRefund({ id: row.id, orgId }, current, { paymentIntentId: row.paymentIntentId });
    throw stateChanged();
  }

  // Verrou de la ligne puis changement d'état gardé, dans une même transaction (T-02-29, T-02-31). false : la ligne a bougé.
  private lockAndTransition(orgId: string, rowId: string, change: Omit<RefundTransition, "id" | "orgId">): Promise<boolean> {
    return basePrisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Refund"
        WHERE "id" = ${rowId} AND "orgId" = ${orgId}
        FOR UPDATE`;
      if (locked.length === 0) throw notFound();
      return this.writer.transition(tx, { ...change, id: rowId, orgId });
    });
  }

  private async findLiveRefund(paymentIntentId: string, refundId: string) {
    try {
      return await this.dispatch.findStripeMatch(paymentIntentId, refundId);
    } catch {
      throw stripeUnverifiable();
    }
  }
}
