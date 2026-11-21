import { describe, expect, it } from "vitest";
import type { OrgExportDto, OrgExportListDto } from "@kessel/shared";
import { ApiError } from "@/shared/api/client";
import { canConfirmDeletion, createSubmitGuard, deletionErrorView, exportPrerequisiteView } from "./model";

const READY = {
  exportReady: true,
  keepInvoices: true,
  password: "motdepasse",
  typedName: "Acme SARL",
  orgName: "Acme SARL",
  pending: false,
};

describe("canConfirmDeletion (D-16, D-17)", () => {
  it("vrai seulement avec les quatre prérequis", () => {
    expect(canConfirmDeletion(READY)).toBe(true);
  });

  it.each([
    ["export non prêt", { exportReady: false }],
    ["case non cochée", { keepInvoices: false }],
    ["mot de passe vide", { password: "" }],
    ["nom vide", { typedName: "" }],
  ])("faux : %s", (_label, override) => {
    expect(canConfirmDeletion({ ...READY, ...override })).toBe(false);
  });

  it("faux si le nom diffère d'un caractère", () => {
    expect(canConfirmDeletion({ ...READY, typedName: "Acme SAR" })).toBe(false);
    expect(canConfirmDeletion({ ...READY, typedName: "Acme SARLL" })).toBe(false);
  });

  it("faux si seule la casse diffère", () => {
    expect(canConfirmDeletion({ ...READY, typedName: "acme sarl" })).toBe(false);
  });

  it("faux avec une espace finale ou initiale", () => {
    expect(canConfirmDeletion({ ...READY, typedName: "Acme SARL " })).toBe(false);
    expect(canConfirmDeletion({ ...READY, typedName: " Acme SARL" })).toBe(false);
  });

  it("faux pendant la suppression", () => {
    expect(canConfirmDeletion({ ...READY, pending: true })).toBe(false);
  });

  it("faux tant que le nom de l'organisation est inconnu", () => {
    expect(canConfirmDeletion({ ...READY, orgName: "", typedName: "" })).toBe(false);
  });

  it("un mot de passe fait d'espaces reste un mot de passe saisi", () => {
    expect(canConfirmDeletion({ ...READY, password: "  " })).toBe(true);
  });
});

function refusal(status: number, code?: string): ApiError {
  return new ApiError(status, code === undefined ? undefined : { code });
}

const GENERIC = { field: null, message: "La suppression a échoué. Réessayez." };

describe("deletionErrorView (U-19)", () => {
  it("INVALID_PASSWORD : rattaché au champ mot de passe", () => {
    expect(deletionErrorView(refusal(403, "INVALID_PASSWORD"))).toEqual({
      field: "password",
      message: "Mot de passe incorrect.",
    });
  });

  it.each([
    ["EXPORT_NOT_DOWNLOADED", 409, "Téléchargez d'abord l'export complet."],
    [
      "ORG_HAS_OTHER_OWNERS",
      409,
      "Suppression impossible : cette organisation a plusieurs propriétaires. Contactez l'administrateur de l'instance.",
    ],
    [
      "USER_OWNS_OTHER_ORG",
      409,
      "Suppression impossible : votre compte possède une autre organisation. Contactez l'administrateur de l'instance.",
    ],
  ])("%s : phrase de l'UI-SPEC, hors champ", (code, status, message) => {
    expect(deletionErrorView(refusal(status, code))).toEqual({ field: null, message });
  });

  it("chaque autre code connu a sa phrase, jamais le repli", () => {
    for (const [status, code] of [
      [409, "EXPORT_IN_PROGRESS"],
      [400, "ORG_NAME_MISMATCH"],
      [400, "KEEP_INVOICES_REQUIRED"],
    ] as const) {
      const view = deletionErrorView(refusal(status, code));
      expect(view.field).toBeNull();
      expect(view.message).not.toBe(GENERIC.message);
    }
  });

  it("429 : phrase d'attente, sans inviter à réessayer tout de suite", () => {
    expect(deletionErrorView(refusal(429))).toEqual({
      field: null,
      message: "Trop de tentatives. Patientez environ 15 minutes avant de réessayer.",
    });
  });

  it("503 : phrase d'indisponibilité temporaire", () => {
    expect(deletionErrorView(refusal(503))).toEqual({
      field: null,
      message: "Le serveur est momentanément indisponible. Patientez quelques minutes avant de réessayer.",
    });
  });

  it("repli générique : statut inconnu, code inconnu, erreur réseau", () => {
    expect(deletionErrorView(refusal(500))).toEqual(GENERIC);
    expect(deletionErrorView(refusal(409, "CODE_INCONNU"))).toEqual(GENERIC);
    expect(deletionErrorView(new TypeError("Failed to fetch"))).toEqual(GENERIC);
  });

  it("ne propage jamais le message du serveur", () => {
    const error = new ApiError(500, { message: "secret interne" });
    expect(deletionErrorView(error).message).not.toContain("secret");
  });
});

