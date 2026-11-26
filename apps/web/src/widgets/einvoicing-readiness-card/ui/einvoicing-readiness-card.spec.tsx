import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EInvoicingReadinessDto } from "@kessel/shared";
import { EInvoicingReadinessCard, EInvoicingReadinessCardView } from "./einvoicing-readiness-card";

// Carte compacte de la page d'accueil (07-UI-SPEC S3). La requête et le rôle sont simulés : on vérifie ce que le
// widget rend pour chaque état, et que la requête n'est activée que pour l'owner (aucune requête sinon, D-12).
const mocks = vi.hoisted(() => ({
  role: { isOwner: true, isLoading: false },
  query: { data: undefined, isPending: false, isError: false } as Record<string, unknown>,
  enabledCalls: [] as boolean[],
}));

vi.mock("@/shared/lib/use-is-owner", () => ({ useIsOwner: () => mocks.role }));
vi.mock("@/entities/einvoicing/readiness-api", () => ({
  EINVOICING_READINESS_KEY: ["einvoicing-readiness"],
  useEInvoicingReadiness: (enabled: boolean) => {
    mocks.enabledCalls.push(enabled);
    return mocks.query;
  },
}));

const esc = (text: string) => text.replaceAll("'", "&#x27;");

const readiness = (overrides: Partial<EInvoicingReadinessDto> = {}): EInvoicingReadinessDto => ({
  overall: "todo",
  legal: { state: "done", missing: [] },
  connection: { state: "connected", provider: "SUPER_PDP", env: "production", lastTestAt: null, lastTestOk: true, ready: true },
  invoices: { total: 0, counts: { waiting: 0, tracked: 0, collected: 0, rejected: 0, failed: 0 }, latestErrors: [] },
  clients: { frenchWithoutSiren: 0, publicEntities: 0 },
  ...overrides,
});

function renderCard(): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <EInvoicingReadinessCard />
    </MemoryRouter>,
  );
}

function renderView(dto: EInvoicingReadinessDto, now = "2026-11-26T12:00:00Z"): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <EInvoicingReadinessCardView dto={dto} now={new Date(now)} />
    </MemoryRouter>,
  );
}

beforeAll(async () => {
  const { i18n } = await import("@/shared/i18n");
  await i18n.changeLanguage("fr");
});

beforeEach(() => {
  mocks.role = { isOwner: true, isLoading: false };
  mocks.query = { data: undefined, isPending: false, isError: false };
  mocks.enabledCalls.length = 0;
});

describe("EInvoicingReadinessCard : qui voit quoi", () => {
  it("un membre : rien n'est rendu et la requête reste désactivée", () => {
    mocks.role = { isOwner: false, isLoading: false };
    mocks.query = { data: readiness(), isPending: false, isError: false };

    expect(renderCard()).toBe("");
    expect(mocks.enabledCalls).toEqual([false]);
  });

  it("rôle encore en chargement : rien n'est rendu et la requête reste désactivée", () => {
    mocks.role = { isOwner: false, isLoading: true };

    expect(renderCard()).toBe("");
    expect(mocks.enabledCalls).toEqual([false]);
  });

  it("owner : la requête est activée", () => {
    mocks.query = { data: readiness(), isPending: false, isError: false };

    renderCard();

    expect(mocks.enabledCalls).toEqual([true]);
  });

  it("owner, chargement : squelette h-24", () => {
    mocks.query = { data: undefined, isPending: true, isError: false };

    const html = renderCard();

    expect(html).toContain("h-24");
    expect(html).toContain("animate-pulse");
  });

  it("owner, erreur de chargement : rien n'est rendu", () => {
    mocks.query = { data: undefined, isPending: false, isError: true };

    expect(renderCard()).toBe("");
  });
});

describe("EInvoicingReadinessCardView : pas prêt", () => {
  it("titre, pastille À compléter, décompte et lien vers le détail", () => {
    const html = renderView(readiness({ legal: { state: "todo", missing: [{ scope: "seller", field: "siret", kind: "missing" }] } }));

    expect(html).toContain("Prêt pour le");
    expect(html).toContain("À compléter");
    expect(html).toContain(">279<");
    expect(html).toContain("jours restants");
    expect(html).toContain('href="/settings/einvoicing"');
    expect(html).toContain("Voir le détail");
    expect(html).toContain("min-h-11");
  });

  it("seules les lignes ouvertes, au pluriel", () => {
    const html = renderView(
      readiness({
        legal: {
          state: "todo",
          missing: [
            { scope: "seller", field: "siret", kind: "missing" },
            { scope: "seller", field: "legalStreet", kind: "missing" },
          ],
        },
        invoices: { total: 3, counts: { waiting: 0, tracked: 2, collected: 0, rejected: 1, failed: 0 }, latestErrors: [] },
      }),
    );

    expect(html).toContain("Identité légale incomplète : 2 informations à compléter");
    expect(html).toContain("1 facture en erreur de transmission");
    expect(html).not.toContain("Aucune plateforme connectée");
    expect(html).not.toContain("sans SIREN");
    expect(html.match(/<li /g)).toHaveLength(2);
  });

  it("connexion absente et clients sans SIREN : leurs phrases, aucun masquage possible", () => {
    const html = renderView(
      readiness({
        connection: { state: "none", provider: null, env: null, lastTestAt: null, lastTestOk: null, ready: false },
        clients: { frenchWithoutSiren: 1, publicEntities: 0 },
      }),
    );

    expect(html).toContain("Aucune plateforme connectée.");
    expect(html).toContain("1 client français sans SIREN");
    expect(html).not.toContain("<button");
  });

  it("jour de l'échéance : phrase d'aujourd'hui à la place du nombre", () => {
    const html = renderView(readiness({ clients: { frenchWithoutSiren: 1, publicEntities: 0 } }), "2027-08-31T23:30:00Z");

    expect(html).toContain(esc("C'est aujourd'hui"));
    expect(html).not.toContain("jours restants");
  });
});

describe("EInvoicingReadinessCardView : prêt", () => {
  it("se réduit à une ligne avec le lien, sans carte ni liste", () => {
    const html = renderView(readiness({ overall: "ready" }));

    expect(html).toContain("Prêt pour le");
    expect(html).toContain("2027.");
    expect(html).toContain("Voir le détail");
    expect(html).toContain('href="/settings/einvoicing"');
    expect(html).not.toContain("<ul");
    expect(html).not.toContain("rounded-lg border");
    expect(html).not.toContain("<h2");
  });
});

describe("EInvoicingReadinessCardView : anglais", () => {
  it("rend le titre, le décompte et une ligne en anglais", async () => {
    const { i18n } = await import("@/shared/i18n");
    await i18n.changeLanguage("en");

    const html = renderView(readiness({ clients: { frenchWithoutSiren: 2, publicEntities: 0 } }));

    expect(html).toContain("Ready for 1 September 2027");
    expect(html).toContain("days left");
    expect(html).toContain("2 French clients without a SIREN");
    expect(html).toContain("See the details");
  });
});
