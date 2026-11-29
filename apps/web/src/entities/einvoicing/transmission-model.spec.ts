import { describe, expect, it } from "vitest";
import type { CollectionNoticeState, InvoiceTransmissionBadgeDto } from "@kessel/shared";
import {
  collectionPanel,
  KESSEL_EVENT_MARKER_CLASS,
  eventLabelKey,
  eventMarkerClass,
  isPaEvent,
  isTerminal,
  lifecycleKey,
  refetchIntervalMs,
  splitTimeline,
  transmissionBadge,
  type Hue,
} from "./transmission-model";

// Fonctions pures de la transmission (06-UI-SPEC S4a, S6). Le serveur fournit le DTO : on teste la mise en forme.

const dto = (overrides: Partial<InvoiceTransmissionBadgeDto> = {}): InvoiceTransmissionBadgeDto => ({
  status: "PENDING",
  lifecycleCode: null,
  reasonCode: null,
  connectionBlocked: false,
  ...overrides,
});

describe("transmissionBadge : tracer", () => {
  it("DEPOSITED code 200 donne Déposée en succès", () => {
    expect(transmissionBadge(dto({ status: "DEPOSITED", lifecycleCode: "200" }))).toEqual({
      labelKey: "einvoicing:lifecycle.deposited",
      hue: "success",
    });
  });
});

describe("refetchIntervalMs : tracer", () => {
  it("30 000 ms pour une ligne DEPOSITED (non terminale)", () => {
    expect(refetchIntervalMs([dto({ status: "DEPOSITED", lifecycleCode: "200" })])).toBe(30_000);
  });

  it("false quand toutes les lignes sont REJECTED", () => {
    expect(refetchIntervalMs([dto({ status: "REJECTED" }), dto({ status: "REJECTED" })])).toBe(false);
  });
});

describe("transmissionBadge : table S4a exhaustive", () => {
  const cases: [string, Partial<InvoiceTransmissionBadgeDto>, string, Hue][] = [
    ["PENDING sain", { status: "PENDING" }, "einvoicing:status.pending", "neutral"],
    ["PENDING connexion bloquée", { status: "PENDING", connectionBlocked: true }, "einvoicing:status.blocked", "attention"],
    ["SUBMITTING", { status: "SUBMITTING" }, "einvoicing:status.submitting", "progress"],
    ["SUBMITTED", { status: "SUBMITTED" }, "einvoicing:status.submitted", "progress"],
    ["DEPOSITED 201", { status: "DEPOSITED", lifecycleCode: "201" }, "einvoicing:lifecycle.issued_by_platform", "info"],
    ["DEPOSITED 204", { status: "DEPOSITED", lifecycleCode: "204" }, "einvoicing:lifecycle.acknowledged", "info"],
    ["DEPOSITED 205", { status: "DEPOSITED", lifecycleCode: "205" }, "einvoicing:lifecycle.accepted", "success"],
    ["DEPOSITED 206", { status: "DEPOSITED", lifecycleCode: "206" }, "einvoicing:lifecycle.partly_accepted", "attention"],
    ["DEPOSITED 208", { status: "DEPOSITED", lifecycleCode: "208" }, "einvoicing:lifecycle.on_hold", "attention"],
    ["DEPOSITED 212", { status: "DEPOSITED", lifecycleCode: "212" }, "einvoicing:lifecycle.collected", "success"],
    ["DEPOSITED sans code", { status: "DEPOSITED" }, "einvoicing:lifecycle.deposited", "success"],
    ["REJECTED", { status: "REJECTED" }, "einvoicing:lifecycle.rejected", "failure"],
    ["REFUSED", { status: "REFUSED" }, "einvoicing:lifecycle.refused", "failure"],
    ["FAILED PRECHECK", { status: "FAILED", reasonCode: "PRECHECK" }, "einvoicing:status.failed_precheck", "attention"],
    [
      "FAILED RETRIES_EXHAUSTED",
      { status: "FAILED", reasonCode: "RETRIES_EXHAUSTED" },
      "einvoicing:status.failed_exhausted",
      "failure",
    ],
    ["FAILED FILE_NOT_READY", { status: "FAILED", reasonCode: "FILE_NOT_READY" }, "einvoicing:status.failed_file", "attention"],
    ["FAILED FILE_ALTERED", { status: "FAILED", reasonCode: "FILE_ALTERED" }, "einvoicing:status.failed_altered", "failure"],
    [
      "FAILED CONNECTION_REPLACED",
      { status: "FAILED", reasonCode: "CONNECTION_REPLACED" },
      "einvoicing:status.failed_replaced",
      "attention",
    ],
    ["NOT_APPLICABLE", { status: "NOT_APPLICABLE", reasonCode: "PRIVATE_BUYER" }, "einvoicing:status.not_applicable", "neutral"],
    [
      "NOT_APPLICABLE client public",
      { status: "NOT_APPLICABLE", reasonCode: "PUBLIC_ENTITY" },
      "einvoicing:status.public_manual",
      "attention",
    ],
    ["NOT_APPLICABLE FOREIGN_BUYER", { status: "NOT_APPLICABLE", reasonCode: "FOREIGN_BUYER" }, "einvoicing:status.not_applicable", "neutral"],
    ["NOT_APPLICABLE sans raison", { status: "NOT_APPLICABLE" }, "einvoicing:status.not_applicable", "neutral"],
    ["FAILED sans raison connue", { status: "FAILED" }, "einvoicing:lifecycle.unknown", "neutral"],
  ];

  it.each(cases)("%s", (_name, overrides, labelKey, hue) => {
    expect(transmissionBadge(dto(overrides))).toEqual({ labelKey, hue });
  });

  it("FAILED PRECHECK ne donne jamais Rejetée", () => {
    expect(transmissionBadge(dto({ status: "FAILED", reasonCode: "PRECHECK" })).labelKey).not.toBe(
      "einvoicing:lifecycle.rejected",
    );
  });
});