function exportDto(overrides: Partial<OrgExportDto>): OrgExportDto {
  return {
    id: "e1",
    kind: "RGPD",
    period: null,
    status: "DONE",
    delivery: null,
    sizeBytes: 10,
    createdAt: "2026-11-20T10:00:00.000Z",
    finishedAt: "2026-11-20T10:05:00.000Z",
    expiresAt: "2026-11-27T10:05:00.000Z",
    expired: false,
    downloadedAt: null,
    errorCode: null,
    ...overrides,
  };
}

function list(rgpd: OrgExportDto[], deletionExportReady = false): OrgExportListDto {
  return {
    rgpd,
    invoices: [],
    deletionExportReady,
    monthly: { enabled: false, available: false, recipient: null, periods: [] },
  };
}

describe("exportPrerequisiteView (prérequis 1)", () => {
  it("aucun export : à préparer", () => {
    expect(exportPrerequisiteView(list([]))).toEqual({
      state: "missing",
      satisfied: false,
      downloadId: null,
      downloadedOn: null,
    });
  });

  it("export en cours : en préparation, non satisfait", () => {
    const view = exportPrerequisiteView(list([exportDto({ status: "RUNNING", expiresAt: null })]));
    expect(view.state).toBe("preparing");
    expect(view.satisfied).toBe(false);
  });

  it("export prêt non téléchargé : lien vers cet export", () => {
    const view = exportPrerequisiteView(list([exportDto({ id: "e9" })]));
    expect(view).toMatchObject({ state: "ready", satisfied: false, downloadId: "e9" });
  });

  it("export expiré ou en échec : à préparer", () => {
    expect(exportPrerequisiteView(list([exportDto({ expired: true })])).state).toBe("missing");
    expect(exportPrerequisiteView(list([exportDto({ status: "FAILED" })])).state).toBe("missing");
  });

  it("jamais satisfait d'après downloadedAt seule : l'API doit le dire", () => {
    const downloaded = exportDto({ downloadedAt: "2026-11-20T11:00:00.000Z" });
    const view = exportPrerequisiteView(list([downloaded], false));
    expect(view.satisfied).toBe(false);
    expect(view.state).toBe("ready");
  });

  it("deletionExportReady : téléchargé, date JJ/MM/AAAA (heure de Paris)", () => {
    const downloaded = exportDto({ downloadedAt: "2026-11-20T23:30:00.000Z" });
    expect(exportPrerequisiteView(list([downloaded], true))).toMatchObject({
      state: "downloaded",
      satisfied: true,
      downloadedOn: "21/11/2026",
    });
  });

  it("deletionExportReady mais un nouvel export en cours : non satisfait (le serveur refuserait)", () => {
    const running = exportDto({ id: "e2", status: "PENDING", createdAt: "2026-11-21T08:00:00.000Z", expiresAt: null });
    const downloaded = exportDto({ downloadedAt: "2026-11-20T11:00:00.000Z" });
    const view = exportPrerequisiteView(list([running, downloaded], true));
    expect(view.state).toBe("preparing");
    expect(view.satisfied).toBe(false);
  });

  it("plusieurs exports prêts : le plus récent est proposé au téléchargement", () => {
    const older = exportDto({ id: "old", createdAt: "2026-11-18T10:00:00.000Z" });
    const newer = exportDto({ id: "new", createdAt: "2026-11-20T10:00:00.000Z" });
    expect(exportPrerequisiteView(list([older, newer])).downloadId).toBe("new");
  });
});

// Entrée répétée : `isPending` ne change qu'au rendu suivant, deux soumissions du même rendu partiraient (W10-47).
describe("createSubmitGuard", () => {
  it("laisse passer une seule soumission tant qu'elle n'est pas libérée", () => {
    const guard = createSubmitGuard();

    expect(guard.tryAcquire()).toBe(true);
    expect(guard.tryAcquire()).toBe(false);
    expect(guard.tryAcquire()).toBe(false);
  });

  it("accepte une nouvelle soumission après un échec (libération)", () => {
    const guard = createSubmitGuard();
    guard.tryAcquire();

    guard.release();

    expect(guard.tryAcquire()).toBe(true);
  });
});
