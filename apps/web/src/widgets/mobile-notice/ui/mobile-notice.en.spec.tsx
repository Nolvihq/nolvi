import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { MobileNotice } from "./mobile-notice";

// Page « version mobile à venir » en anglais : titre, explication et sortie de secours.

function renderNotice(): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MobileNotice />
    </QueryClientProvider>,
  );
}

describe("MobileNotice en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("affiche le titre anglais dans un seul h1", () => {
    const html = renderNotice();
    expect(html).toContain("The mobile version is coming soon");
    expect(html.match(/<h1/g)).toHaveLength(1);
  });

  it("explique quoi utiliser en attendant", () => {
    expect(renderNotice()).toContain(
      "Kessel currently works on a computer or a tablet. Sign in again from a larger screen.",
    );
  });

  it("propose un bouton Sign out", () => {
    expect(renderNotice()).toMatch(/<button[^>]*>Sign out<\/button>/);
  });

  it("ne contient aucun texte français accentué", () => {
    expect(renderNotice()).not.toMatch(/[àâçéèêëîïôûù]/i);
  });
});
