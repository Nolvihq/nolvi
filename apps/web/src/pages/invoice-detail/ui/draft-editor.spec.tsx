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

function render(dueDateRequired = true, isDeposit = false): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <DraftEditor
        invoice={INVOICE}
        vatEdits={{}}
        defaultVat={20}
        vatLocked={false}
        dueDateRequired={dueDateRequired}
        isDeposit={isDeposit}
      />
    </QueryClientProvider>,
  );
}

function dueDateInput(html: string): string {
  const match = html.match(/<input[^>]*id="draft-due-date"[^>]*>/);
  expect(match).not.toBeNull();
  return match![0];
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

describe("DraftEditor, aide de l'échéance (D-16)", () => {
  it("échéance exigée : champ required et aria-required, aide liée par aria-describedby", () => {
    const html = render(true);
    const input = dueDateInput(html);

    expect(input).toContain("required");
    expect(input).toContain('aria-required="true"');
    expect(input).toContain('aria-describedby="draft-due-date-help"');
    expect(html).toContain(
      "Obligatoire pour émettre. Préremplie à 30 jours après la création du brouillon, modifiable.",
    );
  });

  it("acompte payé non exigé : aide facultative, champ non requis", () => {
    const html = render(false, true);
    const input = dueDateInput(html);

    expect(input).not.toContain("required");
    expect(input).not.toContain("aria-required");
    expect(html).toContain("Facultative : cette facture d&#x27;acompte est déjà payée.");
  });

  it("net nul non exigé : aide facultative du net à 0 €", () => {
    const html = render(false, false);

    expect(dueDateInput(html)).not.toContain("required");
    expect(html).toContain("Facultative : le net à payer est de 0 €.");
  });

  it("l'éditeur ne modifie pas la valeur : un brouillon sans échéance reste vide", () => {
    expect(dueDateInput(render(true))).toContain('value=""');
  });
});
