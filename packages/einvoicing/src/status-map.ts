// status-map.ts : statut grossier d'une transmission, dérivé des événements de la PA (D-06).
//
// Fonction PURE et monotone. La PA dit « not a state machine » : on ne suppose aucun ordre hors
// l'identifiant d'événement croissant. Un code inconnu ne change rien et ne lève jamais.

import type { LifecycleCode, PaEvent } from "./pa-port";

// Même union que InvoiceTransmissionStatus (@kessel/shared) : l'API les affecte l'un à l'autre.
export type TransmissionCoarseStatus =
  | "PENDING"
  | "SUBMITTING"
  | "SUBMITTED"
  | "DEPOSITED"
  | "REJECTED"
  | "REFUSED"
  | "FAILED"
  | "NOT_APPLICABLE";

export interface TransmissionState {
  status: TransmissionCoarseStatus;
  lifecycleCode: LifecycleCode | null;
}

const TERMINAL_STATUSES: readonly TransmissionCoarseStatus[] = ["REJECTED", "REFUSED", "FAILED", "NOT_APPLICABLE"];

export function isTerminalTransmissionStatus(status: TransmissionCoarseStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

export function applyEvent(state: TransmissionState, event: Pick<PaEvent, "kind" | "lifecycleCode">): TransmissionState {
  if (event.kind === "LIFECYCLE") {
    if (event.lifecycleCode === "213") return { status: "REJECTED", lifecycleCode: "213" };
    if (event.lifecycleCode === "210") return { status: "REFUSED", lifecycleCode: "210" };
    if (event.lifecycleCode === "200") return { status: "DEPOSITED", lifecycleCode: "200" };
  }
  if (event.kind === "PLATFORM_REJECTED") return { status: "REJECTED", lifecycleCode: state.lifecycleCode };
  return state;
}

// Trie par identifiant d'événement PA croissant (copie : l'entrée n'est pas mutée) puis replie applyEvent.
export function applyEvents(state: TransmissionState, events: PaEvent[]): TransmissionState {
  const sorted = [...events].sort((a, b) => {
    const diff = BigInt(a.paEventId) - BigInt(b.paEventId);
    return diff < 0n ? -1 : diff > 0n ? 1 : 0;
  });
  return sorted.reduce(applyEvent, state);
}
