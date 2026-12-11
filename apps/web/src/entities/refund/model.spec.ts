import { describe, expect, it } from "vitest";
import {
  RefundBlockReason,
  RefundChannel,
  RefundEventKind,
  RefundFailureCode,
  RefundStatus,
  type RefundDto,
} from "@nolvi/shared";
import enRefund from "@/locales/en/refund.json";
import frRefund from "@/locales/fr/refund.json";
import {
  hasRefundHistory,
  isPolling,
  refundActionState,
  refundBadge,
  refundBodyKey,
  refundEventKey,
  refundEventTone,
  refundFactsKey,
  refundMethodKey,
  refundPanelTone,
  refundPlanNotice,
  refundRefetchIntervalMs,
  refundSepaNoticeKey,
  splitTimeline,
} from "./model";

// Fonctions pures du remboursement d'un avoir : tables fermées de clés littérales, aucune traduction (env node).

type BodyInput = Pick<RefundDto, "status" | "blockReason" | "failureCode" | "channel">;
const body = (overrides: Partial<BodyInput>): string =>
  refundBodyKey({ status: "FAILED", blockReason: null, failureCode: null, channel: null, ...overrides });

const STATUSES = Object.values(RefundStatus);
const REASONS = [null, ...Object.values(RefundBlockReason)];
const CODES = [null, ...Object.values(RefundFailureCode)];
const CHANNELS = [null, ...Object.values(RefundChannel)];

