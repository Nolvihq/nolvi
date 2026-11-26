import type {
  CollectionNoticeState,
  InvoiceCollectionDto,
  InvoiceTransmissionBadgeDto,
  InvoiceTransmissionEventDto,
  InvoiceTransmissionStatus,
} from "@kessel/shared";

// Fonctions pures d'affichage de la transmission à la plateforme agréée (06-UI-SPEC S4a, S4c, S6, D-06, D-12).
// Le serveur reste l'autorité : on lit le DTO, on ne recalcule ni statut, ni périmètre, ni droit de renvoi.
// Aucun `t()` à la portée du module : les tables rendent des clés `einvoicing:...`, résolues à l'appel.

export type Hue = "neutral" | "progress" | "info" | "success" | "attention" | "failure";

// Teintes des pastilles (table Color de l'UI-SPEC) : aucune teinte nouvelle, la couleur n'est jamais seule.
export const TRANSMISSION_HUE_CLASS: Record<Hue, string> = {
  neutral: "bg-slate-100 text-slate-700",
  progress: "bg-yellow-100 text-yellow-700",
  info: "bg-blue-100 text-blue-700",
  success: "bg-green-100 text-green-700",
  attention: "bg-amber-100 text-amber-700",
  failure: "bg-red-100 text-red-700",
};

// Marqueur de l'historique : même teinte que la pastille, en plein ; les événements propres à Kessel restent gris.
export const TRANSMISSION_MARKER_CLASS: Record<Hue, string> = {
  neutral: "bg-slate-400",
  progress: "bg-yellow-500",
  info: "bg-blue-500",
  success: "bg-green-500",
  attention: "bg-amber-500",
  failure: "bg-red-500",
};

export const KESSEL_EVENT_MARKER_CLASS = "bg-slate-300";

const REFETCH_INTERVAL_MS = 30_000; // le cron serveur relève toutes les 2 minutes : 30 s suffit (S6, A-20)
const TIMELINE_CAP = 5;

const LIFECYCLE_KEYS: Record<string, string> = {
  "200": "einvoicing:lifecycle.deposited",
  "201": "einvoicing:lifecycle.issued_by_platform",
  "202": "einvoicing:lifecycle.received",
  "203": "einvoicing:lifecycle.made_available",
  "204": "einvoicing:lifecycle.acknowledged",
  "205": "einvoicing:lifecycle.accepted",
  "206": "einvoicing:lifecycle.partly_accepted",
  "207": "einvoicing:lifecycle.disputed",
  "208": "einvoicing:lifecycle.on_hold",
  "209": "einvoicing:lifecycle.completed",
  "210": "einvoicing:lifecycle.refused",
  "211": "einvoicing:lifecycle.payment_sent",
  "212": "einvoicing:lifecycle.collected",
  "213": "einvoicing:lifecycle.rejected",
};

const LIFECYCLE_HUES: Record<string, Hue> = {
  "200": "success",
  "201": "info",
  "202": "info",
  "203": "info",
  "204": "info",
  "205": "success",
  "206": "attention",
  "207": "attention",
  "208": "attention",
  "209": "success",
  "210": "failure",
  "211": "success",
  "212": "success",
  "213": "failure",
};

const UNKNOWN_KEY = "einvoicing:lifecycle.unknown";
const DEPOSITED_CODE = "200";

function has(table: Record<string, unknown>, code: string | null): code is string {
  return code !== null && Object.prototype.hasOwnProperty.call(table, code);
}

// Un code inconnu n'est jamais affiché brut : libellé générique (aucun code dans le DOM).
export function lifecycleKey(code: string | null): string {
  return has(LIFECYCLE_KEYS, code) ? (LIFECYCLE_KEYS[code] as string) : UNKNOWN_KEY;
}

export function lifecycleHue(code: string | null): Hue {
  return has(LIFECYCLE_HUES, code) ? (LIFECYCLE_HUES[code] as Hue) : "neutral";
}

export interface TransmissionBadge {
  labelKey: string;
  hue: Hue;
}

