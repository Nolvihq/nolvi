import { describe, expect, it } from "vitest";
import { ApiError } from "@/shared/api/client";
import {
  EXPIRING_SOON_DAYS,
  expiryMessage,
  formatExpiry,
  isExpiringSoon,
  regenerateErrorMessage,
} from "./model";

const NOW = new Date("2027-01-01T12:00:00Z");
const DAY_MS = 86_400_000;

describe("formatExpiry", () => {
  it("formate en date Europe/Paris", () => {
    expect(formatExpiry("2027-01-30T22:59:00Z")).toBe("Valable jusqu'au 30/01/2027.");
  });

  it("bascule au jour suivant après minuit Paris", () => {
    expect(formatExpiry("2027-01-30T23:30:00Z")).toBe("Valable jusqu'au 31/01/2027.");
  });
});

describe("isExpiringSoon", () => {
  it("vrai à moins de 7 jours", () => {
    expect(isExpiringSoon(new Date(NOW.getTime() + 3 * DAY_MS).toISOString(), NOW)).toBe(true);
  });

  it("faux à 7 jours pile et au-delà", () => {
    expect(EXPIRING_SOON_DAYS).toBe(7);
    expect(isExpiringSoon(new Date(NOW.getTime() + 7 * DAY_MS).toISOString(), NOW)).toBe(false);
    expect(isExpiringSoon(new Date(NOW.getTime() + 30 * DAY_MS).toISOString(), NOW)).toBe(false);
  });

  it("faux si déjà expiré", () => {
    expect(isExpiringSoon(new Date(NOW.getTime() - DAY_MS).toISOString(), NOW)).toBe(false);
  });
});

describe("expiryMessage", () => {
  it("amber avec préfixe quand l'expiration est proche", () => {
    expect(expiryMessage("2027-01-04T10:00:00Z", NOW)).toEqual({
      tone: "amber",
      text: "Expire bientôt : valable jusqu'au 04/01/2027.",
    });
  });

  it("neutre sinon", () => {
    expect(expiryMessage("2027-01-30T22:59:00Z", NOW)).toEqual({
      tone: "neutral",
      text: "Valable jusqu'au 30/01/2027.",
    });
  });
});

describe("regenerateErrorMessage", () => {
  it("409 : paiement en cours", () => {
    expect(regenerateErrorMessage(new ApiError(409))).toBe(
      "Un paiement est en cours sur ce lien. Réessayez dans quelques minutes.",
    );
  });

  it("autre erreur : message générique", () => {
    expect(regenerateErrorMessage(new ApiError(500))).toBe("Impossible de régénérer le lien. Réessayez.");
    expect(regenerateErrorMessage(new Error("réseau"))).toBe("Impossible de régénérer le lien. Réessayez.");
  });
});
