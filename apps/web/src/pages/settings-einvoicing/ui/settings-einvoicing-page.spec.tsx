import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { EInvoiceConnectionDto } from "@kessel/shared";
import { ConnectionCard, type ConnectionCardProps } from "./settings-einvoicing-page";

// Rendu statique (environnement node) de la carte de connexion : chaque état a son texte exact (06-UI-SPEC S1a).
// La langue est forcée en fr par test-setup.ts.

// renderToStaticMarkup échappe l'apostrophe en entité HTML.
const esc = (text: string) => text.replaceAll("'", "&#x27;");
const noop = () => undefined;

const dto = (overrides: Partial<EInvoiceConnectionDto> = {}): EInvoiceConnectionDto => ({
  state: "none",
  provider: "SUPER_PDP",
  env: null,
  companySiren: null,
  orgSiren: "552100554",
  lastTestAt: null,
  lastTestOk: null,
  activatedAt: null,
  ...overrides,
});

function render(connection: EInvoiceConnectionDto, overrides: Partial<ConnectionCardProps> = {}): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <ConnectionCard dto={connection} pending={null} onSubmit={noop} {...overrides} />
    </MemoryRouter>,
  );
}

describe("ConnectionCard : états de base", () => {
  it("état vide : titre, formulaire et bouton de connexion", () => {
    const html = render(dto());

    expect(html).toContain("Aucune plateforme connectée");
    expect(html).toContain("Connecter et tester");
    expect(html).toContain("SUPER PDP");
  });

  it("état connecté en production : pastille, environnement et SIREN groupé", () => {
    const html = render(
      dto({
        state: "connected",
        env: "production",
        companySiren: "552100554",
        lastTestAt: "2026-11-26T09:30:00.000Z",
        lastTestOk: true,
        activatedAt: "2026-11-26T09:30:00.000Z",
      }),
    );

    expect(html).toContain("Connectée");
    expect(html).toContain("Production");
    expect(html).toContain("552 100 554");
    expect(html).toContain(esc("Enregistrés, chiffrés"));
    expect(html).not.toContain("<input");
  });
});