describe("lifecycleKey", () => {
  it("un code inconnu ou absent retombe sur le libellé générique", () => {
    expect(lifecycleKey("fr:220")).toBe("einvoicing:lifecycle.unknown");
    expect(lifecycleKey(null)).toBe("einvoicing:lifecycle.unknown");
    expect(lifecycleKey("213")).toBe("einvoicing:lifecycle.rejected");
  });
});

describe("isTerminal", () => {
  it.each(["REJECTED", "REFUSED", "FAILED", "NOT_APPLICABLE"] as const)("%s est terminal", (status) => {
    expect(isTerminal(status)).toBe(true);
  });

  it.each(["PENDING", "SUBMITTING", "SUBMITTED", "DEPOSITED"] as const)("%s ne l'est pas", (status) => {
    expect(isTerminal(status)).toBe(false);
  });
});

describe("refetchIntervalMs : lignes mêlées", () => {
  it("false pour aucune ligne, des lignes nulles ou toutes terminales", () => {
    expect(refetchIntervalMs([])).toBe(false);
    expect(refetchIntervalMs([null, undefined])).toBe(false);
    expect(refetchIntervalMs([dto({ status: "FAILED" }), dto({ status: "NOT_APPLICABLE" })])).toBe(false);
  });

  it("30 000 ms dès qu'une ligne est non terminale", () => {
    expect(refetchIntervalMs([dto({ status: "REFUSED" }), null, dto({ status: "SUBMITTED" })])).toBe(30_000);
  });
});

describe("refetchIntervalMs : notification d'encaissement (S4)", () => {
  const done = [dto({ status: "REJECTED" })];

  it.each(["WAITING_DEPOSIT", "QUEUED", "SENT", "RETRYING"] as const)("%s garde le rafraîchissement à 30 s", (state) => {
    expect(refetchIntervalMs(done, [state])).toBe(30_000);
  });

  it.each(["FAILED", "CONFIRMED"] as const)("%s est terminal pour une transmission terminale", (state) => {
    expect(refetchIntervalMs(done, [state])).toBe(false);
  });

  it("aucun état d'encaissement : comportement inchangé", () => {
    expect(refetchIntervalMs(done, [null, undefined])).toBe(false);
    expect(refetchIntervalMs(done)).toBe(false);
  });
});

