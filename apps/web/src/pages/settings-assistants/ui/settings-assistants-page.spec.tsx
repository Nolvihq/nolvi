import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { McpConnectionDto, McpSettingsDto } from "@kessel/shared";
import {
  ConnectCard,
  ConnectionsSection,
  McpDisabledNotice,
  OrgSwitchCard,
  type ConnectionsSectionProps,
} from "./settings-assistants-page";

// Rendu statique (environnement node) des composants d'affichage : chaque état a son texte exact (UI-SPEC S3).

// renderToStaticMarkup échappe l'apostrophe en entité HTML.
const esc = (text: string) => text.replaceAll("'", "&#x27;");
const count = (html: string, text: string) => html.split(text).length - 1;
const noop = () => undefined;

const settings = (overrides: Partial<McpSettingsDto> = {}): McpSettingsDto => ({
  enabled: true,
  url: "https://kessel.example.com/mcp",
  publicUrlIsLocal: false,
  ...overrides,
});

const connection = (overrides: Partial<McpConnectionDto> = {}): McpConnectionDto => ({
  id: "c1",
  clientName: "Claude",
  userId: "u1",
  userLabel: "Camille Durand",
  readOnly: false,
  createdAt: "2026-11-12T14:05:00.000Z",
  lastUsedAt: "2026-11-20T09:00:00.000Z",
  ...overrides,
});

function renderSwitch(overrides: Partial<McpSettingsDto>, isOwner: boolean): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <OrgSwitchCard settings={settings(overrides)} isOwner={isOwner} />
    </QueryClientProvider>,
  );
}

function renderSection(overrides: Partial<ConnectionsSectionProps> = {}): string {
  return renderToStaticMarkup(
    <ConnectionsSection
      connections={[
        connection(),
        connection({ id: "c2", clientName: "ChatGPT", userId: "u2", userLabel: "Alex Martin", readOnly: true, lastUsedAt: null }),
      ]}
      isPending={false}
      isError={false}
      isOwner
      currentUserId="u1"
      onRetry={noop}
      onRevoke={noop}
      {...overrides}
    />,
  );
}

describe("ConnectCard : adresse du serveur", () => {
  const render = (overrides: Partial<McpSettingsDto> = {}) =>
    renderToStaticMarkup(
      <MemoryRouter>
        <ConnectCard settings={settings(overrides)} />
      </MemoryRouter>,
    );

  it("affiche l'adresse renvoyée par l'API dans un champ en lecture seule", () => {
    const html = render({ url: "https://exemple.test/mcp" });

    expect(html).toContain("Connecter un assistant");
    expect(html).toContain('value="https://exemple.test/mcp"');
    expect(html).toContain("readOnly");
    expect(html).toContain("font-mono text-xs");
    expect(html).toContain("Copier");
  });

  it("pas de notice quand l'URL publique n'est pas locale, notice ambre sinon", () => {
    const notice = esc("L'URL publique de l'instance pointe vers localhost : Claude et ChatGPT ne pourront pas joindre ce serveur.");

    expect(render()).not.toContain(notice);
    const html = render({ publicUrlIsLocal: true });
    expect(html).toContain(notice);
    expect(html).toContain("border-amber-300 bg-amber-50");
  });

  it("renvoie vers les clés API pour Claude Code", () => {
    const html = render();

    expect(html).toContain(esc("Pour Claude Code ou un script, utilisez plutôt une clé API."));
    expect(html).toContain('href="/settings/api"');
  });
});

describe("OrgSwitchCard : interrupteur de l'organisation", () => {
  it("owner : interrupteur actif, aide complète", () => {
    const html = renderSwitch({ enabled: true }, true);

    expect(html).toContain("Connexions de l&#x27;organisation");
    expect(html).toContain("Autoriser les assistants IA à se connecter");
    expect(html).toContain('aria-checked="true"');
    expect(html).not.toContain('disabled=""');
    expect(html).toContain("Ce réglage est indépendant de IA &amp; quotas");
    expect(html).not.toContain("géré par le propriétaire");
  });

  it("autre rôle : interrupteur désactivé et aide remplacée", () => {
    const html = renderSwitch({ enabled: true }, false);

    expect(html).toContain('disabled=""');
    expect(html).toContain("Ce réglage est géré par le propriétaire de l&#x27;organisation.");
    expect(html).not.toContain("Ce réglage est indépendant");
  });

  it("reflète la valeur du serveur quand les connexions sont coupées", () => {
    expect(renderSwitch({ enabled: false }, true)).toContain('aria-checked="false"');
  });
});

