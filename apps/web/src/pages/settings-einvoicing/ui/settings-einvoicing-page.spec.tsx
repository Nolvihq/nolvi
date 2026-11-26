import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { EInvoiceConnectionDto, EInvoicingReadinessDto } from "@kessel/shared";
import { ConnectionCard, SettingsEinvoicingPage, type ConnectionCardProps } from "./settings-einvoicing-page";

// Les requêtes de lecture sont simulées pour rendre la page entière en HTML statique : un état de la requête
// de préparation, un état de la requête de connexion, un rôle. Les mutations restent celles du module.
const mocks = vi.hoisted(() => ({
  isOwner: true,
  readiness: { data: undefined, isPending: false, isError: false, refetch: () => undefined } as Record<string, unknown>,
  connection: { data: undefined, isPending: false, isError: false, refetch: () => undefined } as Record<string, unknown>,
  readinessEnabled: [] as boolean[],
}));

vi.mock("@/shared/lib/use-is-owner", () => ({
  useIsOwner: () => ({ isOwner: mocks.isOwner, isLoading: false }),
}));
vi.mock("@/entities/einvoicing/readiness-api", () => ({
  EINVOICING_READINESS_KEY: ["einvoicing-readiness"],
  useEInvoicingReadiness: (enabled: boolean) => {
    mocks.readinessEnabled.push(enabled);
    return mocks.readiness;
  },
}));
vi.mock("@/entities/einvoicing/connection-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/entities/einvoicing/connection-api")>()),
  useEInvoiceConnection: () => mocks.connection,
}));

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
      <ConnectionCard
        dto={connection}
        formOpen={false}
        pending={null}
        error={null}
        disconnectOpen={false}
        disconnectPending={false}
        onOpenForm={noop}
        onCloseForm={noop}
        onSubmit={noop}
        onTest={noop}
        onDisconnectOpenChange={noop}
        onDisconnectConfirm={noop}
        {...overrides}
      />
    </MemoryRouter>,
  );
}

const connected = (overrides: Partial<EInvoiceConnectionDto> = {}): EInvoiceConnectionDto =>
  dto({
    state: "connected",
    env: "production",
    companySiren: "552100554",
    lastTestAt: "2026-11-26T09:30:00.000Z",
    lastTestOk: true,
    activatedAt: "2026-11-26T09:30:00.000Z",
    ...overrides,
  });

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

describe("ConnectionCard : états de la carte (S1a)", () => {
  it("SIREN d'org manquant : notice, lien vers l'identité légale, aucun champ", () => {
    const html = render(dto({ orgSiren: null }));

    expect(html).toContain(esc("Renseignez le SIREN de votre organisation avant de connecter une plateforme."));
    expect(html).toContain('href="/settings/legal"');
    expect(html).toContain('role="status"');
    expect(html).not.toContain("<input");
    expect(html).not.toContain("Connecter et tester");
  });

  it("bac à sable : pastille ambre et notice de test", () => {
    const html = render(connected({ env: "sandbox" }));

    expect(html).toContain("Bac à sable");
    expect(html).toContain("bg-amber-100 text-amber-700");
    expect(html).toContain("vos factures sont envoyées à des sociétés fictives");
  });

  it("production : aucune notice de bac à sable", () => {
    expect(render(connected())).not.toContain("sociétés fictives");
  });

  it("à rétablir : pastille, notice, formulaire ouvert d'office aux champs vides", () => {
    const html = render(connected({ state: "blocked" }));

    expect(html).toContain("À rétablir");
    expect(html).toContain(esc("La plateforme n'accepte plus vos identifiants."));
    expect(html).toContain("Enregistrer et tester");
    expect(html).toContain('type="password"');
    expect(html).not.toContain("Annuler");
  });

  it("connecté sans formulaire : test, remplacement et déconnexion en place", () => {
    const html = render(connected());

    expect(html).toContain("Tester la connexion");
    expect(html).toContain("Remplacer les identifiants");
    expect(html).toContain("Déconnecter");
    expect(html).not.toContain("<input");
  });

  it("remplacement ouvert : champs vides, Enregistrer et tester, Annuler, plus d'action de test", () => {
    const html = render(connected(), { formOpen: true });

    expect(html).toContain("Enregistrer et tester");
    expect(html).toContain("Annuler");
    expect(html).toContain("<input");
    expect(html).not.toContain("Tester la connexion");
    expect(html).not.toContain("Remplacer les identifiants");
  });

  it("dernier test échoué : libellé d'échec", () => {
    expect(render(connected({ lastTestOk: false }))).toContain("Échoué le");
  });

  it("erreur SIREN_MISMATCH : les deux SIREN groupés dans un bloc alert, puis rien n'a été enregistré", () => {
    const html = render(dto(), {
      error: { during: "connect", code: "SIREN_MISMATCH", paSiren: "123456789", orgSiren: "552100554" },
    });

    expect(html).toContain('role="alert"');
    expect(html).toContain("123 456 789");
    expect(html).toContain("552 100 554");
    expect(html).toContain(esc("Rien n'a été enregistré."));
  });

  it("échec d'un test : phrase du code sans mention d'enregistrement, état précédent visible", () => {
    const html = render(connected(), { error: { during: "test", code: "UNAVAILABLE" } });

    expect(html).toContain('role="alert"');
    expect(html).toContain("La plateforme ne répond pas.");
    expect(html).not.toContain("Rien n&#x27;a été enregistré.");
    expect(html).toContain("552 100 554");
  });

  it("code inconnu : phrase générique, jamais un message de la plateforme", () => {
    const html = render(dto(), { error: { during: "connect", code: "FOO" } });

    expect(html).toContain("La connexion a échoué.");
    expect(html).toContain(esc("Rien n'a été enregistré."));
  });

  it("champ secret : mot de passe, new-password, sans correcteur, jamais pré-rempli", () => {
    const html = render(dto());

    expect(html).toContain('type="password"');
    expect(html).toContain('autoComplete="new-password"');
    expect(html).toContain('spellCheck="false"');
    expect(html).not.toMatch(/value="[^"]+"/);
  });

  it("connexion en cours : bouton désactivé, aria-busy et libellé d'attente", () => {
    const html = render(dto(), { pending: "connect" });

    expect(html).toContain("Connexion…");
    expect(html).toContain('aria-busy="true"');
    expect(html).toMatch(/<button[^>]*disabled[^>]*>/);
  });

  it("test en cours : libellé d'attente et boutons de la carte désactivés", () => {
    const html = render(connected(), { pending: "test" });

    expect(html).toContain("Test en cours…");
    expect(html).toContain('aria-busy="true"');
    expect(html.match(/<button[^>]*disabled/g)?.length).toBeGreaterThanOrEqual(3);
  });
});

