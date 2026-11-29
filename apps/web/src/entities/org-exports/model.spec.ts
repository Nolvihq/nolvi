import { describe, expect, it } from "vitest";
import { ApiError } from "@/shared/api/client";
import type { MonthlyExportSettingsDto, OrgExportDto, OrgExportListDto } from "@kessel/shared";
import {
  completionAnnouncement,
  exportStatusView,
  exportsRefetchInterval,
  failedMonthlyBanner,
  formatFileSize,
  isExportInProgressError,
  periodLabel,
  rerunErrorMessage,
  setMonthlyErrorMessage,
  withDe,
} from "./model";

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

function list(overrides: Partial<OrgExportListDto> = {}): OrgExportListDto {
  const monthly: MonthlyExportSettingsDto = { enabled: true, available: true, recipient: "owner@example.test", periods: [] };
  return { rgpd: [], invoices: [], deletionExportReady: false, monthly, ...overrides };
}

describe("periodLabel", () => {
  it("écrit le mois en toutes lettres et l'année", () => {
    expect(periodLabel("2026-11")).toBe("novembre 2026");
    expect(periodLabel("2027-01")).toBe("janvier 2027");
    expect(periodLabel("2026-12")).toBe("décembre 2026");
  });

  it("renvoie la valeur brute quand la période n'est pas AAAA-MM", () => {
    expect(periodLabel("n'importe quoi")).toBe("n'importe quoi");
    expect(periodLabel("2026-13")).toBe("2026-13");
  });
});

describe("withDe", () => {
  it("élide devant une voyelle ou un h", () => {
    expect(withDe("octobre 2026")).toBe("d'octobre 2026");
    expect(withDe("avril 2026")).toBe("d'avril 2026");
    expect(withDe("août 2026")).toBe("d'août 2026");
  });

  it("garde « de » devant une consonne", () => {
    expect(withDe("novembre 2026")).toBe("de novembre 2026");
    expect(withDe("mars 2026")).toBe("de mars 2026");
  });
});

describe("formatFileSize", () => {
  it("choisit l'unité française et la virgule décimale", () => {
    expect(formatFileSize(512)).toBe("512 o");
    expect(formatFileSize(2_048)).toBe("2 Ko");
    expect(formatFileSize(1_572_864)).toBe("1,5 Mo");
    expect(formatFileSize(3 * 1024 * 1024 * 1024)).toBe("3 Go");
  });

  it("n'affiche rien sans taille", () => {
    expect(formatFileSize(null)).toBeNull();
  });
});

describe("exportStatusView, export RGPD", () => {
  it("PENDING et RUNNING : en préparation, animé, sans téléchargement ni phrase d'issue", () => {
    for (const status of ["PENDING", "RUNNING"] as const) {
      expect(exportStatusView(exportDto({ status, expiresAt: null, sizeBytes: null }), "rgpd")).toEqual({
        label: "En préparation",
        tone: "neutral",
        spinning: true,
        canDownload: false,
        issue: null,
      });
    }
  });

  it("DONE non expiré : prêt, téléchargeable", () => {
    expect(exportStatusView(exportDto(), "rgpd")).toEqual({
      label: "Prêt",
      tone: "success",
      spinning: false,
      canDownload: true,
      issue: null,
    });
  });

  it("DONE expiré : expiré, non téléchargeable, phrase d'expiration", () => {
    expect(exportStatusView(exportDto({ expired: true }), "rgpd")).toEqual({
      label: "Expiré",
      tone: "neutral",
      spinning: false,
      canDownload: false,
      issue: "Cet export a expiré. Demandez-en un nouveau.",
    });
  });

  it("FAILED sans code connu : phrase de l'UI-SPEC", () => {
    const view = exportStatusView(exportDto({ status: "FAILED", errorCode: null }), "rgpd");

    expect(view).toMatchObject({ label: "Échec", tone: "danger", canDownload: false });
    expect(view.issue).toBe("L'export a échoué. Demandez-en un nouveau.");
  });

  it("FAILED : une phrase par code d'échec", () => {
    const issue = (errorCode: string) => exportStatusView(exportDto({ status: "FAILED", errorCode }), "rgpd").issue;

    expect(issue("GENERATION_FAILED")).toBe("L'export a échoué. Demandez-en un nouveau.");
    expect(issue("TIMED_OUT")).toBe("L'export a pris trop de temps et a été arrêté. Demandez-en un nouveau.");
    expect(issue("INTERRUPTED")).toBe("L'export a été interrompu. Demandez-en un nouveau.");
    expect(issue("MAIL_FAILED")).toBe("L'export a échoué. Demandez-en un nouveau.");
    expect(issue("CODE_INCONNU")).toBe("L'export a échoué. Demandez-en un nouveau.");
  });
});