const FAILED_BADGES: Record<string, TransmissionBadge> = {
  PRECHECK: { labelKey: "einvoicing:status.failed_precheck", hue: "attention" },
  RETRIES_EXHAUSTED: { labelKey: "einvoicing:status.failed_exhausted", hue: "failure" },
  FILE_NOT_READY: { labelKey: "einvoicing:status.failed_file", hue: "attention" },
  FILE_ALTERED: { labelKey: "einvoicing:status.failed_altered", hue: "failure" },
  CONNECTION_REPLACED: { labelKey: "einvoicing:status.failed_replaced", hue: "attention" },
};

const PUBLIC_ENTITY_REASON = "PUBLIC_ENTITY";
const PUBLIC_MANUAL_BADGE: TransmissionBadge = { labelKey: "einvoicing:status.public_manual", hue: "attention" };

const UNKNOWN_BADGE: TransmissionBadge = { labelKey: UNKNOWN_KEY, hue: "neutral" };

// Table fermée statut vers pastille (S4a). Un refus synchrone de la PA (PRECHECK) n'est jamais « Rejetée ».
export function transmissionBadge(dto: InvoiceTransmissionBadgeDto): TransmissionBadge {
  switch (dto.status) {
    case "PENDING":
      return dto.connectionBlocked
        ? { labelKey: "einvoicing:status.blocked", hue: "attention" }
        : { labelKey: "einvoicing:status.pending", hue: "neutral" };
    case "SUBMITTING":
      return { labelKey: "einvoicing:status.submitting", hue: "progress" };
    case "SUBMITTED":
      return { labelKey: "einvoicing:status.submitted", hue: "progress" };
    case "DEPOSITED": {
      // DEPOSITED sans code reçu : le statut grossier dit déjà que le document est déposé (code 200).
      const code = dto.lifecycleCode ?? DEPOSITED_CODE;
      return { labelKey: lifecycleKey(code), hue: lifecycleHue(code) };
    }
    case "REJECTED":
      return { labelKey: "einvoicing:lifecycle.rejected", hue: "failure" };
    case "REFUSED":
      return { labelKey: "einvoicing:lifecycle.refused", hue: "failure" };
    case "FAILED":
      return has(FAILED_BADGES, dto.reasonCode) ? (FAILED_BADGES[dto.reasonCode] as TransmissionBadge) : UNKNOWN_BADGE;
    case "NOT_APPLICABLE":
      // Client public (D-14) : seul cas sans objet où l'utilisateur doit agir (déposer sur Chorus Pro), donc ambre.
      return dto.reasonCode === PUBLIC_ENTITY_REASON
        ? PUBLIC_MANUAL_BADGE
        : { labelKey: "einvoicing:status.not_applicable", hue: "neutral" };
    default:
      return UNKNOWN_BADGE;
  }
}

// Terminal : plus aucun changement attendu de la PA. DEPOSITED reste non terminal (les codes suivants arrivent).
export function isTerminal(status: InvoiceTransmissionStatus): boolean {
  return status === "REJECTED" || status === "REFUSED" || status === "FAILED" || status === "NOT_APPLICABLE";
}

// États d'encaissement qui vont encore changer tout seuls (S4) : FAILED et CONFIRMED sont terminaux ici.
const ACTIVE_COLLECTION_STATES: ReadonlySet<CollectionNoticeState> = new Set([
  "WAITING_DEPOSIT",
  "QUEUED",
  "SENT",
  "RETRYING",
]);

// 30 s tant qu'au moins une transmission affichée est non terminale ou qu'une notification d'encaissement est en
// vol, sinon pas de rafraîchissement (S4, S6).
export function refetchIntervalMs(
  rows: readonly (InvoiceTransmissionBadgeDto | null | undefined)[],
  collectionStates: readonly (CollectionNoticeState | null | undefined)[] = [],
): number | false {
  const pending = rows.some((row) => row !== null && row !== undefined && !isTerminal(row.status));
  const collecting = collectionStates.some((state) => state !== null && state !== undefined && ACTIVE_COLLECTION_STATES.has(state));
  return pending || collecting ? REFETCH_INTERVAL_MS : false;
}

