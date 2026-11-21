import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LegalMarkdown } from "./legal-markdown";

// Rendu statique (environnement node) : prouve que le Markdown de l'opérateur, contenu non maîtrisé
// par Kessel et servi sur une page publique, ne produit aucun HTML actif (T-04-64) et respecte le
// mapping Typography de l'UI-SPEC.
const render = (markdown: string) => renderToStaticMarkup(<LegalMarkdown markdown={markdown} />);

describe("LegalMarkdown : contenu hostile rendu inerte", () => {
  it("échappe une balise script au lieu de l'interpréter", () => {
    const html = render("<script>alert(1)</script>");

    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;script&gt;");
  });

  it("échappe une balise img avec gestionnaire d'événement", () => {
    const html = render('<img src="x" onerror="alert(1)">');

    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  it("n'interprète pas un iframe ni un style intégrés en HTML brut", () => {
    const html = render('<iframe src="https://evil.example"></iframe>\n\n<style>body{display:none}</style>');

    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("<style");
  });

  it("ne rend aucune image Markdown", () => {
    const html = render("![x](http://e.x/a.png)");

    expect(html).not.toContain("<img");
  });

  it.each([
    ["javascript:alert(1)"],
    ["JavaScript:alert(1)"],
    ["data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=="],
    ["vbscript:msgbox(1)"],
  ])("neutralise le lien au schéma dangereux %s", (url) => {
    const html = render(`[x](${url})`);

    expect(html.toLowerCase()).not.toContain("javascript:");
    expect(html.toLowerCase()).not.toContain("data:text");
    expect(html.toLowerCase()).not.toContain("vbscript:");
    expect(html).toContain(">x</a>");
  });

  // Variantes d'obfuscation du schéma : aucune ne doit produire un href (la tabulation dans la destination
  // empêche même la syntaxe de lien : le texte reste inerte).
  it.each([
    ["entité HTML dans le schéma", "[x](&#106;avascript:alert(1))"],
    ["entité hexadécimale", "[x](&#x6A;avascript:alert(1))"],
    ["tabulation dans le schéma", "[x](java\tscript:alert(1))"],
    ["espace initial", "[x]( javascript:alert(1))"],
    ["casse mixte", "[x](jAvAsCrIpT:alert(1))"],
    ["lien par référence", "[x][r]\n\n[r]: javascript:alert(1)"],
    ["lien par référence en casse mixte", "[x][r]\n\n[r]: JaVaScRiPt:alert(1)"],
  ])("ne produit aucun href pour %s", (_label, markdown) => {
    const html = render(markdown);

    expect(html).not.toContain("href=");
    expect(html.toLowerCase()).not.toContain("javascript");
  });
});

describe("LegalMarkdown : mapping de l'UI-SPEC", () => {
  it("rend un h1 du fichier en h2 pour garder un seul h1 par page", () => {
    const html = render("# Titre");

    expect(html).not.toContain("<h1");
    expect(html).toContain("<h2");
    expect(html).toContain("Titre");
  });

  it("ouvre un lien externe dans un nouvel onglet avec rel noopener noreferrer", () => {
    const html = render("[lien](https://exemple.fr)");

    expect(html).toContain('href="https://exemple.fr"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("garde un lien d'ancre dans la page sans nouvel onglet", () => {
    const html = render("[haut](#sous-traitants)");

    expect(html).toContain('href="#sous-traitants"');
    expect(html).not.toContain('target="_blank"');
  });

  it("affiche un tableau Markdown comme texte (extension GFM non activée)", () => {
    const html = render("| A | B |\n|---|---|\n| 1 | 2 |");

    expect(html).not.toContain("<table");
    expect(html).toContain("| A | B |");
  });

  it("rend listes et code selon le mapping", () => {
    const html = render("- un\n- deux\n\n1. a\n\nLe `code` ici");

    expect(html).toContain("list-disc");
    expect(html).toContain("list-decimal");
    expect(html).toContain("font-mono");
  });
});
