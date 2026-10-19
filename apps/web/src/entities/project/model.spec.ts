import { describe, expect, it } from "vitest";
import {
  HOURLY_RATE_INVALID_MESSAGE,
  HOURLY_RATE_INVALIDATES,
  PROJECT_TIME_AGGREGATE_KEY,
  hourlyRateSuccessMessage,
  isHourlyRateUndefined,
  isHourlyRateUnchanged,
  parseHourlyRate,
  projectStatusFormSchema,
} from "./model";

// Schéma zod du formulaire projet (PROJ-04/05) — miroir web du contrat serveur UpdateProjectStatusInput.
// Ce fichier est RED jusqu'au Plan 04 (./model n'existe pas encore — l'import échoue, c'est attendu).
//
// Prouve (une fois GREEN) :
//  - accepte ACTIVE / COMPLETED / CANCELLED (enum ProjectStatus)
//  - rejette un statut hors enum (ex: "ARCHIVED", "")

describe("projectStatusFormSchema", () => {
  it("accepte ACTIVE", () => {
    const result = projectStatusFormSchema.safeParse({ status: "ACTIVE" });
    expect(result.success).toBe(true);
  });

  it("accepte COMPLETED", () => {
    const result = projectStatusFormSchema.safeParse({ status: "COMPLETED" });
    expect(result.success).toBe(true);
  });

  it("accepte CANCELLED", () => {
    const result = projectStatusFormSchema.safeParse({ status: "CANCELLED" });
    expect(result.success).toBe(true);
  });

  it("rejette un statut hors enum (ARCHIVED)", () => {
    const result = projectStatusFormSchema.safeParse({ status: "ARCHIVED" });
    expect(result.success).toBe(false);
  });

  it("rejette une chaîne vide", () => {
    const result = projectStatusFormSchema.safeParse({ status: "" });
    expect(result.success).toBe(false);
  });

  it("rejette undefined (champ obligatoire)", () => {
    const result = projectStatusFormSchema.safeParse({});
    expect(result.success).toBe(false);
  });
});

describe("parseHourlyRate", () => {
  it("normalise la virgule", () => {
    expect(parseHourlyRate("120,5")).toEqual({ ok: true, value: "120.5" });
  });

  it("trim les espaces", () => {
    expect(parseHourlyRate("  80 ")).toEqual({ ok: true, value: "80" });
  });

  it("accepte 0", () => {
    expect(parseHourlyRate("0")).toEqual({ ok: true, value: "0" });
  });

  it.each(["12,345", "abc", "", "-5", "12345678"])("rejette %j", (raw) => {
    expect(parseHourlyRate(raw)).toEqual({ ok: false, error: HOURLY_RATE_INVALID_MESSAGE });
  });

  it("expose le message UI-SPEC", () => {
    expect(HOURLY_RATE_INVALID_MESSAGE).toBe("Taux invalide : saisissez un montant en euros, 2 décimales maximum.");
  });
});

describe("isHourlyRateUndefined", () => {
  it.each([
    ["0.00", true],
    ["0", true],
    ["120.00", false],
    ["0.50", false],
  ])("%s -> %s", (rate, expected) => {
    expect(isHourlyRateUndefined(rate)).toBe(expected);
  });
});

describe("hourlyRateSuccessMessage", () => {
  it("ancien taux 0 et nouveau > 0 : mentionne la mise à jour des saisies", () => {
    expect(hourlyRateSuccessMessage("0.00", "120.50")).toBe(
      "Taux horaire enregistré. Les saisies non facturées à 0 € ont été mises à jour.",
    );
  });

  it("taux déjà défini : message simple", () => {
    expect(hourlyRateSuccessMessage("80.00", "120.00")).toBe("Taux horaire enregistré.");
  });

  it("nouveau taux 0 : message simple", () => {
    expect(hourlyRateSuccessMessage("120.00", "0")).toBe("Taux horaire enregistré.");
  });

  it("0 vers 0 : message simple", () => {
    expect(hourlyRateSuccessMessage("0.00", "0")).toBe("Taux horaire enregistré.");
  });
});

describe("HOURLY_RATE_INVALIDATES", () => {
  it("invalide projets, projet, agrégat, rentabilité, saisies et factures", () => {
    const keys = HOURLY_RATE_INVALIDATES("p1");
    expect(keys).toEqual(
      expect.arrayContaining([
        ["projects"],
        ["project", "p1"],
        ["time-entries", "aggregate"],
        ["profitability"],
        ["time-entries"],
        ["invoices"],
      ]),
    );
  });

  it("clé d'agrégat préfixée par la clé invalidée", () => {
    expect(PROJECT_TIME_AGGREGATE_KEY("p1").slice(0, 2)).toEqual(["time-entries", "aggregate"]);
  });
});

describe("isHourlyRateUnchanged", () => {
  it.each([
    ["120.00", "120", true],
    ["120.50", "120,5", true],
    ["0.00", "0", true],
    ["120.00", "121", false],
    ["0.00", "0,01", false],
  ])("%s vs %s -> %s", (current, input, expected) => {
    expect(isHourlyRateUnchanged(current, input)).toBe(expected);
  });
});
