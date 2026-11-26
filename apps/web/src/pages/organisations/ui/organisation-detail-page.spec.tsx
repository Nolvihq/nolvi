import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { ClientOrgDto } from "@kessel/shared";
import { LegalInfoCard } from "./organisation-detail-page";

// Bloc « Informations légales » rendu en HTML statique (environnement node) : le code service Chorus Pro (D-15)
// n'apparaît que pour une entité publique qui en a un, en mono avec retour à la ligne des longues valeurs.
const LONG_CODE = "SERVICE-".repeat(12).slice(0, 100);

const clientOrg = (overrides: Partial<ClientOrgDto> = {}): ClientOrgDto => ({
  id: "c1",
  name: "Mairie de Lyon",
  siren: "21690123100011",
  country: "FR",
  street: "1 place de la Comédie",
  postalCode: "69001",
  city: "Lyon",
  isPublicEntity: true,
  routingAddress: null,
  serviceCode: "SERV-01",
  createdAt: "2026-11-26T00:00:00.000Z",
  ...overrides,
});

const render = (org: ClientOrgDto): string =>
  renderToStaticMarkup(
    <MemoryRouter>
      <LegalInfoCard clientOrg={org} />
    </MemoryRouter>,
  );

describe("LegalInfoCard : code service (D-15)", () => {
  it("affiche le code service d'une entité publique, en mono, sans débordement", () => {
    const html = render(clientOrg());
    expect(html).toContain("Code service");
    expect(html).toMatch(/<dd[^>]*font-mono[^>]*break-all[^>]*>SERV-01<\/dd>/);
    expect(html).toContain('class="min-w-0"');
  });

  it("garde une longue valeur entière dans le DOM, le CSS la fait passer à la ligne", () => {
    expect(render(clientOrg({ serviceCode: LONG_CODE }))).toContain(LONG_CODE);
  });

  it("n'affiche rien pour une entité non publique, même avec un code conservé", () => {
    const html = render(clientOrg({ isPublicEntity: false }));
    expect(html).not.toContain("Code service");
    expect(html).not.toContain("SERV-01");
  });

  it("n'affiche rien pour une entité publique sans code", () => {
    expect(render(clientOrg({ serviceCode: null }))).not.toContain("Code service");
    expect(render(clientOrg({ serviceCode: "  " }))).not.toContain("Code service");
  });
});
