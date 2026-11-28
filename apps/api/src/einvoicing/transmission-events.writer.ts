import { Injectable } from "@nestjs/common";
import type { Prisma } from "@kessel/db";
import {
  applyEvents,
  boundPaReason,
  isTerminalTransmissionStatus,
  type LifecycleCode,
  type PaEvent,
  type PaEventKind,
  type TransmissionCoarseStatus,
} from "@kessel/einvoicing";

// TransmissionEventsWriter : écriture idempotente de l'historique d'une transmission et du statut qui en dérive.
// Partagé par l'envoi (06-05, événements renvoyés à l'acceptation ou retrouvés après une réponse perdue) et par le
// relevé (06-06). Toutes les méthodes travaillent dans la transaction de l'appelant (non scopée par forOrg) : orgId est
// donc explicite dans chaque where et chaque data. Aucun appel réseau, aucun journal.

type InvoiceTransmissionEventKind =
  | "QUEUED"
  | "FILE_FROZEN"
  | "SENT"
  | "FAILED"
  | "RETRIED"
  | "PA_LIFECYCLE"
  | "PA_REJECTED"
  | "PA_OTHER"
  | "COLLECTION_QUEUED"
  | "COLLECTION_SENT"
  | "COLLECTION_RETRYING"
  | "COLLECTION_FAILED";

// Événement propre à Kessel (paEventId nul : plusieurs NULL sont admis par l'unicité).
export interface KesselEventInput {
  orgId: string;
  transmissionId: string;
  kind: Exclude<InvoiceTransmissionEventKind, "PA_LIFECYCLE" | "PA_REJECTED" | "PA_OTHER">;
  // Code machine (jamais une phrase) : le web le traduit.
  reason?: string;
  at: Date;
}

export interface TransmissionRef {
  orgId: string;
  transmissionId: string;
}

const EVENT_KIND_TO_PA_KIND: Partial<Record<InvoiceTransmissionEventKind, PaEventKind>> = {
  PA_LIFECYCLE: "LIFECYCLE",
  PA_REJECTED: "PLATFORM_REJECTED",
  PA_OTHER: "OTHER",
};

const PA_KIND_TO_EVENT_KIND: Record<PaEventKind, InvoiceTransmissionEventKind> = {
  LIFECYCLE: "PA_LIFECYCLE",
  PLATFORM_REJECTED: "PA_REJECTED",
  OTHER: "PA_OTHER",
};

// Cycle de vie de rejet (213) ou de refus (210) : seuls ces événements portent le motif affiché.
const REASON_BEARING_CODES: readonly string[] = ["210", "213"];

