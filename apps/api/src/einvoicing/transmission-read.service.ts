import { Injectable } from "@nestjs/common";
import { forOrg } from "@kessel/db";
import { hasIssuedCreditNote, isNonRetryableFailureReason } from "./transmission-failure";
import {
  TRANSMISSION_LIFECYCLE_CODES,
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

    const [connection, events] = await Promise.all([
      scoped.eInvoiceConnection.findFirst({ select: { status: true } }),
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
