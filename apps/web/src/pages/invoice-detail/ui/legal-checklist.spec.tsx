import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { MissingLegalField } from "@kessel/shared";
import { LegalChecklist } from "./legal-checklist";

// Rendu HTML statique de la carte « Avant d'émettre » : libellés, bouton de correction, groupes.
// Le clic lui-même (focus + scroll) est joué dans un vrai navigateur ; ici on vérifie ce qui est rendu.

const DUE_DATE: MissingLegalField = { scope: "invoice", field: "dueDate", kind: "missing", group: "legal" };

function render(missing: MissingLegalField[], withHandler: boolean): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <LegalChecklist
        missing={missing}
        isOwner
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
