import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { OrgAiSettingsDto } from "@kessel/shared";
import { UsageCard } from "./settings-ai-page";

// IA non configurée sur l'instance : la génération est de toute façon indisponible, la carte ne
// signale donc pas un quota IA atteint (G8). Le quota PDF, indépendant de l'IA, reste signalé.
const settings = (overrides: Partial<OrgAiSettingsDto>): OrgAiSettingsDto => ({
  enabled: true,
  configured: true,
  provider: "anthropic",
  model: "claude",
  region: null,
  modelStatus: "untested",
  usage: { period: "2026-11", ai: { used: 3, limit: 3 }, pdf: { used: 1, limit: 50 }, resetAt: "2026-12-01T00:00:00.000Z" },
  ...overrides,
});

const countReached = (html: string) => html.split("Quota atteint.").length - 1;

describe("UsageCard : quota atteint", () => {
  it("signale le quota IA atteint quand l'IA est configurée", () => {
    expect(countReached(renderToStaticMarkup(<UsageCard settings={settings({})} />))).toBe(1);
  });

  it("ne signale pas le quota IA atteint quand l'IA n'est pas configurée", () => {
    const html = renderToStaticMarkup(<UsageCard settings={settings({ configured: false })} />);

    expect(countReached(html)).toBe(0);
    expect(html).toContain("3 / 3");
  });

  it("signale toujours le quota PDF atteint quand l'IA n'est pas configurée", () => {
    const usage = { period: "2026-11", ai: { used: 0, limit: 3 }, pdf: { used: 50, limit: 50 }, resetAt: "2026-12-01T00:00:00.000Z" };

    const html = renderToStaticMarkup(<UsageCard settings={settings({ configured: false, usage })} />);

    expect(countReached(html)).toBe(1);
  });
});
