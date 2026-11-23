import { describe, expect, it } from "vitest";
import type { OrgAiSettingsDto } from "@kessel/shared";
import { ApiError } from "@/shared/api/client";
import {
  aiEntryState,
  aiQuotaMessage,
  formatResetDate,
  isAiDisabledForOrg,
  modelStatusBadge,
  pdfExportErrorMessage,
  quotaExceededBody,
  quotaLineView,
  shouldShowUntestedNotice,
  type QuotaLine,
} from "./model";

const RESET_AT = "2026-11-30T23:00:00.000Z";

function settings(overrides: Partial<OrgAiSettingsDto> = {}, ai: QuotaLine = { used: 0, limit: 20 }): OrgAiSettingsDto {
  return {
    enabled: true,
    configured: true,
    provider: "anthropic",
    model: "claude-sonnet",
    region: null,
    modelStatus: "untested",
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

const QUOTA_BODY = { code: "QUOTA_EXCEEDED", message: "Quota", kind: "AI", used: 20, limit: 20, resetAt: RESET_AT };

describe("quotaExceededBody", () => {
  it("ne propage pas le message du serveur", () => {
    const body = { ...QUOTA_BODY, message: "<b>texte serveur</b>" };

    const parsed = quotaExceededBody(new ApiError(429, body));

    expect(parsed).not.toHaveProperty("message");
    expect(JSON.stringify(parsed)).not.toContain("texte serveur");
  });

  it("lit le corps d'un 429 QUOTA_EXCEEDED", () => {
    expect(quotaExceededBody(new ApiError(429, QUOTA_BODY))).toMatchObject({ kind: "AI", used: 20, limit: 20 });
  });

  it("ignore un autre statut, un corps absent ou incomplet, une erreur non API", () => {
    expect(quotaExceededBody(new ApiError(500, QUOTA_BODY))).toBeNull();
    expect(quotaExceededBody(new ApiError(429))).toBeNull();
    expect(quotaExceededBody(new ApiError(429, { ...QUOTA_BODY, resetAt: "pas une date" }))).toBeNull();
    expect(quotaExceededBody(new ApiError(429, { code: "AUTRE" }))).toBeNull();
    expect(quotaExceededBody(new Error("boom"))).toBeNull();
  });
});

describe("isAiDisabledForOrg", () => {
  it("reconnaît le 403 AI_DISABLED_FOR_ORG uniquement", () => {
    expect(isAiDisabledForOrg(new ApiError(403, { code: "AI_DISABLED_FOR_ORG" }))).toBe(true);
    expect(isAiDisabledForOrg(new ApiError(403, { code: "FORBIDDEN" }))).toBe(false);
    expect(isAiDisabledForOrg(new ApiError(503))).toBe(false);
  });
});

describe("aiQuotaMessage", () => {
  it("annonce usage, limite et date de remise à zéro", () => {
    expect(aiQuotaMessage({ used: 20, limit: 20, resetAt: RESET_AT })).toBe(
      "Quota IA du mois atteint (20/20), remis à zéro le 1er décembre 2026. Vous pouvez toujours rédiger la proposition à la main.",
    );
  });
});

describe("pdfExportErrorMessage", () => {
  it("annonce le quota de PDF atteint avec la date de remise à zéro", () => {
    const error = new ApiError(429, { ...QUOTA_BODY, kind: "PDF", used: 50, limit: 50 });

    expect(pdfExportErrorMessage(error)).toBe(
      "Quota de PDF du mois atteint (50/50), remis à zéro le 1er décembre 2026.",
    );
  });

  it("garde le message générique pour toute autre erreur", () => {
    const generic = "Impossible de générer le PDF. Réessayez.";

    expect(pdfExportErrorMessage(new ApiError(500))).toBe(generic);
    expect(pdfExportErrorMessage(new Error("réseau"))).toBe(generic);
  });

  it("n'affiche pas le quota de PDF pour un quota IA", () => {
    expect(pdfExportErrorMessage(new ApiError(429, QUOTA_BODY))).toBe("Impossible de générer le PDF. Réessayez.");
  });
});

describe("modelStatusBadge", () => {
  it("testé : pastille verte « Testé par le projet »", () => {
    expect(modelStatusBadge("tested")).toEqual({ label: "Testé par le projet", className: "bg-green-100 text-green-700" });
  });

  it("non testé : pastille neutre « Non testé », jamais ambre ni rouge", () => {
    const badge = modelStatusBadge("untested");

    expect(badge).toEqual({ label: "Non testé", className: "bg-slate-100 text-slate-700" });
    expect(badge?.className).not.toMatch(/amber|red/);
  });

  it("statut inconnu : aucune pastille", () => {
    expect(modelStatusBadge(null)).toBeNull();
  });

  it("ne dépend que du statut de l'API, pas du nom du fournisseur ou du modèle", () => {
    // Même statut, fournisseurs et modèles différents : le résultat est identique (la fonction ne reçoit que le statut).
    const status = settings({ provider: "autre", model: "x-1", modelStatus: "tested" }).modelStatus;
    expect(modelStatusBadge(status)).toEqual(modelStatusBadge(settings({ modelStatus: "tested" }).modelStatus));
    expect(modelStatusBadge(settings({ provider: "anthropic", modelStatus: "untested" }).modelStatus)?.label).toBe("Non testé");
  });
});

describe("shouldShowUntestedNotice", () => {
  it("vrai seulement pour une IA configurée avec un modèle non testé", () => {
    expect(shouldShowUntestedNotice(settings({ modelStatus: "untested" }))).toBe(true);
  });

  it("faux si le modèle est testé, si le statut est inconnu, si l'IA n'est pas configurée ou si les réglages manquent", () => {
    expect(shouldShowUntestedNotice(settings({ modelStatus: "tested" }))).toBe(false);
    expect(shouldShowUntestedNotice(settings({ modelStatus: null }))).toBe(false);
    expect(shouldShowUntestedNotice(settings({ configured: false, modelStatus: "untested" }))).toBe(false);
    expect(shouldShowUntestedNotice(undefined)).toBe(false);
  });
});
