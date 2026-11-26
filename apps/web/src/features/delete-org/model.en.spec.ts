import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ACCOUNT_ERROR_CODE } from "@kessel/shared";
import { ApiError } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";
import { deletionErrorView } from "./model";

// Les refus de suppression sont lus à l'appel dans la langue active ; le mot de passe reste le seul refus rattaché à un champ.

describe("features/delete-org/model en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("rattache le mot de passe incorrect à son champ", () => {
    const view = deletionErrorView(new ApiError(403, { code: ACCOUNT_ERROR_CODE.INVALID_PASSWORD }));

    expect(view).toEqual({ field: "password", message: "Incorrect password." });
  });

  it.each([
    [ACCOUNT_ERROR_CODE.EXPORT_NOT_DOWNLOADED, "Download the full export first."],
    [
      ACCOUNT_ERROR_CODE.ORG_HAS_OTHER_OWNERS,
      "Deletion is not possible: this organisation has several owners. Contact the instance administrator.",
    ],
    [
      ACCOUNT_ERROR_CODE.USER_OWNS_OTHER_ORG,
      "Deletion is not possible: your account owns another organisation. Contact the instance administrator.",
    ],
    [
      ACCOUNT_ERROR_CODE.EXPORT_IN_PROGRESS,
      "An export is being prepared. Wait until it is ready, then download it.",
    ],
    [ACCOUNT_ERROR_CODE.ORG_NAME_MISMATCH, "The name you typed does not match the organisation name."],
    [ACCOUNT_ERROR_CODE.KEEP_INVOICES_REQUIRED, "Tick the box confirming that you keep your invoices first."],
  ])("%s : phrase anglaise, hors champ", (code, message) => {
    expect(deletionErrorView(new ApiError(409, { code }))).toEqual({ field: null, message });
  });

  it("dit la limite de tentatives, l'indisponibilité et l'échec générique", () => {
    expect(deletionErrorView(new ApiError(429)).message).toBe("Too many attempts. Wait about 15 minutes before trying again.");
    expect(deletionErrorView(new ApiError(503)).message).toBe(
      "The server is temporarily unavailable. Wait a few minutes before trying again.",
    );
    expect(deletionErrorView(new Error("boom")).message).toBe("The deletion failed. Try again.");
  });

  it("garde en anglais l'irréversibilité, la liste de ce qui disparaît et la confirmation par le nom", () => {
    const intro = i18n.t("settings-data:delete.dialog.intro");

    expect(intro).toContain("permanent");
    expect(intro).toContain("your account, your organisation, your data and your files are deleted immediately");
    expect(i18n.t("settings-data:delete.body")).toContain("deleted immediately");
    expect(i18n.t("settings-data:delete.dialog.name_label", { name: "Acme" })).toBe(
      "Type the organisation name to confirm: Acme",
    );
    expect(i18n.t("settings-data:delete.dialog.title", { name: "Acme" })).toBe("Delete Acme?");
  });
});
