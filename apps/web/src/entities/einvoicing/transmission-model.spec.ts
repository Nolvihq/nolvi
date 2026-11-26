import { describe, expect, it } from "vitest";
import type { InvoiceTransmissionBadgeDto } from "@kessel/shared";
import { isTerminal, lifecycleKey, refetchIntervalMs, transmissionBadge, type Hue } from "./transmission-model";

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
    [
      "FAILED CONNECTION_REPLACED",
      { status: "FAILED", reasonCode: "CONNECTION_REPLACED" },
      "einvoicing:status.failed_replaced",
      "attention",
    ],
    ["NOT_APPLICABLE", { status: "NOT_APPLICABLE", reasonCode: "PRIVATE_BUYER" }, "einvoicing:status.not_applicable", "neutral"],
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
