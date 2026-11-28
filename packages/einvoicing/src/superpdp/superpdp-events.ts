import { boundPaReason, LIFECYCLE_CODES } from "../pa-port";
import type { LifecycleCode, PaEvent } from "../pa-port";
import { paEventSchema, paId, type PaEventWire } from "./superpdp.schemas";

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

const UNREADABLE_EVENT_CODE = "kessel:unreadable";

export interface TolerantPaEvents {
  events: PaEvent[];
  // Plus grand identifiant lisible de la page, y compris celui d'un événement illisible : le curseur peut le dépasser.
  maxId: number | null;
  unreadable: number;
}

// Un événement illisible (date, borne, forme) ne bloque pas la page : il devient un événement OTHER à identifiant
// conservé (le curseur avance, le statut ne change pas). Sa date est vide : Kessel la remplace par sa date de réception
// pour la ligne stockée, et elle ne déplace jamais la date du dernier événement de la transmission. Sans identifiant
// lisible il est écarté, mais compté.
export function toTolerantPaEvents(items: unknown[]): TolerantPaEvents {
  const events: PaEvent[] = [];
  let maxId: number | null = null;
  let unreadable = 0;

  for (const item of items) {
    const parsed = paEventSchema.safeParse(item);
    if (parsed.success) {
      events.push(toPaEvent(parsed.data));
      maxId = maxId === null ? parsed.data.id : Math.max(maxId, parsed.data.id);
      continue;
    }

    unreadable += 1;
    const record = typeof item === "object" && item !== null ? (item as Record<string, unknown>) : {};
    const id = paId.safeParse(record.id);
    if (!id.success) continue;
    const invoiceId = paId.safeParse(record.invoice_id);
    maxId = maxId === null ? id.data : Math.max(maxId, id.data);
    events.push({
      paEventId: String(id.data),
      paInvoiceId: invoiceId.success ? String(invoiceId.data) : "0",
      occurredAt: "",
      kind: "OTHER",
      lifecycleCode: null,
      rawCode: UNREADABLE_EVENT_CODE,
      reason: null,
    });
  }
  return { events, maxId, unreadable };
}
