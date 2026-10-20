import { describe, expect, it } from "vitest";
import { ApiError } from "@/shared/api/client";
import { SMTP_MISSING_BANNER, testEmailResultMessage } from "./model";

describe("testEmailResultMessage", () => {
  it("succès avec le destinataire", () => {
    expect(testEmailResultMessage({ ok: true, to: "a@b.fr" })).toBe("Email de test envoyé à a@b.fr.");
  });
  it("erreur générique", () => {
    expect(testEmailResultMessage({ ok: false, error: new Error("x") })).toBe(
      "Échec de l'envoi. Vérifiez la configuration SMTP ou réessayez.",
    );
    expect(testEmailResultMessage({ ok: false, error: new ApiError(502) })).toBe(
      "Échec de l'envoi. Vérifiez la configuration SMTP ou réessayez.",
    );
  });
  it("403 : propriétaire uniquement", () => {
    expect(testEmailResultMessage({ ok: false, error: new ApiError(403) })).toBe(
      "Seul le propriétaire peut envoyer un email de test.",
    );
  });
  it("bandeau SMTP absent", () => {
    expect(SMTP_MISSING_BANNER).toBe(
      "SMTP non configuré. Les emails ne partent pas ; les liens restent copiables. Renseignez les variables SMTP_* du serveur, puis redémarrez l'API.",
    );
  });
});
