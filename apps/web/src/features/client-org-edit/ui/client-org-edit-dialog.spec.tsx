import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ClientOrgEditDialog, type EditableClientOrg } from "./client-org-edit-dialog";

// Rendu statique (environnement node, sans DOM) du dialogue client : le champ « Code service Chorus Pro »
// (D-15, UI-SPEC S6 point 1) est présent pour une entité publique française, absent sinon, verrouillé pour un
// non-owner. Le contenu du Dialog Radix passe par un portail que le rendu serveur ne produit pas : on le remplace
// par un conteneur transparent. L'envoi du code (valeur, effacement, champ masqué) ; la valeur initiale est non contrôlée, donc absente du rendu statique est couvert par model.spec.ts.
const mocks = vi.hoisted(() => ({ isOwner: true }));

vi.mock("@/shared/lib/use-is-owner", () => ({
  useIsOwner: () => ({ isOwner: mocks.isOwner, isLoading: false }),
}));
vi.mock("@/shared/ui/dialog", () => ({
  Dialog: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
}));

const clientOrg = (overrides: Partial<EditableClientOrg> = {}): EditableClientOrg => ({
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
  ...overrides,
});

function render(org: EditableClientOrg, isOwner = true): string {
  mocks.isOwner = isOwner;
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <ClientOrgEditDialog open onOpenChange={() => undefined} clientOrg={org} />
    </QueryClientProvider>,
  );
}

// La classe Tailwind contient « disabled: » : on cherche l'attribut HTML, pas le mot.
const DISABLED_ATTRIBUTE = /\sdisabled=""/;
const SERVICE_CODE_INPUT = /<input[^>]*id="client-org-service-code"[^>]*>/;

describe("ClientOrgEditDialog : code service Chorus Pro (D-15)", () => {
  it("affiche le champ mono, borné à 100 caractères, avec son aide, pour l'owner d'une entité publique", () => {
    const html = render(clientOrg());
    const input = SERVICE_CODE_INPUT.exec(html)?.[0] ?? "";
    expect(input).toContain('maxLength="100"');
    expect(input).toContain("font-mono");
    expect(input).not.toMatch(DISABLED_ATTRIBUTE);
    expect(html).toContain("Code service Chorus Pro (facultatif)");
    expect(html).toContain("Code du service destinataire déclaré dans Chorus Pro.");
  });

  it("masque le champ quand l'entité n'est pas publique", () => {
    const html = render(clientOrg({ isPublicEntity: false }));
    expect(html).not.toContain("client-org-service-code");
    expect(html).not.toContain("Code service Chorus Pro");
  });

  it("masque le champ hors France, même si l'entité était marquée publique", () => {
    expect(render(clientOrg({ country: "BE" }))).not.toContain("client-org-service-code");
  });

  it("verrouille le champ et annonce le droit owner pour un membre", () => {
    const html = render(clientOrg(), false);
    expect(SERVICE_CODE_INPUT.exec(html)?.[0]).toMatch(DISABLED_ATTRIBUTE);
    expect(html).toContain('id="client-org-service-code-owner-help"');
  });
});
