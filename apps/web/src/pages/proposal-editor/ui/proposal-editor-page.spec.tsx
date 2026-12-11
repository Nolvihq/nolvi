import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import type { Proposal } from "@/entities/proposal/model";
import { ProposalEditorPage } from "./proposal-editor-page";

// Seul un brouillon se modifie : titre en lecture seule, devis désactivé et plus d'indicateur d'enregistrement ensuite.

function render(status: Proposal["status"]): string {
  const client = new QueryClient();
  client.setQueryData(["proposals", "p1"], {
    id: "p1",
    dealId: "d1",
    title: "Refonte",
    bodyJson: { type: "doc", content: [] },
    status,
    lines: [],
    grandTotal: "0.00",
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/proposals/p1"]}>
        <Routes>
          <Route path="/proposals/:id" element={<ProposalEditorPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const LOCKED_QUOTE = '<fieldset disabled=""';
const READ_ONLY_TITLE = /<input[^>]*readOnly=""[^>]*value="Refonte"/i;

describe("verrou de l'éditeur selon le statut", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("fr");
  });

  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("laisse un brouillon modifiable", () => {
    const html = render("DRAFT");
    expect(html).not.toContain(LOCKED_QUOTE);
    expect(html).not.toMatch(READ_ONLY_TITLE);
    expect(html).toContain("Enregistré");
  });

  it.each(["SENT", "SIGNED"] as const)("verrouille une proposition %s", (status) => {
    const html = render(status);
    expect(html).toContain(LOCKED_QUOTE);
    expect(html).toMatch(READ_ONLY_TITLE);
    expect(html).not.toContain("Enregistré");
  });
});