// Date donnée par la PA, ou null si elle est illisible : jamais une date inventée ici (06 POSTFIX M2).
function parseOccurredAt(value: string): Date | null {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function latestDate(dates: readonly Date[]): Date | null {
  return dates.reduce<Date | null>((latest, date) => (latest === null || date > latest ? date : latest), null);
}

function bearsReason(event: PaEvent): boolean {
  return event.kind === "PLATFORM_REJECTED" || (event.lifecycleCode !== null && REASON_BEARING_CODES.includes(event.lifecycleCode));
}

@Injectable()
export class TransmissionEventsWriter {
  async appendKesselEvent(tx: Prisma.TransactionClient, input: KesselEventInput): Promise<void> {
    await tx.invoiceTransmissionEvent.create({
      data: {
        orgId: input.orgId,
        transmissionId: input.transmissionId,
        kind: input.kind,
        reason: input.reason ?? null,
        occurredAt: input.at,
      },
    });
  }

  // Insère les événements de la PA encore inconnus (unique transmissionId + paEventId), puis replie applyEvents sur
  // TOUT l'historique stocké (trié par identifiant PA) : un événement ancien arrivé en retard ne fait jamais reculer le
  // code de cycle de vie. La ligne est verrouillée (FOR UPDATE) pour sérialiser deux rédacteurs concurrents (relevé,
  // rattrapage, envoi), et l'écriture est conditionnée au statut lu : un état terminal n'est jamais écrasé.
  async applyPaEvents(tx: Prisma.TransactionClient, ref: TransmissionRef, events: PaEvent[]): Promise<void> {
    if (events.length === 0) return;
    const { orgId, transmissionId } = ref;

    await tx.$queryRaw`SELECT "id" FROM "InvoiceTransmission" WHERE "id" = ${transmissionId} AND "orgId" = ${orgId} FOR UPDATE`;

    const known = await tx.invoiceTransmissionEvent.findMany({
      where: { orgId, transmissionId, paEventId: { in: events.map((event) => event.paEventId) } },
      select: { paEventId: true },
    });
    const knownIds = new Set(known.map((row) => row.paEventId));
    const fresh = events
      .filter((event) => !knownIds.has(event.paEventId))
      .sort((a, b) => (BigInt(a.paEventId) < BigInt(b.paEventId) ? -1 : BigInt(a.paEventId) > BigInt(b.paEventId) ? 1 : 0));
    // Aucun événement nouveau : rien à replier, la transmission est déjà à jour de ce que la PA a envoyé.
    if (fresh.length === 0) return;

    // Date de réception de ce passage : colonne occurredAt NOT NULL (pas de migration, D-05), donc un événement dont la
    // date PA est illisible est daté par sa réception dans Kessel. Cette date ne nourrit jamais lastEventAt (06 POSTFIX M2).
    const receivedAt = new Date();
    await tx.invoiceTransmissionEvent.createMany({
      skipDuplicates: true,
      data: fresh.map((event) => ({
        orgId,
        transmissionId,
        kind: PA_KIND_TO_EVENT_KIND[event.kind],
        paEventId: event.paEventId,
        lifecycleCode: event.lifecycleCode,
        rawCode: event.rawCode,
        reason: boundPaReason(event.reason),
        occurredAt: parseOccurredAt(event.occurredAt) ?? receivedAt,
      })),
    });

    const current = await tx.invoiceTransmission.findFirst({
      where: { id: transmissionId, orgId },
      select: { status: true, lifecycleCode: true, lastEventAt: true },
    });
    // Transmission disparue entre le verrou et la lecture : rien à mettre à jour, les événements insérés suivent leur ligne.
    if (!current) return;

    const history = await tx.invoiceTransmissionEvent.findMany({
      where: { orgId, transmissionId, paEventId: { not: null } },
      select: { kind: true, paEventId: true, lifecycleCode: true, rawCode: true },
    });
    const storedEvents: PaEvent[] = history.flatMap((row) => {
      const kind = EVENT_KIND_TO_PA_KIND[row.kind];
      if (kind === undefined || row.paEventId === null) return [];
      return [
        {
          kind,
          paEventId: row.paEventId,
          lifecycleCode: row.lifecycleCode as LifecycleCode | null,
          rawCode: row.rawCode ?? "",
          paInvoiceId: "",
          occurredAt: "",
          reason: null,
        },
      ];
    });
    const currentStatus = current.status as TransmissionCoarseStatus;
    const next = applyEvents({ status: currentStatus, lifecycleCode: current.lifecycleCode as LifecycleCode | null }, storedEvents);
    const lastReason = [...fresh].reverse().find((event) => bearsReason(event) && boundPaReason(event.reason) !== null);
    // lastEventAt (06 POSTFIX M3) : maximum de la valeur stockée et des dates PA lisibles des événements nouveaux, donc un
    // événement ancien arrivé en retard ne le fait jamais reculer ; sans date lisible, la colonne n'est pas écrite.
    const readable = fresh.flatMap((event) => parseOccurredAt(event.occurredAt) ?? []);
    const lastEventAt = latestDate(current.lastEventAt === null ? readable : [current.lastEventAt, ...readable]);

    await tx.invoiceTransmission.updateMany({
      // Comparaison-échange sur le statut lu : un statut terminal posé entre-temps (échec d'envoi, remplacement de compte) est conservé.
      // Si elle perd (zéro ligne touchée), un statut terminal ou un rédacteur concurrent a gagné : les événements insérés
      // ci-dessus restent. Pour un statut terminal c'est définitif (applyEvents ne le change jamais) ; sinon le prochain
      // événement de cette transmission replie de nouveau tout l'historique stocké et rattrape le statut.
      where: { id: transmissionId, orgId, status: currentStatus },
      data: {
        status: next.status,
        lifecycleCode: next.lifecycleCode,
        ...(lastEventAt === null ? {} : { lastEventAt }),
        ...(lastReason && !isTerminalTransmissionStatus(currentStatus) ? { paReason: boundPaReason(lastReason.reason) } : {}),
      },
    });
  }
}
