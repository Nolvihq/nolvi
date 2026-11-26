import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { EInvoiceConnectionDto, EInvoicingReadinessDto } from "@kessel/shared";
import { ConnectionCard, SettingsEinvoicingPage, type ConnectionCardProps } from "./settings-einvoicing-page";
import { ReadinessCard } from "./readiness-section";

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

// Carte de préparation seule, instant de référence fixé : décompte, quatre blocs, états (07-UI-SPEC S2).
function renderCard(dtoValue: EInvoicingReadinessDto, now = "2026-11-26T12:00:00Z"): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <ReadinessCard dto={dtoValue} now={new Date(now)} />
    </MemoryRouter>,
  );
}

describe("ReadinessCard : décompte", () => {
  beforeAll(async () => {
    const { i18n } = await import("@/shared/i18n");
    await i18n.changeLanguage("fr");
  });

  it("avant l'échéance : nombre de jours en 20/600, unité au pluriel et date", () => {
    const html = renderCard(readiness());

    expect(html).toContain("text-xl font-semibold tabular-nums");
    expect(html).toContain(">279<");
    expect(html).toContain("jours restants");
    expect(html).toContain("avant le");
  });

  it("veille de l'échéance : unité au singulier", () => {
    const html = renderCard(readiness(), "2027-08-31T10:00:00Z");

    expect(html).toContain(">1<");
    expect(html).toContain("jour restant");
    expect(html).not.toContain("jours restants");
  });

  it("le jour même : phrase d'aujourd'hui à la place du nombre", () => {
    const html = renderCard(readiness(), "2027-08-31T23:30:00Z");

    expect(html).toContain(esc("C'est aujourd'hui"));
    expect(html).not.toContain("text-xl");
  });

  it("après l'échéance : phrase de date passée", () => {
    const html = renderCard(readiness(), "2027-09-02T10:00:00Z");

    expect(html).toContain("est passée.");
    expect(html).not.toContain("text-xl");
  });
});

describe("ReadinessCard : bloc connexion", () => {
  const dtoWith = (connectionOverrides: Partial<EInvoicingReadinessDto["connection"]>) =>
    readiness({
      connection: { ...readiness().connection, ...connectionOverrides },
    });

  it("aucune plateforme : phrase et lien en page vers la carte de connexion", () => {
    const html = renderCard(dtoWith({}));

    expect(html).toContain("Aucune plateforme connectée.");
    expect(html).toContain('href="#einvoicing-connection"');
    expect(html).toContain("Connecter une plateforme");
  });

  it("identifiants refusés : lien Rétablir la connexion", () => {
    const html = renderCard(dtoWith({ state: "blocked", ready: false }));

    expect(html).toContain(esc("La plateforme n'accepte plus vos identifiants."));
    expect(html).toContain("Rétablir la connexion");
  });

  it("bac à sable : phrase du bac à sable et lien", () => {
    const html = renderCard(dtoWith({ state: "connected", env: "sandbox", ready: false }));

    expect(html).toContain("Connexion en bac à sable");
    expect(html).toContain('href="#einvoicing-connection"');
  });

  it("dernier test échoué : plateforme, phrase d'échec et lien", () => {
    const html = renderCard(
      dtoWith({ state: "connected", env: "production", lastTestAt: "2026-11-26T09:30:00.000Z", lastTestOk: false, ready: false }),
    );

    expect(html).toContain("Connectée à SUPER PDP. Dernier test : échoué le 26/11/2026");
    expect(html).toContain('href="#einvoicing-connection"');
  });

  it("connectée en production, test réussi : phrase ok, aucun lien d'ancre", () => {
    const html = renderCard(
      dtoWith({ state: "connected", env: "production", lastTestAt: "2026-11-26T09:30:00.000Z", lastTestOk: true, ready: true }),
    );

    expect(html).toContain("Dernier test : réussi le 26/11/2026");
    expect(html).not.toContain('href="#einvoicing-connection"');
  });
});

describe("ReadinessCard : factures et clients", () => {
  it("aucune facture : phrase d'information, aucune ligne de compte", () => {
    const html = renderCard(readiness());

    expect(html).toContain(esc("Aucune facture transmise pour l'instant."));
    expect(html).not.toContain("Dernières erreurs");
  });

  it("comptes : seules les lignes non nulles, rejets avec les dernières erreurs liées, sans motif de la plateforme", () => {
    const html = renderCard(
      readiness({
        invoices: {
          total: 6,
          counts: { waiting: 0, tracked: 3, collected: 2, rejected: 1, failed: 0 },
          latestErrors: [
            {
              invoiceId: "inv-9",
              invoiceNumber: "F-2026-0009",
              badge: { status: "REJECTED", lifecycleCode: null, reasonCode: null, connectionBlocked: false },
              at: "2026-11-25T10:00:00.000Z",
            },
          ],
        },
      }),
    );

    expect(html).toContain("Déposées et suivies");
    expect(html).toContain("Encaissées");
    expect(html).toContain("Rejetées ou refusées");
    expect(html).not.toContain("En attente ou en cours d");
    expect(html).not.toContain("Non envoyées");
    expect(html).toContain("Dernières erreurs");
    expect(html).toContain('href="/invoices/inv-9"');
    expect(html).toContain("F-2026-0009");
    expect(html).toContain("break-words");
    expect(html).toContain("25/11/2026");
  });

  it("au plus trois dernières erreurs", () => {
    const row = (n: number) => ({
      invoiceId: `inv-${n}`,
      invoiceNumber: `F-${n}`,
      badge: { status: "FAILED" as const, lifecycleCode: null, reasonCode: null, connectionBlocked: false },
      at: "2026-11-25T10:00:00.000Z",
    });
    const html = renderCard(
      readiness({
        invoices: {
          total: 4,
          counts: { waiting: 0, tracked: 0, collected: 0, rejected: 0, failed: 4 },
          latestErrors: [row(1), row(2), row(3), row(4)],
        },
      }),
    );

    expect(html.match(/href="\/invoices\//g)).toHaveLength(3);
  });

  it("clients : SIREN manquants en ambre, entités publiques en neutre, lien vers les organisations", () => {
    const html = renderCard(readiness({ clients: { frenchWithoutSiren: 2, publicEntities: 1 } }));

    expect(html).toContain("Clients français sans SIREN");
    expect(html).toContain("tabular-nums bg-amber-100 text-amber-700");
    expect(html).toContain("Clients publics");
    expect(html).toContain("Chorus Pro");
    expect(html).toContain('href="/organisations"');
  });

  it("clients : zéro client français sans SIREN en vert", () => {
    const html = renderCard(readiness({ clients: { frenchWithoutSiren: 0, publicEntities: 0 } }));

    expect(html).toContain("tabular-nums bg-green-100 text-green-700");
  });
});

describe("ReadinessCard : anglais", () => {
  it("rend le décompte et les blocs en anglais", async () => {
    const { i18n } = await import("@/shared/i18n");
    await i18n.changeLanguage("en");

    const html = renderCard(readiness());

    expect(html).toContain("Ready for 1 September 2027");
    expect(html).toContain("days left");
    expect(html).toContain("Platform connection");
    expect(html).toContain("Your clients");
    expect(html).toContain("No invoice sent yet.");
  });
});
