import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";
import type { OrgExportDto } from "@kessel/shared";
import {
  completionAnnouncement,
  exportStatusView,
  failedMonthlyBanner,
  formatFileSize,
  periodLabel,
  rerunErrorMessage,
  requestExportErrorMessage,
  setMonthlyErrorMessage,
  withDe,
} from "./model";

// Les libellés, les phrases d'issue et les périodes sont lus à l'appel : la langue active à ce moment-là fait foi.

function exportDto(overrides: Partial<OrgExportDto> = {}): OrgExportDto {
  return {
    id: "exp-1",
    kind: "RGPD",
    period: null,
    status: "DONE",
    delivery: null,
    sizeBytes: 2_048,
    createdAt: "2026-11-20T10:00:00.000Z",
    finishedAt: "2026-11-20T10:01:00.000Z",
    expiresAt: "2026-11-27T10:01:00.000Z",
    expired: false,
    downloadedAt: null,
    errorCode: null,
    ...overrides,
  };
}

function monthlyDto(period: string, overrides: Partial<OrgExportDto> = {}): OrgExportDto {
  return exportDto({ id: `inv-${period}`, kind: "INVOICES", period, delivery: "ATTACHMENT", ...overrides });
}

describe("entities/org-exports/model en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("écrit le mois en anglais et garde la valeur brute hors AAAA-MM", () => {
    expect(periodLabel("2026-11")).toBe("November 2026");
    expect(periodLabel("2026-13")).toBe("2026-13");
  });

  it("construit « of » sans élision, voyelle ou consonne", () => {
    expect(withDe("October 2026")).toBe("of October 2026");
    expect(withDe("November 2026")).toBe("of November 2026");
  });

  it("écrit la taille en unités anglaises avec le point décimal", () => {
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(2_048)).toBe("2 KB");
    expect(formatFileSize(1_572_864)).toBe("1.5 MB");
    expect(formatFileSize(3 * 1024 * 1024 * 1024)).toBe("3 GB");
    expect(formatFileSize(null)).toBeNull();
  });

  it("nomme les statuts d'un export RGPD", () => {
    expect(exportStatusView(exportDto({ status: "RUNNING" }), "rgpd").label).toBe("Preparing");
    expect(exportStatusView(exportDto(), "rgpd").label).toBe("Ready");
    expect(exportStatusView(exportDto({ expired: true }), "rgpd")).toMatchObject({
      label: "Expired",
      issue: "This export has expired. Request a new one.",
    });
    expect(exportStatusView(exportDto({ status: "FAILED", errorCode: "TIMED_OUT" }), "rgpd")).toMatchObject({
      label: "Failed",
      issue: "The export took too long and was stopped. Request a new one.",
    });
  });

  it("nomme les statuts et les issues d'un export mensuel avec le mois", () => {
    expect(exportStatusView(monthlyDto("2026-10"), "monthly").label).toBe("Sent");
    expect(exportStatusView(monthlyDto("2026-10", { delivery: "LINK" }), "monthly").label).toBe("Link sent");
    expect(exportStatusView(monthlyDto("2026-10", { expired: true }), "monthly").issue).toBe(
      "The archive of October 2026 can no longer be downloaded. Run the export again above to get a new one.",
    );
    const issue = (errorCode: string) =>
      exportStatusView(monthlyDto("2026-10", { status: "FAILED", errorCode }), "monthly").issue;
    expect(issue("TIMED_OUT")).toBe("The export of October 2026 took too long. No email was sent. Run it again above.");
    expect(issue("MAIL_FAILED")).toBe("Sending the email of October 2026 failed. Run the export again above.");
    expect(issue("NO_RECIPIENT")).toBe("The export of October 2026 could not be sent: no owner has an email address.");
    expect(issue("AUTRE")).toBe("The export of October 2026 failed. No email was sent. Run it again above.");
  });

  it("annonce la fin d'un export en anglais", () => {
    const running = exportDto({ status: "RUNNING" });
    expect(completionAnnouncement([running], [exportDto()])).toBe("Export ready.");
    expect(completionAnnouncement([running], [exportDto({ status: "FAILED" })])).toBe("The export failed.");
  });

  it("garde la période du bandeau en toutes lettres anglaises", () => {
    const banner = failedMonthlyBanner({
      rgpd: [],
      invoices: [monthlyDto("2026-10", { status: "FAILED" })],
      deletionExportReady: false,
      monthly: { enabled: true, available: true, recipient: null, periods: [] },
    });
    expect(banner).toEqual({ periodLabel: "October 2026" });
  });

  it("traduit les phrases d'erreur de l'API sans reprendre le message du serveur", () => {
    const smtp = new ApiError(409, { code: "SMTP_NOT_CONFIGURED", message: "texte serveur" });
    expect(requestExportErrorMessage()).toBe("Could not request the export. Try again.");
    expect(setMonthlyErrorMessage(smtp)).toBe(
      "The monthly export needs email sending, which is not configured on this instance.",
    );
    expect(setMonthlyErrorMessage(new ApiError(500))).toBe("Could not change the monthly export. Try again.");
    expect(rerunErrorMessage(new ApiError(409, { code: "EXPORT_IN_PROGRESS" }))).toBe(
      "An export for this month is already being prepared.",
    );
    expect(rerunErrorMessage(new ApiError(400, { code: "PERIOD_INVALID" }))).toBe("This month cannot be run again.");
    expect(rerunErrorMessage(new Error("boom"))).toBe("Could not run the export again. Try again.");
  });
});