describe("ConnectionCard : anglais", () => {
  it("rend les libellés de la carte vide en anglais", async () => {
    const { i18n } = await import("@/shared/i18n");
    await i18n.changeLanguage("en");

    const html = render(dto());

    expect(html).toContain("No platform connected");
    expect(html).toContain("Connect and test");
  });
});

// Page entière : l'état de préparation (07-UI-SPEC S2) en tête, la carte de connexion indépendante en dessous.
const readiness = (overrides: Partial<EInvoicingReadinessDto> = {}): EInvoicingReadinessDto => ({
  overall: "todo",
  legal: { state: "done", missing: [] },
  connection: { state: "none", provider: null, env: null, lastTestAt: null, lastTestOk: null, ready: false },
  invoices: { total: 0, counts: { waiting: 0, tracked: 0, collected: 0, rejected: 0, failed: 0 }, latestErrors: [] },
  clients: { frenchWithoutSiren: 0, publicEntities: 0 },
  ...overrides,
});

function renderPage(): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <SettingsEinvoicingPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function setPage(options: { isOwner?: boolean; readiness?: Record<string, unknown> }) {
  mocks.isOwner = options.isOwner ?? true;
  mocks.readinessEnabled.length = 0;
  mocks.readiness = { data: undefined, isPending: false, isError: false, refetch: () => undefined, ...options.readiness };
  mocks.connection = { data: dto(), isPending: false, isError: false, refetch: () => undefined };
}

describe("SettingsEinvoicingPage : état de préparation", () => {
  // Le bloc « anglais » plus haut laisse la langue en en : on la remet en fr pour ces cas.
  beforeAll(async () => {
    const { i18n } = await import("@/shared/i18n");
    await i18n.changeLanguage("fr");
  });

  it("owner, identité légale à compléter : titre, pastille À compléter et libellé de l'information manquante", () => {
    setPage({
      readiness: {
        data: readiness({
          legal: { state: "todo", missing: [{ scope: "seller", field: "siret", kind: "missing" }] },
        }),
      },
    });

    const html = renderPage();

    expect(html).toContain("Prêt pour le");
    expect(html).toContain("2027");
    expect(html).toContain("À compléter");
    expect(html).toContain("1 information à compléter");
    expect(html).toContain("SIRET");
    expect(html).toContain('href="/settings/legal"');
    expect(html).toContain('id="einvoicing-connection"');
  });

  it("owner, identité légale complète : phrase ok sans lien", async () => {
    setPage({ readiness: { data: readiness({ overall: "ready" }) } });

    const html = renderPage();

    expect(html).toContain("Prêt</span>");
    expect(html).toContain("Identité légale complète.");
    expect(html).not.toContain("information à compléter");
  });

  it("erreur de la préparation : titre d'erreur dans la carte, la carte de connexion s'affiche quand même", () => {
    setPage({ readiness: { isError: true } });

    const html = renderPage();

    expect(html).toContain("Impossible de charger le tableau de préparation.");
    expect(html).toContain("Réessayer");
    expect(html).toContain("Aucune plateforme connectée");
    expect(html).toContain('id="einvoicing-connection"');
  });

  it("chargement de la préparation : squelette h-64, la carte de connexion s'affiche quand même", () => {
    setPage({ readiness: { isPending: true } });

    const html = renderPage();

    expect(html).toContain("h-64");
    expect(html).toContain("Aucune plateforme connectée");
  });

  it("un autre rôle que owner : accès refusé, aucune requête de préparation", () => {
    setPage({ isOwner: false });

    const html = renderPage();

    expect(html).not.toContain("Prêt pour le");
    expect(mocks.readinessEnabled).toEqual([]);
  });
});
