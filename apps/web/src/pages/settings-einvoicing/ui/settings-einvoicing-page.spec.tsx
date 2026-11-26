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