describe("McpDisabledNotice", () => {
  it("affiche la notice ambre exacte en role=status", () => {
    const html = renderToStaticMarkup(<McpDisabledNotice />);

    expect(html).toContain('role="status"');
    expect(html).toContain(
      esc(
        "Les connexions d'assistants sont désactivées pour cette organisation. Les assistants déjà connectés sont refusés tant que le propriétaire ne les réactive pas.",
      ),
    );
    expect(html).toContain("border-amber-300 bg-amber-50");
  });
});

describe("ConnectionsSection : tableau", () => {
  it("owner : colonne Utilisateur, droits exacts, « Jamais utilisée », « (vous) »", () => {
    const html = renderSection();

    expect(html).toContain(">Connexions<");
    expect(html).toContain("Toutes les connexions de l&#x27;organisation.");
    for (const header of ["Assistant", "Utilisateur", "Droits", "Connecté le", "Dernière utilisation", "Actions"]) {
      expect(html).toContain(`>${header}<`);
    }
    expect(html).toContain("Lecture et brouillons");
    expect(html).toContain("Lecture seule");
    expect(count(html, "Jamais utilisée")).toBe(1);
    expect(html).toContain("Camille Durand (vous)");
    expect(html).toContain("Alex Martin");
    expect(html).not.toContain("Alex Martin (vous)");
  });

  it("membre : pas de colonne Utilisateur, sous-titre « Vos connexions. »", () => {
    const html = renderSection({ isOwner: false, connections: [connection()] });

    expect(html).not.toContain(">Utilisateur<");
    expect(html).not.toContain("Camille Durand");
    expect(html).toContain("Vos connexions.");
    expect(html).toContain(">Droits<");
  });

  it("révocation : bouton outline rouge doux avec libellé d'accessibilité par assistant", () => {
    const html = renderSection({ connections: [connection()] });

    expect(html).toContain('aria-label="Révoquer la connexion Claude"');
    expect(html).toContain("border-red-200 bg-red-50 text-red-700");
    expect(count(html, ">Révoquer<")).toBe(1);
  });

  it("tableau dans un conteneur à défilement horizontal, lignes h-11", () => {
    const html = renderSection();

    expect(html).toContain("overflow-x-auto");
    expect(html).toContain("h-11 hover:bg-slate-50");
  });

  it("légende sur les noms déclarés non vérifiés sous le tableau", () => {
    expect(renderSection()).toContain(
      esc("Les noms d'assistants sont déclarés par les applications elles-mêmes : Kessel ne les vérifie pas."),
    );
  });

  it("aucun bouton par défaut sur la page (accent réservé)", () => {
    expect(renderSection()).not.toContain("bg-slate-900 text-slate-50");
  });

  it("nom d'assistant de 300 caractères : tronqué par CSS, title complet et assaini", () => {
    const long = `${"a".repeat(150)}‮${"b".repeat(150)}`;
    const html = renderSection({ connections: [connection({ clientName: long })] });

    expect(html).toContain("max-w-[240px] truncate");
    expect(html).toContain(`title="${"a".repeat(150)}${"b".repeat(150)}"`);
    expect(html).not.toContain("‮");
  });

  it("nom d'assistant hostile rendu en texte brut, jamais en HTML", () => {
    const html = renderSection({ connections: [connection({ clientName: '<img src=x onerror="alert(1)">' })] });

    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  it("email d'utilisateur de 80 caractères : tronqué avec title", () => {
    const email = `${"x".repeat(70)}@exemple.fr`;
    const html = renderSection({ connections: [connection({ userId: "u9", userLabel: email })] });

    expect(html).toContain(`title="${email}"`);
    expect(html).toContain("truncate");
  });
});

describe("ConnectionsSection : états", () => {
  it("chargement : cinq lignes Skeleton h-11", () => {
    const html = renderSection({ connections: undefined, isPending: true });

    expect(count(html, "h-11")).toBe(5);
    expect(html).not.toContain("Aucun assistant connecté");
  });

  it("erreur : « Impossible de charger les connexions. » avec Réessayer", () => {
    const html = renderSection({ connections: undefined, isError: true });

    expect(html).toContain("Impossible de charger les connexions.");
    expect(html).toContain("Vérifiez votre connexion et réessayez.");
    expect(html).toContain("Réessayer");
  });

  it("vide : icône Bot, titre et corps exacts", () => {
    const html = renderSection({ connections: [] });

    expect(html).toContain("Aucun assistant connecté");
    expect(html).toContain(
      esc("Ajoutez Kessel comme connecteur dans votre assistant IA avec l'adresse ci-dessus : il apparaîtra ici une fois autorisé."),
    );
    expect(html).toContain("lucide-bot");
    expect(html).not.toContain("<table");
  });

  it("une seule connexion : même rendu qu'avec plusieurs", () => {
    const html = renderSection({ connections: [connection()] });

    expect(html).toContain("<table");
    expect(html).toContain("Claude");
  });
});
