import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { MissingLegalField } from "@kessel/shared";
import { LegalChecklist } from "./legal-checklist";

// Rendu HTML statique de la carte « Avant d'émettre » : libellés, bouton de correction, groupes.
// Le clic lui-même (focus + scroll) est joué dans un vrai navigateur ; ici on vérifie ce qui est rendu.

const DUE_DATE: MissingLegalField = { scope: "invoice", field: "dueDate", kind: "missing", group: "legal" };

function render(missing: MissingLegalField[], withHandler: boolean, isOwner = true): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <LegalChecklist
        missing={missing}
        isOwner={isOwner}
        client={null}
        onAttachClient={() => undefined}
        onFocusTarget={withHandler ? () => undefined : undefined}
      />
    </MemoryRouter>,
  );
}

describe("LegalChecklist, item de portée facture", () => {
  it("avec un gestionnaire : libellé de l'échéance et un bouton de correction", () => {
    const html = render([DUE_DATE], true);
    expect(html).toContain("Date d&#x27;échéance de la facture");
    expect(html).toContain("<button");
    expect(html).toContain("Renseigner l&#x27;échéance");
  });

  it("sans gestionnaire : libellé seul, aucun bouton", () => {
    const html = render([DUE_DATE], false);
    expect(html).toContain("Date d&#x27;échéance de la facture");
    expect(html).not.toContain("<button");
  });
});

describe("LegalChecklist, item vendeur et acheteur", () => {
  const VAT: MissingLegalField = { scope: "seller", field: "vatNumber", kind: "missing", group: "legal" };

  it("numéro de TVA : lien vers /settings/vat pour le propriétaire", () => {
    const html = render([VAT], true);
    expect(html).toContain('href="/settings/vat"');
    expect(html).toContain("Corriger la TVA");
  });

  it("numéro de TVA : indication propriétaire pour un non-propriétaire", () => {
    const html = render([VAT], true, false);
    expect(html).not.toContain("/settings/vat");
    expect(html).toContain("À compléter par le propriétaire de l&#x27;organisation.");
  });

  it("autre champ vendeur : lien vers /settings/legal", () => {
    const html = render([{ scope: "seller", field: "siret", kind: "invalid", group: "legal" }], true);
    expect(html).toContain('href="/settings/legal"');
    expect(html).toContain("Le SIRET de votre organisation n&#x27;est pas valide");
  });

  it("adresse de routage du client : indication propriétaire pour un non-propriétaire", () => {
    const html = render([{ scope: "buyer", field: "routingAddress", kind: "invalid", group: "transmission" }], true, false);
    expect(html).toContain("À compléter par le propriétaire de l&#x27;organisation.");
    expect(html).not.toContain("Modifier le client");
  });
});
