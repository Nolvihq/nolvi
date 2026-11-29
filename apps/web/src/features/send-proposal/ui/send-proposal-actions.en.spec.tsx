import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { SendProposalActions } from "./send-proposal-actions";

// Actions d'envoi de la proposition : boutons selon le statut, dans la langue active (I18N-01).

function render(status: "DRAFT" | "SENT" | "SIGNED"): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <SendProposalActions proposalId="p1" status={status} title="Site" flush={async () => {}} />
    </QueryClientProvider>,
  );
}

describe("SendProposalActions en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("propose Send pour un brouillon", () => {
    expect(render("DRAFT")).toContain("Send");
  });

  it("propose de copier le lien client une fois envoyée", () => {
    expect(render("SENT")).toContain("Copy the client link");
  });

  it("propose le PDF signé une fois signée", () => {
    expect(render("SIGNED")).toContain("Download the signed PDF");
  });

  it("garde les libellés français après retour à fr", async () => {
    await i18n.changeLanguage("fr");
    expect(render("DRAFT")).toContain("Envoyer");
    expect(render("SIGNED")).toContain("Télécharger le PDF signé");
  });
});
