import { describe, expect, it } from "vitest";
import type { InvoiceTransmissionBadgeDto } from "@kessel/shared";
import { refetchIntervalMs, transmissionBadge } from "./transmission-model";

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