function hasKey(catalogue: object, key: string): boolean {
  const path = key.replace(/^refund:/, "").split(".");
  let node: unknown = catalogue;
  for (const part of path) {
    if (typeof node !== "object" || node === null || !(part in node)) return false;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string";
}

describe("refundBodyKey", () => {
  it("FAILED LATE_FAILURE : formulation SEPA selon le canal, générique sinon", () => {
    expect(body({ failureCode: "LATE_FAILURE", channel: "SEPA_DEBIT" })).toBe("refund:card.failed_late_sepa");
    expect(body({ failureCode: "LATE_FAILURE", channel: "CARD" })).toBe("refund:card.failed_late_generic");
  });

  it("FAILED : codes bornés vers leur texte, tous les autres vers le texte générique", () => {
    expect(body({ failureCode: "BANK_DECLINED" })).toBe("refund:card.failed_bank_declined");
    expect(body({ failureCode: "INSUFFICIENT_BALANCE" })).toBe("refund:card.failed_insufficient_balance");
    expect(body({ failureCode: "ALREADY_REFUNDED" })).toBe("refund:card.failed_already_refunded");
    for (const failureCode of ["INVALID_REQUEST", "REQUIRES_ACTION", "RETRIES_EXHAUSTED", "CANCELED", "UNKNOWN", null] as const) {
      expect(body({ failureCode })).toBe("refund:card.failed_generic");
    }
  });

  it("BLOCKED : un texte par motif, jamais un texte d'échec (RFD-03)", () => {
    expect(body({ status: "BLOCKED", blockReason: "DISPUTE_OPEN" })).toBe("refund:card.blocked_dispute_open");
    expect(body({ status: "BLOCKED", blockReason: "DISPUTE_LOST" })).toBe("refund:card.blocked_dispute_lost");
    expect(body({ status: "BLOCKED", blockReason: "PAYMENT_UNSETTLED" })).toBe("refund:card.blocked_unsettled");
  });

  it("MANUAL_REQUIRED : fenêtre, plusieurs paiements, dernier recours UNKNOWN, sinon réglé hors Stripe", () => {
    expect(body({ status: "MANUAL_REQUIRED", failureCode: "REFUND_WINDOW" })).toBe("refund:card.manual_window");
    expect(body({ status: "MANUAL_REQUIRED", failureCode: "MULTIPLE_PAYMENTS" })).toBe("refund:card.manual_multiple");
    expect(body({ status: "MANUAL_REQUIRED", failureCode: "UNKNOWN" })).toBe("refund:card.manual_fallback");
    expect(body({ status: "MANUAL_REQUIRED", failureCode: null })).toBe("refund:card.manual_required");
  });

  it("états en cours, réussi, fait à la main et sans objet", () => {
    for (const status of ["QUEUED", "SUBMITTING", "PENDING"] as const) {
      expect(body({ status })).toBe("refund:card.in_progress");
    }
    expect(body({ status: "SUCCEEDED" })).toBe("refund:card.succeeded");
    expect(body({ status: "MANUAL_DONE" })).toBe("refund:card.manual_done");
    expect(body({ status: "NOT_REQUIRED" })).toBe("refund:card.not_required");
  });

  it("chaque clé rendue existe en fr et en en (tous statuts, motifs, codes et canaux)", () => {
    const keys = new Set<string>();
    for (const status of STATUSES)
      for (const blockReason of REASONS)
        for (const failureCode of CODES)
          for (const channel of CHANNELS) {
            keys.add(refundBodyKey({ status, blockReason, failureCode, channel }));
            const sepa = refundSepaNoticeKey({ status, channel });
            if (sepa !== null) keys.add(sepa);
          }
    for (const key of keys) {
      expect(hasKey(frRefund, key), `fr ${key}`).toBe(true);
      expect(hasKey(enRefund, key), `en ${key}`).toBe(true);
    }
  });
});

describe("refundBadge", () => {
  it("neuf statuts, sept libellés : QUEUED, SUBMITTING et PENDING partagent En cours", () => {
    const labels = new Set(STATUSES.map((status) => refundBadge({ status }).labelKey));
    expect(labels.size).toBe(7);
    const inProgress = refundBadge({ status: "QUEUED" });
    expect(refundBadge({ status: "SUBMITTING" })).toEqual(inProgress);
    expect(refundBadge({ status: "PENDING" })).toEqual(inProgress);
  });

  it("teintes : échec rouge, blocage et à faire en ambre, réussites en vert", () => {
    expect(refundBadge({ status: "FAILED" }).tone).toBe("failure");
    expect(refundBadge({ status: "BLOCKED" }).tone).toBe("attention");
    expect(refundBadge({ status: "MANUAL_REQUIRED" }).tone).toBe("attention");
    expect(refundBadge({ status: "SUCCEEDED" }).tone).toBe("success");
    expect(refundBadge({ status: "MANUAL_DONE" }).tone).toBe("success");
    expect(refundBadge({ status: "NOT_REQUIRED" }).tone).toBe("neutral");
  });

  it("chaque libellé existe en fr et en en", () => {
    for (const status of STATUSES) {
      const { labelKey } = refundBadge({ status });
      expect(hasKey(frRefund, labelKey)).toBe(true);
      expect(hasKey(enRefund, labelKey)).toBe(true);
    }
  });
});

describe("isPolling et refundRefetchIntervalMs", () => {
  it("vrai seulement pour QUEUED, SUBMITTING, PENDING et BLOCKED", () => {
    const polling = STATUSES.filter((status) => isPolling(status));
    expect(polling.sort()).toEqual(["BLOCKED", "PENDING", "QUEUED", "SUBMITTING"]);
    expect(isPolling(undefined)).toBe(false);
    expect(isPolling(null)).toBe(false);
  });

  it("30 s tant que le statut change tout seul, sinon pas d'intervalle", () => {
    expect(refundRefetchIntervalMs("PENDING")).toBe(30_000);
    expect(refundRefetchIntervalMs("BLOCKED")).toBe(30_000);
    expect(refundRefetchIntervalMs("FAILED")).toBe(false);
    expect(refundRefetchIntervalMs(undefined)).toBe(false);
  });
});

describe("refundFactsKey", () => {
  it("carte, SEPA, sinon formulation sans canal", () => {
    expect(refundFactsKey("CARD")).toBe("refund:card.facts_card");
    expect(refundFactsKey("SEPA_DEBIT")).toBe("refund:card.facts_sepa");
    expect(refundFactsKey("OTHER")).toBe("refund:card.facts_generic");
    expect(refundFactsKey(null)).toBe("refund:card.facts_generic");
  });
});

describe("refundPanelTone et refundActionState", () => {
  it("rouge pour l'échec, ambre pour le blocage et le à-faire, gris sinon", () => {
    expect(refundPanelTone("FAILED")).toBe("red");
    expect(refundPanelTone("BLOCKED")).toBe("amber");
    expect(refundPanelTone("MANUAL_REQUIRED")).toBe("amber");
    expect(refundPanelTone("SUCCEEDED")).toBe("slate");
  });

  it("l'owner suit les drapeaux du serveur", () => {
    const state = refundActionState({ status: "FAILED", canRetry: true, canMarkManual: true }, true);
    expect(state).toEqual({ showRetry: true, showMarkManual: true, showOwnerOnly: false, showWait: false });
    expect(refundActionState({ status: "BLOCKED", canRetry: false, canMarkManual: true }, true).showRetry).toBe(false);
  });

  it("un membre n'a aucun bouton et voit la ligne propriétaire seul quand une action existerait", () => {
    const state = refundActionState({ status: "FAILED", canRetry: true, canMarkManual: true }, false);
    expect(state).toEqual({ showRetry: false, showMarkManual: false, showOwnerOnly: true, showWait: false });
    expect(refundActionState({ status: "SUCCEEDED", canRetry: false, canMarkManual: false }, false).showOwnerOnly).toBe(false);
  });

  it("l'owner voit la ligne d'attente tant que le remboursement suit son cours", () => {
    for (const status of ["QUEUED", "SUBMITTING", "PENDING"] as const) {
      expect(refundActionState({ status, canRetry: false, canMarkManual: false }, true).showWait).toBe(true);
    }
    expect(refundActionState({ status: "BLOCKED", canRetry: false, canMarkManual: true }, true).showWait).toBe(false);
  });
});

describe("refundSepaNoticeKey et refundMethodKey", () => {
  it("phrase SEPA seulement pour un remboursement SEPA en cours", () => {
    expect(refundSepaNoticeKey({ status: "PENDING", channel: "SEPA_DEBIT" })).toBe("refund:card.in_progress_sepa");
    expect(refundSepaNoticeKey({ status: "PENDING", channel: "CARD" })).toBeNull();
    expect(refundSepaNoticeKey({ status: "SUCCEEDED", channel: "SEPA_DEBIT" })).toBeNull();
  });

  it("une clé par moyen manuel", () => {
    expect(refundMethodKey("TRANSFER")).toBe("refund:mark.method.transfer");
    expect(refundMethodKey("CHECK")).toBe("refund:mark.method.check");
    expect(refundMethodKey("OTHER")).toBe("refund:mark.method.other");
  });
});

describe("refundPlanNotice", () => {
  it("null pour NONE et sans plan", () => {
    expect(refundPlanNotice(null)).toBeNull();
    expect(refundPlanNotice(undefined)).toBeNull();
    expect(refundPlanNotice({ kind: "NONE", amountDiffers: false })).toBeNull();
  });

  it("STRIPE et MANUAL rendent leur clé, showGap suit amountDiffers", () => {
    expect(refundPlanNotice({ kind: "STRIPE", amountDiffers: true })).toEqual({ key: "refund:plan.stripe", showGap: true });
    expect(refundPlanNotice({ kind: "MANUAL", amountDiffers: false })).toEqual({ key: "refund:plan.manual", showGap: false });
  });
});

describe("événements et historique", () => {
  it("une clé littérale par nature d'événement, présente en fr et en en", () => {
    for (const kind of Object.values(RefundEventKind)) {
      const key = refundEventKey(kind);
      expect(key).toBe(`refund:event.${kind}`);
      expect(hasKey(frRefund, key)).toBe(true);
      expect(hasKey(enRefund, key)).toBe(true);
    }
  });

  it("teinte du marqueur selon l'issue", () => {
    expect(refundEventTone("SUCCEEDED")).toBe("success");
    expect(refundEventTone("MANUAL_MARKED")).toBe("success");
    expect(refundEventTone("FAILED")).toBe("failure");
    expect(refundEventTone("BLOCKED")).toBe("attention");
    expect(refundEventTone("DISPUTE_NOTED")).toBe("attention");
    expect(refundEventTone("RETRIED")).toBe("neutral");
  });

  it("l'historique n'existe qu'au-delà de la création", () => {
    expect(hasRefundHistory([])).toBe(false);
    expect(hasRefundHistory([{ kind: "CREATED" }])).toBe(false);
    expect(hasRefundHistory([{ kind: "FAILED" }, { kind: "CREATED" }])).toBe(true);
  });

  it("splitTimeline coupe à la limite : 0, 5 et 6 événements", () => {
    const make = (n: number) => Array.from({ length: n }, (_, i) => i);
    expect(splitTimeline(make(0), 5)).toEqual({ visible: [], hidden: [] });
    expect(splitTimeline(make(5), 5)).toEqual({ visible: make(5), hidden: [] });
    expect(splitTimeline(make(6), 5)).toEqual({ visible: make(5), hidden: [5] });
  });
});
