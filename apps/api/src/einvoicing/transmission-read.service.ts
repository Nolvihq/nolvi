import { Injectable } from "@nestjs/common";
import { forOrg } from "@kessel/db";
import { isNonResendableNoticeCode } from "./collection-notice";
import { hasIssuedCreditNote, isNonRetryableFailureReason } from "./transmission-failure";
import {
  TRANSMISSION_LIFECYCLE_CODES,
  type InvoiceCollectionDto,
  type InvoiceTransmissionBadgeDto,
  type InvoiceTransmissionDetailDto,
  type InvoiceTransmissionEventDto,
  type InvoiceTransmissionLookupDto,
  type InvoiceTransmissionStatus,
  type TransmissionEventKind,
  type TransmissionLifecycleCode,
} from "@kessel/shared";

// TransmissionReadService : lectures de la transmission pour le web (EINV-03, D-11, D-12). Le web affiche ce que l'API
// dérive, sans recalcul. Toutes les lectures passent par forOrg(orgId) : une facture d'une autre org est introuvable.
// Aucun DTO ne porte l'identifiant interne de la PA ni le code brut d'un événement (champs absents du mappage).

// Borne de l'historique renvoyé (T-06-526 : une facture ne renvoie jamais un historique sans fin).
const MAX_EVENTS = 200;

export interface TransmissionBadgeSource {
  status: string;
  lifecycleCode: string | null;
  reasonCode: string | null;
}

// Notice d'encaissement lue pour dériver l'état (aucune donnée de montant : le web n'en a pas besoin).
export interface CollectionNoticeSource {
  status: string;
  attempts: number;
  nextAttemptAt: Date | null;
  lastErrorCode: string | null;
}

// Transmissions qui n'attendront jamais d'encaissement côté PA.
const NO_COLLECTION_STATUSES: readonly string[] = ["REJECTED", "REFUSED", "NOT_APPLICABLE"];

// État d'encaissement affiché (D-05, UI-SPEC S4). Pur : l'écho 212 de la PA vient des événements stockés, jamais de
// transmission.lifecycleCode (dernier code gagnant : un 205 postérieur l'écraserait, RESEARCH Pitfall 3).
// Une transmission FAILED que le renvoi ne peut plus relancer (canRetry faux) ne sera jamais déposée : aucune attente
// d'encaissement n'est affichée (WR-06). Une FAILED renvoyable peut encore être déposée, l'attente reste affichée.
export function collectionState(
  transmission: { status: string; canRetry?: boolean },
  notice: CollectionNoticeSource | null,
  has212: boolean,
): InvoiceCollectionDto | null {
  const state = (value: InvoiceCollectionDto["state"], nextAttemptAt: Date | null = null, canResend = false) => ({
    state: value,
    nextAttemptAt: nextAttemptAt?.toISOString() ?? null,
    canResend,
  });
  if (has212) return state("CONFIRMED");
  if (!notice || notice.status === "NOT_DUE" || NO_COLLECTION_STATUSES.includes(transmission.status)) return null;
  if (transmission.status === "FAILED" && transmission.canRetry !== true) return null;

  const deposited = transmission.status === "DEPOSITED";
  switch (notice.status) {
    case "FAILED":
      return state("FAILED", null, deposited && !isNonResendableNoticeCode(notice.lastErrorCode));
    case "SENT":
      return state("SENT");
    default:
      if (!deposited) return state("WAITING_DEPOSIT");
      if (notice.attempts > 0 && notice.lastErrorCode !== null) return state("RETRYING", notice.nextAttemptAt);
      return state("QUEUED");
  }
}

function toLifecycleCode(value: string | null): TransmissionLifecycleCode | null {
  return TRANSMISSION_LIFECYCLE_CODES.find((code) => code === value) ?? null;
}

@Injectable()
export class TransmissionReadService {
  // Pastille : connectionBlocked est vrai si la connexion manque ou n'est pas ACTIVE (l'owner doit la rétablir).
  // Statique : la liste des factures réutilise la même règle sans injection (InvoicesReadService).
  static toBadge(row: TransmissionBadgeSource, connectionStatus: string | null): InvoiceTransmissionBadgeDto {
    return {
      status: row.status as InvoiceTransmissionStatus,
      lifecycleCode: toLifecycleCode(row.lifecycleCode),
      reasonCode: row.reasonCode as InvoiceTransmissionBadgeDto["reasonCode"],
      connectionBlocked: connectionStatus !== "ACTIVE",
    };
  }

  // null : la facture n'existe pas dans l'org (404 côté contrôleur). Sinon { transmission } (null sans transmission).
  async lookup(orgId: string, invoiceId: string): Promise<InvoiceTransmissionLookupDto | null> {
    const invoice = await forOrg(orgId).invoice.findFirst({ where: { id: invoiceId }, select: { id: true } });
    if (!invoice) return null;
    return { transmission: await this.getForInvoice(orgId, invoiceId) };
  }

  async getForInvoice(orgId: string, invoiceId: string): Promise<InvoiceTransmissionDetailDto | null> {
    const scoped = forOrg(orgId);
    const transmission = await scoped.invoiceTransmission.findFirst({ where: { invoiceId } });
    if (!transmission) return null;

    const [connection, notice, echo212, events] = await Promise.all([
      scoped.eInvoiceConnection.findFirst({ select: { status: true } }),
      scoped.invoiceCollectionNotice.findFirst({
        where: { transmissionId: transmission.id },
        select: { status: true, attempts: true, nextAttemptAt: true, lastErrorCode: true },
      }),
      scoped.invoiceTransmissionEvent.findFirst({
        where: { transmissionId: transmission.id, kind: "PA_LIFECYCLE", lifecycleCode: "212" },
        select: { id: true },
      }),
      scoped.invoiceTransmissionEvent.findMany({
        where: { transmissionId: transmission.id },
        orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
        take: MAX_EVENTS,
        select: { id: true, kind: true, lifecycleCode: true, reason: true, occurredAt: true },
      }),
    ]);

    // Facture déjà créditée : pas de renvoi (l'avoir n'a pas été transmis, voir hasIssuedCreditNote).
    const retryable =
      transmission.status === "FAILED" &&
      transmission.paInvoiceId === null &&
      !isNonRetryableFailureReason(transmission.reasonCode) &&
      !(await hasIssuedCreditNote(orgId, invoiceId));

    return {
      ...TransmissionReadService.toBadge(transmission, connection?.status ?? null),
      id: transmission.id,
      invoiceId: transmission.invoiceId,
      frozenSha256: transmission.frozenSha256,
      paReason: transmission.paReason,
      lastEventAt: transmission.lastEventAt?.toISOString() ?? null,
      // Renvoi permis : la PA n'a jamais accepté le fichier (D-11) ; sinon la correction passe par un avoir.
      // CONNECTION_REPLACED et FILE_ALTERED : jamais de renvoi (transmission-failure).
      canRetry: retryable,
      collection: collectionState({ status: transmission.status, canRetry: retryable }, notice, echo212 !== null),
      events: events.map(
        (event): InvoiceTransmissionEventDto => ({
          id: event.id,
          kind: event.kind as TransmissionEventKind,
          lifecycleCode: toLifecycleCode(event.lifecycleCode),
          reason: event.reason,
          occurredAt: event.occurredAt.toISOString(),
        }),
      ),
    };
  }
}
