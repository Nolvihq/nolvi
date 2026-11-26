import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OrgAiSettingsDto } from "@kessel/shared";
import { i18n } from "@/shared/i18n";
import { GenerationCard, UsageCard } from "./settings-ai-page";

const settings = (overrides: Partial<OrgAiSettingsDto> = {}): OrgAiSettingsDto => ({
  enabled: true,
  configured: true,
  provider: "anthropic",
  model: "claude",
  region: null,
  modelStatus: "untested",
  usage: { period: "2026-11", ai: { used: 3, limit: 3 }, pdf: { used: 1, limit: null }, resetAt: "2026-12-01T00:00:00.000Z" },
  ...overrides,
});

function renderCard(overrides: Partial<OrgAiSettingsDto>, isOwner = true): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <GenerationCard settings={settings(overrides)} isOwner={isOwner} />
    </QueryClientProvider>,
  );
}

describe("settings-ai-page en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("garde le sens de l'avis : seul un modèle de la liste validée est testé par le projet, aucun défaut", () => {
    const untested = renderCard({ modelStatus: "untested" });
    const tested = renderCard({ modelStatus: "tested" });

    expect(untested).toContain("This model is not on the list of models validated by the project.");
    expect(untested).toContain("Not tested");
    expect(untested).not.toContain("Tested by the project");
    expect(tested).toContain("Tested by the project");
    expect(tested).not.toContain("This model is not on the list");
  });

  it("affiche la carte de génération et les réglages en anglais", () => {
    const html = renderCard({}, false);

    expect(html).toContain("AI generation");
    expect(html).toContain("Enable AI for my organisation");
    expect(html).toContain("This setting is managed by the organisation owner.");
    expect(html).toContain("Provider");
    expect(html).toContain("Not provided");
  });

  it("affiche l'utilisation du mois en anglais", () => {
    const html = renderToStaticMarkup(<UsageCard settings={settings()} />);

    expect(html).toContain("Usage this month");
    expect(html).toContain("AI generations");
    expect(html).toContain("Quota reached.");
    expect(html).toContain("1 this month · unlimited");
    expect(html).toContain("Resets on 1 December 2026.");
  });
});
