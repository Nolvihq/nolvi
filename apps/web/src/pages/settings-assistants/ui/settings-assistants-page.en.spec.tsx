import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { McpConnectionDto, McpSettingsDto } from "@kessel/shared";
import { i18n } from "@/shared/i18n";
import { ConnectCard, ConnectionsSection, McpDisabledNotice, OrgSwitchCard } from "./settings-assistants-page";

// Rendu statique en anglais : la langue active à l'appel fait foi.

const noop = () => undefined;
const settings: McpSettingsDto = { enabled: true, url: "https://kessel.example.com/mcp", publicUrlIsLocal: true };
const connection = (overrides: Partial<McpConnectionDto> = {}): McpConnectionDto => ({
  id: "c1",
  clientName: "Claude",
  userId: "u1",
  userLabel: "Camille Durand",
  readOnly: false,
  createdAt: "2026-11-12T14:05:00.000Z",
  lastUsedAt: null,
  ...overrides,
});

describe("settings-assistants-page en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("affiche la carte de connexion en anglais", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ConnectCard settings={settings} />
      </MemoryRouter>,
    );

    expect(html).toContain("Connect an assistant");
    expect(html).toContain("Server address");
    expect(html).toContain("Copy");
    expect(html).toContain("API keys");
    expect(html).toContain("will not be able to reach this server");
  });

  it("affiche l'interrupteur en mode lecture seule et la notice de coupure en anglais", () => {
    const owner = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <OrgSwitchCard settings={settings} isOwner />
      </QueryClientProvider>,
    );
    const member = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <OrgSwitchCard settings={settings} isOwner={false} />
      </QueryClientProvider>,
    );

    expect(owner).toContain("Allow AI assistants to connect");
    expect(owner).toContain("independent of AI and quotas");
    expect(member).toContain("This setting is managed by the organisation owner.");
    expect(renderToStaticMarkup(<McpDisabledNotice />)).toContain("Assistant connections are disabled");
  });

  it("affiche la liste des connexions, droits compris, et le bouton Revoke", () => {
    const html = renderToStaticMarkup(
      <ConnectionsSection
        connections={[connection(), connection({ id: "c2", clientName: "ChatGPT", readOnly: true })]}
        isPending={false}
        isError={false}
        isOwner
        currentUserId="u1"
        onRetry={noop}
        onRevoke={noop}
      />,
    );

    for (const header of ["Assistant", "User", "Rights", "Connected on", "Last used", "Actions"]) {
      expect(html).toContain(`>${header}<`);
    }
    expect(html).toContain("Read-only");
    expect(html).toContain('aria-label="Revoke the Claude connection"');
    expect(html).toContain(">Revoke<");
  });

  it("affiche l'état vide en anglais", () => {
    const html = renderToStaticMarkup(
      <ConnectionsSection connections={[]} isPending={false} isError={false} isOwner={false} currentUserId="u1" onRetry={noop} onRevoke={noop} />,
    );

    expect(html).toContain("No connected assistants");
    expect(html).toContain("Your connections.");
  });
});
