import { Injectable } from "@nestjs/common";
import type { Prisma } from "@kessel/db";
import { applyEvents, boundPaReason, type LifecycleCode, type PaEvent, type PaEventKind, type TransmissionCoarseStatus } from "@kessel/einvoicing";

// TransmissionEventsWriter : écriture idempotente de l'historique d'une transmission et du statut qui en dérive.
// Partagé par l'envoi (06-05, événements renvoyés à l'acceptation ou retrouvés après une réponse perdue) et par le
// relevé (06-06). Toutes les méthodes travaillent dans la transaction de l'appelant (non scopée par forOrg) : orgId est
// donc explicite dans chaque where et chaque data. Aucun appel réseau, aucun journal.

type InvoiceTransmissionEventKind = "QUEUED" | "FILE_FROZEN" | "SENT" | "FAILED" | "RETRIED" | "PA_LIFECYCLE" | "PA_REJECTED" | "PA_OTHER";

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

const PA_KIND_TO_EVENT_KIND: Record<PaEventKind, InvoiceTransmissionEventKind> = {
  LIFECYCLE: "PA_LIFECYCLE",
  PLATFORM_REJECTED: "PA_REJECTED",
  OTHER: "PA_OTHER",
};

// Cycle de vie de rejet (213) ou de refus (210) : seuls ces événements portent le motif affiché.
const REASON_BEARING_CODES: readonly string[] = ["210", "213"];

function parseOccurredAt(value: string): Date {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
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

  // Insère les événements de la PA encore inconnus (unique transmissionId + paEventId), puis replie applyEvents sur ces
  // seuls événements neufs : rejouer un ancien événement ne fait jamais reculer le code de cycle de vie.
  async applyPaEvents(tx: Prisma.TransactionClient, ref: TransmissionRef, events: PaEvent[]): Promise<void> {
    if (events.length === 0) return;
    const { orgId, transmissionId } = ref;

    const known = await tx.invoiceTransmissionEvent.findMany({
      where: { orgId, transmissionId, paEventId: { in: events.map((event) => event.paEventId) } },
      select: { paEventId: true },
    });
    const knownIds = new Set(known.map((row) => row.paEventId));
    const fresh = events
      .filter((event) => !knownIds.has(event.paEventId))
      .sort((a, b) => (BigInt(a.paEventId) < BigInt(b.paEventId) ? -1 : BigInt(a.paEventId) > BigInt(b.paEventId) ? 1 : 0));
    if (fresh.length === 0) return;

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
        occurredAt: parseOccurredAt(event.occurredAt),
      })),
    });

    const current = await tx.invoiceTransmission.findFirst({
      where: { id: transmissionId, orgId },
      select: { status: true, lifecycleCode: true },
    });
    if (!current) return;

    const next = applyEvents(
      { status: current.status as TransmissionCoarseStatus, lifecycleCode: current.lifecycleCode as LifecycleCode | null },
      fresh,
    );
    const lastReason = [...fresh].reverse().find((event) => bearsReason(event) && boundPaReason(event.reason) !== null);
    const lastOccurredAt = fresh.map((event) => parseOccurredAt(event.occurredAt)).reduce((a, b) => (a > b ? a : b));

    await tx.invoiceTransmission.updateMany({
      where: { id: transmissionId, orgId },
      data: {
        status: next.status,
        lifecycleCode: next.lifecycleCode,
        lastEventAt: lastOccurredAt,
        ...(lastReason ? { paReason: boundPaReason(lastReason.reason) } : {}),
      },
    });
  }
}