export type CollectionTone = "line" | "amber" | "red";

export interface CollectionPanel {
  state: CollectionNoticeState;
  key: string;
  tone: CollectionTone;
}

// Table fermée état d'encaissement vers bloc de la carte (S4). CONFIRMED n'a pas de bloc : la pastille dit Encaissée.
// Le web lit l'état du serveur, il ne le dérive jamais ; le badge ne change pas à cause d'une notification (D-05).
const COLLECTION_PANELS: Record<Exclude<CollectionNoticeState, "CONFIRMED">, Omit<CollectionPanel, "state">> = {
  WAITING_DEPOSIT: { key: "einvoicing:collection.waiting_deposit", tone: "line" },
  QUEUED: { key: "einvoicing:collection.queued", tone: "line" },
  SENT: { key: "einvoicing:collection.sent", tone: "line" },
  RETRYING: { key: "einvoicing:collection.retrying", tone: "amber" },
  FAILED: { key: "einvoicing:collection.failed", tone: "red" },
};

export function collectionPanel(collection: Pick<InvoiceCollectionDto, "state"> | null | undefined): CollectionPanel | null {
  if (collection === null || collection === undefined || !has(COLLECTION_PANELS, collection.state)) return null;
  return { state: collection.state, ...COLLECTION_PANELS[collection.state as keyof typeof COLLECTION_PANELS] };
}

export function splitTimeline<T>(events: readonly T[], cap: number = TIMELINE_CAP): { visible: T[]; hidden: T[] } {
  return { visible: events.slice(0, cap), hidden: events.slice(cap) };
}

const CONNECTION_REPLACED_REASON = "CONNECTION_REPLACED";

export function eventLabelKey(event: Pick<InvoiceTransmissionEventDto, "kind" | "lifecycleCode" | "reason">): string {
  switch (event.kind) {
    case "QUEUED":
      return "einvoicing:timeline.queued";
    case "FILE_FROZEN":
      return "einvoicing:timeline.frozen";
    case "SENT":
      return "einvoicing:timeline.sent";
    case "FAILED":
      return event.reason === CONNECTION_REPLACED_REASON
        ? "einvoicing:timeline.connection_replaced"
        : "einvoicing:timeline.failed";
    case "RETRIED":
      return "einvoicing:timeline.retried";
    case "COLLECTION_QUEUED":
      return "einvoicing:timeline.collection_queued";
    case "COLLECTION_SENT":
      return "einvoicing:timeline.collection_sent";
    case "COLLECTION_RETRYING":
      return "einvoicing:timeline.collection_retrying";
    case "COLLECTION_FAILED":
      return "einvoicing:timeline.collection_failed";
    case "PA_LIFECYCLE":
      return lifecycleKey(event.lifecycleCode);
    case "PA_REJECTED":
      return "einvoicing:lifecycle.rejected";
    default:
      return UNKNOWN_KEY;
  }
}

// Seuls les événements de la PA portent un détail (motif en texte brut) : le `reason` d'un événement propre
// à Kessel est un code interne, jamais affiché.
export function isPaEvent(event: Pick<InvoiceTransmissionEventDto, "kind">): boolean {
  return event.kind === "PA_LIFECYCLE" || event.kind === "PA_REJECTED" || event.kind === "PA_OTHER";
}

export function eventMarkerClass(event: Pick<InvoiceTransmissionEventDto, "kind" | "lifecycleCode">): string {
  switch (event.kind) {
    case "PA_LIFECYCLE":
      return TRANSMISSION_MARKER_CLASS[lifecycleHue(event.lifecycleCode)];
    case "PA_REJECTED":
      return TRANSMISSION_MARKER_CLASS.failure;
    case "PA_OTHER":
      return TRANSMISSION_MARKER_CLASS.neutral;
    default:
      return KESSEL_EVENT_MARKER_CLASS;
  }
}
