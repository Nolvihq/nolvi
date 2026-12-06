import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";
import {
  REFUND_METHOD_OPTIONS,
  REFUND_NOTE_MAX_LENGTH,
  markRefundedErrorMessage,
  todayParisYmd,
  toMarkRefundInput,
  validateMarkRefunded,
} from "./model";

const BOUNDS = { today: "2026-10-18", issuedOn: "2026-10-01" };
const VALID = { date: "2026-10-05", method: "TRANSFER", note: "" } as const;

describe("todayParisYmd", () => {
  it("bascule sur le jour suivant après minuit Europe/Paris", () => {
    expect(todayParisYmd(new Date("2026-10-18T23:30:00Z"))).toBe("2026-10-19");
  });
});

describe("validateMarkRefunded", () => {
  it("date vide -> date requise", () => {
    expect(validateMarkRefunded({ ...VALID, date: "" }, BOUNDS)).toEqual({ date: "Date de remboursement requise." });
  });

  it("moyen vide -> moyen requis", () => {
    expect(validateMarkRefunded({ ...VALID, method: "" }, BOUNDS)).toEqual({ method: "Moyen de remboursement requis." });
  });

  it("date dans le futur (Paris) -> hors bornes", () => {
    expect(validateMarkRefunded({ ...VALID, date: "2026-10-19" }, BOUNDS)).toEqual({
      date: "La date doit être comprise entre l'émission de l'avoir et aujourd'hui.",
    });
  });

  it("date avant l'émission de l'avoir -> hors bornes", () => {
    expect(validateMarkRefunded({ ...VALID, date: "2026-09-30" }, BOUNDS)).toEqual({
      date: "La date doit être comprise entre l'émission de l'avoir et aujourd'hui.",
    });
  });

  it("bornes incluses : jour d'émission et aujourd'hui acceptés", () => {
    expect(validateMarkRefunded({ ...VALID, date: "2026-10-01" }, BOUNDS)).toEqual({});
    expect(validateMarkRefunded({ ...VALID, date: "2026-10-18" }, BOUNDS)).toEqual({});
  });

  it("date d'émission inconnue -> seule la borne haute s'applique", () => {
    expect(validateMarkRefunded({ ...VALID, date: "2020-01-01" }, { today: "2026-10-18", issuedOn: null })).toEqual({});
  });

  it("formulaire valide -> aucune erreur", () => {
    expect(validateMarkRefunded(VALID, BOUNDS)).toEqual({});
  });

  it("note de plus de 500 caractères -> refusée", () => {
    const tooLong = "x".repeat(REFUND_NOTE_MAX_LENGTH + 1);

    expect(Object.keys(validateMarkRefunded({ ...VALID, note: tooLong }, BOUNDS))).toEqual(["note"]);
    expect(validateMarkRefunded({ ...VALID, note: "x".repeat(REFUND_NOTE_MAX_LENGTH) }, BOUNDS)).toEqual({});
  });
});

describe("toMarkRefundInput", () => {
  it("date à minuit UTC, note rognée, note vide omise", () => {
    expect(toMarkRefundInput({ date: "2026-10-05", method: "CHECK", note: "  chèque n°12  " })).toEqual({
      date: "2026-10-05T00:00:00.000Z",
      method: "CHECK",
      note: "chèque n°12",
    });
    expect(toMarkRefundInput({ date: "2026-10-05", method: "OTHER", note: "   " })).toEqual({
      date: "2026-10-05T00:00:00.000Z",
      method: "OTHER",
    });
  });
});

describe("markRefundedErrorMessage", () => {
  const error = (status: number) => new ApiError(status, { message: "texte de l API à ne jamais afficher" });

  it("403 -> propriétaire seul", () => {
    expect(markRefundedErrorMessage(error(403))).toBe("Seul le propriétaire peut marquer un remboursement.");
  });

  it("409 -> statut changé", () => {
    expect(markRefundedErrorMessage(error(409))).toBe(
      "Le statut du remboursement a changé. Vérifiez-le avant de recommencer.",
    );
  });

  it("400 -> erreur de date", () => {
    expect(markRefundedErrorMessage(error(400))).toBe(
      "La date doit être comprise entre l'émission de l'avoir et aujourd'hui.",
    );
  });

  it("autre statut ou erreur inconnue -> message générique, jamais le texte de l'API", () => {
    expect(markRefundedErrorMessage(error(500))).toBe("Impossible d'enregistrer le remboursement. Réessayez.");
    expect(markRefundedErrorMessage(new Error("boom"))).toBe("Impossible d'enregistrer le remboursement. Réessayez.");
  });
});

describe("REFUND_METHOD_OPTIONS", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("fr");
  });

  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("liste TRANSFER, CHECK, OTHER avec les libellés français", () => {
    expect(REFUND_METHOD_OPTIONS.map((option) => [option.value, option.label])).toEqual([
      ["TRANSFER", "Virement"],
      ["CHECK", "Chèque"],
      ["OTHER", "Autre"],
    ]);
  });

  it("libellés résolus à l'appel : ils suivent la langue active", async () => {
    await i18n.changeLanguage("en");

    expect(REFUND_METHOD_OPTIONS.map((option) => option.label)).toEqual(["Bank transfer", "Cheque", "Other"]);
  });
});