describe("exportStatusView, export mensuel", () => {
  it("DONE ATTACHMENT : envoyé, téléchargeable", () => {
    expect(exportStatusView(monthlyDto("2026-10"), "monthly")).toEqual({
      label: "Envoyé",
      tone: "success",
      spinning: false,
      canDownload: true,
      issue: null,
    });
  });

  it("DONE LINK : lien envoyé", () => {
    expect(exportStatusView(monthlyDto("2026-10", { delivery: "LINK" }), "monthly")).toMatchObject({
      label: "Lien envoyé",
      tone: "success",
      canDownload: true,
    });
  });

  it("DONE expiré : garde son libellé, retire le téléchargement et renvoie vers la relance", () => {
    const view = exportStatusView(monthlyDto("2026-10", { expired: true }), "monthly");

    expect(view).toMatchObject({ label: "Envoyé", canDownload: false });
    expect(view.issue).toBe(
      "L'archive d'octobre 2026 n'est plus téléchargeable. Relancez l'export ci-dessus pour en obtenir une nouvelle.",
    );
  });

  it("PENDING : en préparation", () => {
    expect(exportStatusView(monthlyDto("2026-10", { status: "PENDING" }), "monthly")).toMatchObject({
      label: "En préparation",
      spinning: true,
      canDownload: false,
    });
  });

  it("FAILED sans code connu : phrase de l'UI-SPEC avec le mois", () => {
    const view = exportStatusView(monthlyDto("2026-10", { status: "FAILED" }), "monthly");

    expect(view).toMatchObject({ label: "Échec", tone: "danger", canDownload: false });
    expect(view.issue).toBe("L'export d'octobre 2026 a échoué. Aucun email n'a été envoyé. Relancez-le ci-dessus.");
  });

  it("FAILED : une phrase par code d'échec", () => {
    const issue = (errorCode: string) =>
      exportStatusView(monthlyDto("2026-10", { status: "FAILED", errorCode }), "monthly").issue;

    expect(issue("TIMED_OUT")).toBe(
      "L'export d'octobre 2026 a pris trop de temps. Aucun email n'a été envoyé. Relancez-le ci-dessus.",
    );
    expect(issue("INTERRUPTED")).toBe(
      "L'export d'octobre 2026 a été interrompu. Aucun email n'a été envoyé. Relancez-le ci-dessus.",
    );
    expect(issue("GENERATION_FAILED")).toBe(
      "L'export d'octobre 2026 a échoué. Aucun email n'a été envoyé. Relancez-le ci-dessus.",
    );
    expect(issue("MAIL_FAILED")).toBe("L'envoi de l'email d'octobre 2026 a échoué. Relancez l'export ci-dessus.");
    expect(issue("NO_RECIPIENT")).toBe(
      "L'export d'octobre 2026 n'a pas pu être envoyé : aucun propriétaire n'a d'adresse email.",
    );
  });
});

describe("exportsRefetchInterval", () => {
  it("5 s tant qu'un export RGPD est en cours", () => {
    expect(exportsRefetchInterval(list({ rgpd: [exportDto({ status: "PENDING" })] }))).toBe(5000);
    expect(exportsRefetchInterval(list({ rgpd: [exportDto({ status: "RUNNING" })] }))).toBe(5000);
  });

  it("5 s tant qu'un export mensuel est en cours", () => {
    expect(exportsRefetchInterval(list({ invoices: [monthlyDto("2026-10", { status: "RUNNING" })] }))).toBe(5000);
  });

  it("s'arrête quand tout est terminé, en échec, ou que la liste n'est pas chargée", () => {
    expect(exportsRefetchInterval(list())).toBe(false);
    expect(
      exportsRefetchInterval(list({ rgpd: [exportDto(), exportDto({ id: "b", status: "FAILED" })] })),
    ).toBe(false);
    expect(exportsRefetchInterval(undefined)).toBe(false);
  });
});

