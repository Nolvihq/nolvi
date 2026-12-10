import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { defaultDueDate, type ClientOrgDto, type InvoiceDetailDto } from "@nolvi/shared";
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
  bank: { statementUpTo: null, transferPending: false, statementBeforeDueDate: false },
} as unknown as InvoiceDetailDto;

const PUBLIC_CLIENT = { id: "c-1", isPublicEntity: true, serviceCode: null } as unknown as ClientOrgDto;
const PRIVATE_CLIENT = { id: "c-2", isPublicEntity: false, serviceCode: null } as unknown as ClientOrgDto;

function render(
  dueDateRequired = true,
  isDeposit = false,
  client: ClientOrgDto | null = null,
  invoice: InvoiceDetailDto = INVOICE,
): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <DraftEditor
        client={client}
        invoice={invoice}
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
      "Obligatoire pour émettre. Préremplie à 30 jours, recalculée à l&#x27;émission tant que vous ne la modifiez pas.",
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

describe("DraftEditor, échéance retenue à l'émission (D-16, WR-01)", () => {
  // Créé il y a 10 jours avec son préremplissage (+30 jours) : un préremplissage intact suit le jour d'émission.
  const created = new Date(Date.now() - 10 * 24 * 3600 * 1000);
  // Même règle que la production (jour de Paris), sinon la fixture diverge entre minuit UTC et minuit Paris.
  const prefill = defaultDueDate(created);
  const untouched = {
    ...INVOICE,
    createdAt: created.toISOString(),
    dueDate: prefill.toISOString(),
  } as unknown as InvoiceDetailDto;

  it("préremplissage intact : la date qui sera figée est annoncée, liée à l'échéance", () => {
    const html = render(true, false, null, untouched);

    expect(html).toContain('id="draft-due-date-refresh"');
    expect(html).toContain("Si vous émettez aujourd&#x27;hui, l&#x27;échéance sera le");
    expect(dueDateInput(html)).toContain('aria-describedby="draft-due-date-help draft-due-date-refresh"');
  });

  it("échéance saisie (différente du préremplissage) : aucune annonce", () => {
    const typed = { ...untouched, dueDate: "2099-01-01T00:00:00.000Z" } as unknown as InvoiceDetailDto;

    expect(render(true, false, null, typed)).not.toContain("draft-due-date-refresh");
  });

  it("sans échéance : aucune annonce", () => {
    expect(render(true)).not.toContain("draft-due-date-refresh");
  });
});

describe("DraftEditor, n° d'engagement Chorus Pro (D-15)", () => {
  const withCommitment = { ...INVOICE, commitmentNumber: "EJ-2026-01" } as unknown as InvoiceDetailDto;

  function commitmentInput(html: string): string {
    const match = html.match(/<input[^>]*id="draft-commitment-number"[^>]*>/);
    expect(match).not.toBeNull();
    return match![0];
  }

  it("client public : le champ suit l'échéance, en mono, borné à 100 caractères, aide liée", () => {
    const html = render(true, false, PUBLIC_CLIENT, withCommitment);
    const input = commitmentInput(html);

    expect(html.indexOf('id="draft-due-date"')).toBeLessThan(html.indexOf('id="draft-commitment-number"'));
    expect(input).toContain("font-mono");
    expect(input).toContain('maxLength="100"');
    expect(input).toContain('value="EJ-2026-01"');
    expect(input).toContain('aria-describedby="draft-commitment-number-help"');
    expect(html).toContain("Numéro d&#x27;engagement (facultatif)");
    expect(html).toContain("Il figure sur la facture.");
  });

  it("client public sans n° enregistré : champ vide", () => {
    expect(commitmentInput(render(true, false, PUBLIC_CLIENT))).toContain('value=""');
  });

  it("client non public ou absent : aucun champ", () => {
    expect(render(true, false, PRIVATE_CLIENT, withCommitment)).not.toContain("draft-commitment-number");
    expect(render(true, false, null, withCommitment)).not.toContain("draft-commitment-number");
  });
});

describe("DraftEditor, code service du client (D-15)", () => {
  const withCode = { ...PUBLIC_CLIENT, serviceCode: "SERV-01" } as unknown as ClientOrgDto;

  it("client public avec code : ligne en lecture seule en mono, lien vers la fiche, aide", () => {
    const html = render(true, false, withCode);

    expect(html).toContain("Code service du client");
    expect(html).toMatch(/<span[^>]*font-mono[^>]*>SERV-01<\/span>/);
    expect(html).toContain("Modifier le client");
    expect(html).toContain("Modifiable dans la fiche du client.");
    expect(html.indexOf('id="draft-commitment-number"')).toBeLessThan(html.indexOf("Code service du client"));
  });

  it("client public sans code : « Non renseigné » en gris", () => {
    const html = render(true, false, PUBLIC_CLIENT);

    expect(html).toMatch(/<span[^>]*text-slate-400[^>]*>Non renseigné<\/span>/);
    expect(html).toContain("Modifier le client");
  });

  it("client non public : aucune ligne de code service", () => {
    const html = render(true, false, PRIVATE_CLIENT);

    expect(html).not.toContain("Code service du client");
    expect(html).not.toContain("Modifier le client");
  });
});
