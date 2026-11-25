import { boundPaReason, LIFECYCLE_CODES } from "../pa-port";
import type { LifecycleCode, PaEvent } from "../pa-port";
import type { PaEventWire } from "./superpdp.schemas";

// Traduction d'un événement SUPER PDP vers l'événement NEUTRE du port (D-04) : le vocabulaire de la PA (fr:, api:, ppf:)
// s'arrête ici. rawCode est conservé pour l'audit et n'est jamais affiché.

// Événements internes SUPER PDP qui signifient que la plateforme a rejeté le fichier (pas un statut DGFiP).
const PLATFORM_REJECTION_CODES = new Set(["api:invalid", "api:rejected"]);

const FR_LIFECYCLE_PATTERN = /^fr:(\d{3})$/;

function toLifecycleCode(rawCode: string): LifecycleCode | null {
  const digits = FR_LIFECYCLE_PATTERN.exec(rawCode)?.[1];
  return LIFECYCLE_CODES.find((code) => code === digits) ?? null;
}

// Premier motif non vide parmi details[].reason, data.reason, status_text ; donnée tierce donc bornée.
function pickReason(event: PaEventWire): string | null {
  const candidates = [...(event.details ?? []).map((detail) => detail.reason), event.data?.reason, event.status_text];
  for (const candidate of candidates) {
    const bounded = boundPaReason(candidate);
    if (bounded !== null) return bounded;
  }
  return null;
}

export function toPaEvent(event: PaEventWire): PaEvent {
  const lifecycleCode = toLifecycleCode(event.status_code);
  const kind = lifecycleCode
    ? "LIFECYCLE"
    : PLATFORM_REJECTION_CODES.has(event.status_code)
      ? "PLATFORM_REJECTED"
      : "OTHER";
  return {
    paEventId: String(event.id),
    paInvoiceId: String(event.invoice_id),
    occurredAt: event.created_at,
    kind,
    lifecycleCode,
    rawCode: event.status_code,
    reason: pickReason(event),
  };
}