describe("completionAnnouncement", () => {
  const running = exportDto({ status: "RUNNING", expiresAt: null, sizeBytes: null });

  it("annonce « Export prêt. » quand un export en cours passe à DONE", () => {
    expect(completionAnnouncement([running], [exportDto()])).toBe("Export prêt.");
  });

  it("annonce l'échec quand un export en cours passe à FAILED", () => {
    expect(completionAnnouncement([running], [exportDto({ status: "FAILED" })])).toBe("L'export a échoué.");
  });

  it("ne dit rien au premier chargement, sans changement ou pour un export déjà terminé", () => {
    expect(completionAnnouncement(undefined, [exportDto()])).toBeNull();
    expect(completionAnnouncement([running], [running])).toBeNull();
    expect(completionAnnouncement([exportDto()], [exportDto()])).toBeNull();
  });

  it("ne dit rien quand l'export en cours disparaît de la liste", () => {
    expect(completionAnnouncement([running], [])).toBeNull();
  });
});

describe("failedMonthlyBanner", () => {
  it("dernière période en échec : bandeau avec le mois", () => {
    const banner = failedMonthlyBanner(
      list({ invoices: [monthlyDto("2026-10", { status: "FAILED" }), monthlyDto("2026-09")] }),
    );

    expect(banner).toEqual({ periodLabel: "octobre 2026" });
  });

  it("relance réussie de cette période : plus de bandeau", () => {
    expect(failedMonthlyBanner(list({ invoices: [monthlyDto("2026-10"), monthlyDto("2026-09")] }))).toBeNull();
  });

  it("relance en cours de cette période : plus de bandeau", () => {
    expect(failedMonthlyBanner(list({ invoices: [monthlyDto("2026-10", { status: "PENDING" })] }))).toBeNull();
  });

  it("l'échec d'une période plus ancienne ne compte pas", () => {
    expect(
      failedMonthlyBanner(list({ invoices: [monthlyDto("2026-10"), monthlyDto("2026-09", { status: "FAILED" })] })),
    ).toBeNull();
  });

  it("retient la période la plus récente, quel que soit l'ordre de la liste", () => {
    const banner = failedMonthlyBanner(
      list({ invoices: [monthlyDto("2026-08"), monthlyDto("2026-10", { status: "FAILED" }), monthlyDto("2026-09")] }),
    );

    expect(banner).toEqual({ periodLabel: "octobre 2026" });
  });

  it("aucun export mensuel : pas de bandeau", () => {
    expect(failedMonthlyBanner(list())).toBeNull();
  });

  it("un export RGPD en échec ne déclenche pas le bandeau", () => {
    expect(failedMonthlyBanner(list({ rgpd: [exportDto({ status: "FAILED" })] }))).toBeNull();
  });
});

describe("codes d'erreur de l'API", () => {
  const smtp = new ApiError(409, { code: "SMTP_NOT_CONFIGURED", message: "texte serveur" });
  const inProgress = new ApiError(409, { code: "EXPORT_IN_PROGRESS" });

  it("reconnaît le 409 EXPORT_IN_PROGRESS uniquement", () => {
    expect(isExportInProgressError(inProgress)).toBe(true);
    expect(isExportInProgressError(new ApiError(409, { code: "AUTRE" }))).toBe(false);
    expect(isExportInProgressError(new ApiError(500, { code: "EXPORT_IN_PROGRESS" }))).toBe(false);
    expect(isExportInProgressError(new ApiError(409))).toBe(false);
    expect(isExportInProgressError(new Error("boom"))).toBe(false);
  });

  it("l'activation sans SMTP donne la notice de l'UI-SPEC, sans le message du serveur", () => {
    expect(setMonthlyErrorMessage(smtp)).toBe(
      "L'export mensuel nécessite l'envoi d'emails, non configuré sur cette instance.",
    );
    expect(setMonthlyErrorMessage(new ApiError(500))).toBe("Impossible de modifier l'export mensuel. Réessayez.");
  });

  it("la relance : une phrase par code connu, la phrase de l'UI-SPEC sinon", () => {
    expect(rerunErrorMessage(smtp)).toBe(
      "L'export mensuel nécessite l'envoi d'emails, non configuré sur cette instance.",
    );
    expect(rerunErrorMessage(inProgress)).toBe("Un export de ce mois est déjà en préparation.");
    expect(rerunErrorMessage(new ApiError(400, { code: "PERIOD_INVALID" }))).toBe("Ce mois ne peut pas être relancé.");
    expect(rerunErrorMessage(new ApiError(500))).toBe("Impossible de relancer l'export. Réessayez.");
    expect(rerunErrorMessage(new Error("boom"))).toBe("Impossible de relancer l'export. Réessayez.");
  });
});
