import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MissingLegalField } from "@kessel/shared";
import { i18n } from "@/shared/i18n";
import { groupChecklist } from "@/entities/invoice/model";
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

describe("groupChecklist", () => {
  it("sépare par groupe en gardant l'ordre ; un item sans groupe est legal", () => {
    const a: MissingLegalField = { scope: "seller", field: "siret" };
    const b: MissingLegalField = { scope: "buyer", field: "siren", kind: "invalid", group: "transmission" };
    const c: MissingLegalField = { scope: "invoice", field: "dueDate", group: "legal" };
    const d: MissingLegalField = { scope: "buyer", field: "routingAddress", kind: "invalid", group: "transmission" };
    expect(groupChecklist([a, b, c, d])).toEqual({ legal: [a, c], transmission: [b, d] });
    expect(groupChecklist([])).toEqual({ legal: [], transmission: [] });
  });
});

describe("LegalChecklist, groupes et état complet", () => {
  const LEGAL: MissingLegalField = { scope: "invoice", field: "dueDate", kind: "missing", group: "legal" };
  const TRANSMISSION: MissingLegalField = {
    scope: "buyer",
    field: "siren",
    kind: "invalid",
    group: "transmission",
  };

  it("seulement des items legal : aucun sous-titre", () => {
    const html = render([LEGAL], true);
    expect(html).not.toContain("<h3");
    expect(html).not.toContain("Pour la transmission à la plateforme");
  });

  it("items legal et transmission : deux sous-titres dans l'ordre, chacun avec sa liste", () => {
    const html = render([LEGAL, TRANSMISSION], true);
    const legalAt = html.indexOf("Mentions obligatoires");
    const transmissionAt = html.indexOf("Pour la transmission à la plateforme");
    expect(html.match(/<h3/g)).toHaveLength(2);
    expect(legalAt).toBeGreaterThan(-1);
    expect(transmissionAt).toBeGreaterThan(legalAt);
    expect(html.match(/<ul/g)).toHaveLength(2);
    const dueAt = html.indexOf("Date d&#x27;échéance de la facture");
    expect(dueAt).toBeGreaterThan(legalAt);
    expect(dueAt).toBeLessThan(transmissionAt);
  });

  it("aucun item : encadré vert, texte complet et résumé au singulier ou pluriel sr-only", () => {
    const empty = render([], true);
    expect(empty).toContain("Informations complètes. La facture peut être émise.");
    expect(empty).toContain("border-green-200");
    expect(render([LEGAL], true)).toContain("1 information à compléter");
    expect(render([LEGAL, TRANSMISSION], true)).toContain("2 informations à compléter");
  });

  it("le titre h2 garde son id et devient focalisable", () => {
    const html = render([LEGAL], true);
    expect(html).toContain('id="legal-checklist-title"');
    expect(html).toContain('tabindex="-1"');
  });
});

describe("LegalChecklist en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("sous-titres, résumé et texte complet traduits", () => {
    const html = render(
      [
        { scope: "invoice", field: "dueDate", kind: "missing", group: "legal" },
        { scope: "buyer", field: "siren", kind: "invalid", group: "transmission" },
      ],
      true,
    );
    expect(html).toContain("Required information");
    expect(html).toContain("For sending to the platform");
    expect(html).toContain("2 items to complete");
    expect(render([], true)).toContain("Information complete. The invoice can be issued.");
  });
});
