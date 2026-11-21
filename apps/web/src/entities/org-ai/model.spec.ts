import { describe, expect, it } from "vitest";
import type { OrgAiSettingsDto } from "@kessel/shared";
import { aiEntryState, formatResetDate, quotaLineView, type QuotaLine } from "./model";

const RESET_AT = "2026-11-30T23:00:00.000Z";

function settings(overrides: Partial<OrgAiSettingsDto> = {}, ai: QuotaLine = { used: 0, limit: 20 }): OrgAiSettingsDto {
  return {
    enabled: true,
    configured: true,
    provider: "anthropic",
    model: "claude-sonnet",
    region: null,
    usage: { period: "2026-11", resetAt: RESET_AT, ai, pdf: { used: 0, limit: 50 } },
    ...overrides,
  };
}

describe("formatResetDate", () => {
  it("écrit « 1er » pour le premier jour, en heure de Paris", () => {
    expect(formatResetDate("2026-11-30T23:00:00.000Z")).toBe("1er décembre 2026");
    expect(formatResetDate("2027-01-31T23:00:00.000Z")).toBe("1er février 2027");
  });
});

describe("quotaLineView", () => {
  it("quota défini non entamé : limité, 0 %, non atteint", () => {
    expect(quotaLineView({ used: 0, limit: 20 })).toEqual({
      kind: "limited",
      used: 0,
      max: 20,
      percent: 0,
      reached: false,
    });
  });

  it("quota atteint : 100 % et reached", () => {
    expect(quotaLineView({ used: 20, limit: 20 })).toMatchObject({ kind: "limited", percent: 100, reached: true });
  });

  it("plafonne le pourcentage à 100 quand l'usage dépasse la limite", () => {
    expect(quotaLineView({ used: 25, limit: 20 })).toMatchObject({ percent: 100, reached: true });
  });

  it("sans limite : illimité", () => {
    expect(quotaLineView({ used: 3, limit: null })).toEqual({ kind: "unlimited", used: 3 });
  });

  it("limite 0 : atteint d'emblée", () => {
    expect(quotaLineView({ used: 0, limit: 0 })).toMatchObject({ kind: "limited", percent: 100, reached: true });
  });
});

describe("aiEntryState", () => {
  it("unknown tant que les réglages ne sont pas chargés", () => {
    expect(aiEntryState(undefined, true)).toBe("unknown");
  });

  it("not-configured prime sur tout le reste", () => {
    expect(aiEntryState(settings({ configured: false, enabled: false }), true)).toBe("not-configured");
  });

  it("désactivée : état selon le rôle", () => {
    expect(aiEntryState(settings({ enabled: false }), true)).toBe("disabled-owner");
    expect(aiEntryState(settings({ enabled: false }), false)).toBe("disabled-member");
  });

  it("activée avec quota IA atteint : quota-reached", () => {
    expect(aiEntryState(settings({}, { used: 20, limit: 20 }), false)).toBe("quota-reached");
  });

  it("activée avec quota disponible ou sans limite : enabled", () => {
    expect(aiEntryState(settings(), true)).toBe("enabled");
    expect(aiEntryState(settings({}, { used: 99, limit: null }), true)).toBe("enabled");
  });
});