describe("splitTimeline", () => {
  it("7 événements, plafond 5 : 5 visibles et 2 masqués", () => {
    const { visible, hidden } = splitTimeline([1, 2, 3, 4, 5, 6, 7], 5);

    expect(visible).toEqual([1, 2, 3, 4, 5]);
    expect(hidden).toEqual([6, 7]);
  });

  it("3 événements : 3 visibles et 0 masqué, plafond par défaut de 5", () => {
    const { visible, hidden } = splitTimeline([1, 2, 3]);

    expect(visible).toEqual([1, 2, 3]);
    expect(hidden).toEqual([]);
  });
});

describe("eventLabelKey", () => {
  const event = (kind: string, lifecycleCode: string | null = null, reason: string | null = null) =>
    eventLabelKey({ kind, lifecycleCode, reason } as Parameters<typeof eventLabelKey>[0]);

  it.each([
    ["QUEUED", null, null, "einvoicing:timeline.queued"],
    ["FILE_FROZEN", null, null, "einvoicing:timeline.frozen"],
    ["SENT", null, null, "einvoicing:timeline.sent"],
    ["FAILED", null, null, "einvoicing:timeline.failed"],
    ["FAILED", null, "RETRIES_EXHAUSTED", "einvoicing:timeline.failed"],
    ["FAILED", null, "CONNECTION_REPLACED", "einvoicing:timeline.connection_replaced"],
    ["RETRIED", null, null, "einvoicing:timeline.retried"],
    ["PA_LIFECYCLE", "205", null, "einvoicing:lifecycle.accepted"],
    ["PA_REJECTED", null, null, "einvoicing:lifecycle.rejected"],
    ["PA_OTHER", null, null, "einvoicing:lifecycle.unknown"],
    ["COLLECTION_QUEUED", null, null, "einvoicing:timeline.collection_queued"],
    ["COLLECTION_SENT", null, null, "einvoicing:timeline.collection_sent"],
    ["COLLECTION_RETRYING", null, null, "einvoicing:timeline.collection_retrying"],
    ["COLLECTION_FAILED", null, null, "einvoicing:timeline.collection_failed"],
  ] as const)("%s %s %s", (kind, code, reason, expected) => {
    expect(event(kind, code, reason)).toBe(expected);
  });
});

describe("eventMarkerClass : événements d'encaissement", () => {
  it.each(["COLLECTION_QUEUED", "COLLECTION_SENT", "COLLECTION_RETRYING", "COLLECTION_FAILED"] as const)(
    "%s garde le marqueur gris des événements Kessel",
    (kind) => {
      expect(eventMarkerClass({ kind, lifecycleCode: null })).toBe(KESSEL_EVENT_MARKER_CLASS);
    },
  );
});

describe("collectionPanel : table S4", () => {
  const panel = (state: CollectionNoticeState) => collectionPanel({ state });

  it("null et CONFIRMED ne donnent aucun bloc", () => {
    expect(collectionPanel(null)).toBeNull();
    expect(panel("CONFIRMED")).toBeNull();
  });

  it.each([
    ["WAITING_DEPOSIT", "einvoicing:collection.waiting_deposit", "line"],
    ["QUEUED", "einvoicing:collection.queued", "line"],
    ["SENT", "einvoicing:collection.sent", "line"],
    ["RETRYING", "einvoicing:collection.retrying", "amber"],
    ["FAILED", "einvoicing:collection.failed", "red"],
  ] as const)("%s", (state, key, tone) => {
    expect(panel(state)).toEqual({ state, key, tone });
  });
});

describe("isPaEvent", () => {
  it("vrai pour les seuls événements de la PA", () => {
    expect(isPaEvent({ kind: "PA_LIFECYCLE" })).toBe(true);
    expect(isPaEvent({ kind: "PA_REJECTED" })).toBe(true);
    expect(isPaEvent({ kind: "PA_OTHER" })).toBe(true);
    for (const kind of ["QUEUED", "FILE_FROZEN", "SENT", "FAILED", "RETRIED"] as const) {
      expect(isPaEvent({ kind })).toBe(false);
    }
  });
});
