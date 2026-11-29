import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { OrgAiSettingsDto } from "@kessel/shared";
import { GenerationCard, UsageCard } from "./settings-ai-page";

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

// renderToStaticMarkup échappe l'apostrophe en entité HTML.
function escapeApostrophes(text: string): string {
  return text.replaceAll("'", "&#x27;");
}

// Statut du modèle (D-14, D-15, D-12) : la pastille vient du champ modelStatus de l'API.
const UNTESTED_NOTICE = escapeApostrophes(
  "Ce modèle ne figure pas dans la liste des modèles validés par le projet. Il peut fonctionner, mais la qualité des propositions n'est pas vérifiée : relisez-les avant envoi.",
);
const NOT_CONFIGURED_OWNER_TEXT = escapeApostrophes(
  "L'IA n'est pas configurée sur cette instance. Renseignez le fournisseur, le modèle et la clé dans la configuration de l'API.",
);

function renderCard(overrides: Partial<OrgAiSettingsDto>, isOwner = true): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <GenerationCard settings={settings(overrides)} isOwner={isOwner} />
    </QueryClientProvider>,
  );
}

describe("GenerationCard : statut du modèle", () => {
  it("modèle testé : pastille verte, pas de notice", () => {
    const html = renderCard({ modelStatus: "tested", model: "modele-valide" });

    expect(html).toContain("Testé par le projet");
    expect(html).toContain("bg-green-100 text-green-700");
    expect(html).not.toContain("Non testé");
    expect(html).not.toContain(UNTESTED_NOTICE);
  });

  it("modèle non testé : pastille neutre et notice exacte en role=status", () => {
    const html = renderCard({ modelStatus: "untested" });

    expect(html).toContain("Non testé");
    expect(html).toContain("bg-slate-100 text-slate-700");
    expect(html).toContain(UNTESTED_NOTICE);
    expect(html).not.toContain("Testé par le projet");
  });

  it("la pastille suit modelStatus, pas le nom du fournisseur ou du modèle", () => {
    expect(renderCard({ provider: "anthropic", model: "claude-sonnet", modelStatus: "tested" })).toContain("Testé par le projet");
    expect(renderCard({ provider: "inconnu", model: "x", modelStatus: "untested" })).toContain("Non testé");
  });

  it("modèle sur la même ligne que la pastille, avec retour à la ligne possible", () => {
    const html = renderCard({ modelStatus: "tested", model: "un-nom-de-modele-vraiment-tres-long-0123456789" });

    expect(html).toContain("flex flex-wrap items-center gap-2");
    expect(html).toContain("font-mono text-xs");
  });

  it("IA non configurée : « Non renseigné » pour fournisseur et modèle, aucune pastille, texte owner exact", () => {
    const html = renderCard({ configured: false, provider: null, model: null, modelStatus: null });

    expect(html.split("Non renseigné").length - 1).toBe(3); // fournisseur, modèle, traitement (région null)
    expect(html).not.toContain("Testé par le projet");
    expect(html).not.toContain("Non testé");
    expect(html).not.toContain(UNTESTED_NOTICE);
    expect(html).toContain(NOT_CONFIGURED_OWNER_TEXT);
  });

  it("IA non configurée, autre rôle : texte inchangé", () => {
    const html = renderCard({ configured: false, provider: null, model: null, modelStatus: null }, false);

    expect(html).toContain("L&#x27;IA n&#x27;est pas disponible sur cette instance.");
    expect(html).not.toContain("Renseignez le fournisseur");
  });
});
