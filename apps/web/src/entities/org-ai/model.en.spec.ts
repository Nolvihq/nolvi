import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";
import { aiQuotaMessage, formatResetDate, modelStatusBadge, pdfExportErrorMessage } from "./model";

// Les libellés et les messages de quota sont lus à l'appel : la langue active à ce moment-là fait foi.

const RESET_AT = "2026-11-30T23:00:00.000Z";

describe("entities/org-ai/model en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("écrit la date de remise à zéro en heure de Paris, sans « er »", () => {
    expect(formatResetDate(RESET_AT)).toBe("1 December 2026");
    expect(formatResetDate("2026-11-14T10:00:00.000Z")).toBe("14 November 2026");
  });

  it("annonce le quota IA atteint avec la date de remise à zéro", () => {
    expect(aiQuotaMessage({ used: 20, limit: 20, resetAt: RESET_AT })).toBe(
      "Monthly AI quota reached (20/20), resets on 1 December 2026. You can still write the proposal by hand.",
    );
  });

  it("annonce le quota de PDF atteint, sinon le message générique d'export", () => {
    const quota = { code: "QUOTA_EXCEEDED", kind: "PDF", used: 50, limit: 50, resetAt: RESET_AT };

    expect(pdfExportErrorMessage(new ApiError(429, quota))).toBe(
      "Monthly PDF quota reached (50/50), resets on 1 December 2026.",
    );
    expect(pdfExportErrorMessage(new ApiError(500))).toBe("Unable to generate the PDF. Try again.");
  });

  it("nomme le statut du modèle sans jamais présenter un modèle non validé comme testé", () => {
    expect(modelStatusBadge("tested")?.label).toBe("Tested by the project");
    expect(modelStatusBadge("untested")?.label).toBe("Not tested");
    expect(modelStatusBadge(null)).toBeNull();
  });

  it("reste en français pour la langue française", async () => {
    await i18n.changeLanguage("fr");

    expect(formatResetDate(RESET_AT)).toBe("1er décembre 2026");
    expect(modelStatusBadge("untested")?.label).toBe("Non testé");
  });
});
