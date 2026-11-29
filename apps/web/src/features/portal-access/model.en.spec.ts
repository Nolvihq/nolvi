import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import {
  PORTAL_LINK_VALIDITY,
  portalIssueErrorToast,
  portalLinkValidity,
  portalSendDisabledReason,
  portalSendToast,
} from "./model";
import { PortalAccessSection } from "./ui/portal-access-section";

// Les messages du bloc sont lus à l'appel : la langue active à ce moment-là fait foi.

describe("features/portal-access en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("renvoie les messages du modèle en anglais", () => {
    expect(portalLinkValidity()).toBe("The link is valid for 24 hours.");
    expect(portalIssueErrorToast()).toBe("Could not generate the portal access. Try again.");
    expect(portalSendDisabledReason({ mailDisabled: false, contactEmail: " " })).toBe(
      "This contact has no email address.",
    );
    expect(portalSendDisabledReason({ mailDisabled: false, contactEmail: "a@b.fr" })).toBeNull();
  });

  it("annonce l'envoi sans le lien, et l'échec avec la copie manuelle", () => {
    expect(portalSendToast({ emailSent: true, email: "a@b.fr" })).toBe("Portal access sent to a@b.fr.");
    const failed = portalSendToast({ emailSent: false, email: "a@b.fr" });
    expect(failed).toBe("Could not send the portal access. Copy the link and send it manually.");
    expect(failed).not.toMatch(/https?:/);
  });

  it("garde la référence française figée de la constante exportée", () => {
    expect(PORTAL_LINK_VALIDITY).toBe("Le lien est valable 24 h.");
  });

  it("rend la section en anglais", () => {
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(PortalAccessSection, { contact: { id: "c1", email: "a@b.fr" } }),
      ),
    );
    expect(html).toContain("Portal access");
    expect(html).toContain("Generate portal access");
    expect(html).toContain("Send portal access by email");
    expect(html).toContain("The link is valid for 24 hours.");
  });
});
