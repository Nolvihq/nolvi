import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { InvoiceDetailDto } from "@kessel/shared";
import { describe, expect, it } from "vitest";
import { DraftEditor } from "./draft-editor";

// Rendu HTML statique de l'éditeur de brouillon : ancres de la checklist et aide de l'échéance (D-16).
// Le focus réel (clic « Modifier les lignes ») est joué dans un vrai navigateur par l'UAT.

const INVOICE = {
  id: "inv-1",
  docType: "INVOICE",
  status: "DRAFT",
  isDeposit: false,
  dueDate: null,
  operationCategory: "SERVICES",
  deliveryAddress: null,
  updatedAt: "2026-11-01T10:00:00.000Z",
  lines: [],
} as unknown as InvoiceDetailDto;

function render(): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <DraftEditor invoice={INVOICE} vatEdits={{}} defaultVat={20} vatLocked={false} />
    </QueryClientProvider>,
  );
}

describe("DraftEditor, ancres de la checklist", () => {
  it("le conteneur des lignes libres porte l'id draft-lines et reste focusable", () => {
    const html = render();

    expect(html).toMatch(/<div id="draft-lines" tabindex="-1">/);
  });

  it("le champ d'échéance garde l'id draft-due-date", () => {
    expect(render()).toContain('id="draft-due-date"');
  });
});
