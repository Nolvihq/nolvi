import { describe, expect, it } from "vitest";
import { MAIL_DISABLED_TOOLTIP } from "@/entities/mail/model";
import { PORTAL_LINK_VALIDITY, portalSendDisabledReason, portalSendToast } from "./model";

describe("portalSendDisabledReason", () => {
  it("SMTP absent : raison SMTP", () => {
    expect(portalSendDisabledReason({ mailDisabled: true, contactEmail: "a@b.fr" })).toBe(MAIL_DISABLED_TOOLTIP);
  });
  it("contact sans email", () => {
    expect(portalSendDisabledReason({ mailDisabled: false, contactEmail: null })).toBe(
      "Ce contact n'a pas d'adresse email.",
    );
    expect(portalSendDisabledReason({ mailDisabled: false, contactEmail: " " })).toBe(
      "Ce contact n'a pas d'adresse email.",
    );
  });
  it("actif", () => {
    expect(portalSendDisabledReason({ mailDisabled: false, contactEmail: "a@b.fr" })).toBeNull();
  });
});

describe("portalSendToast", () => {
  it("envoyé", () => {
    expect(portalSendToast({ emailSent: true, email: "a@b.fr" })).toBe("Accès portail envoyé à a@b.fr.");
  });
  it("échec : copie manuelle, sans lien", () => {
    const msg = portalSendToast({ emailSent: false, email: "a@b.fr" });
    expect(msg).toBe("Impossible d'envoyer l'accès portail. Copiez le lien et transmettez-le manuellement.");
    expect(msg).not.toMatch(/https?:/);
  });
  it("validité", () => {
    expect(PORTAL_LINK_VALIDITY).toBe("Le lien est valable 24 h.");
  });
});
