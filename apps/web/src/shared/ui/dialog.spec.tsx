import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/shared/i18n";
import { Dialog, DialogContent, DialogTitle } from "./dialog";

// Rendu statique (environnement node, sans DOM ni Testing Library) du dialogue partagé. La croix « Fermer » ne
// doit pas être dans l'élément qui défile : sinon elle sort de l'écran avec le contenu (04 IN-01). Le portail
// Radix n'est pas produit par le rendu serveur : on le remplace par un conteneur transparent, le reste de
// Radix (Root, Content, Close) est le vrai. Sans DOM, la structure se lit dans le HTML par comptage des balises.
vi.mock("@radix-ui/react-dialog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@radix-ui/react-dialog")>()),
  Portal: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const VOID_TAGS = new Set(["input", "br", "hr", "img", "meta", "link"]);
const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b([^>]*?)(\/?)>/g;

interface OpenTag {
  name: string;
  attrs: string;
  start: number;
  end: number;
}

// Intervalle [début, fin) du premier élément dont la balise ouvrante satisfait `matches`, null s'il n'existe pas.
function elementRange(html: string, matches: (tag: OpenTag) => boolean): { start: number; end: number } | null {
  const stack: OpenTag[] = [];
  for (const m of html.matchAll(TAG)) {
    const [raw, closing, name, attrs, selfClosing] = m;
    const lower = name.toLowerCase();
    const index = m.index ?? 0;
    if (closing) {
      const open = stack.pop();
      if (open && matches(open)) return { start: open.start, end: index + raw.length };
    } else if (!selfClosing && !VOID_TAGS.has(lower)) {
      stack.push({ name: lower, attrs, start: index, end: index + raw.length });
    }
  }
  return null;
}

function render(onOpenChange: (open: boolean) => void = () => undefined): string {
  return renderToStaticMarkup(
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle>Titre</DialogTitle>
        <p>Corps très long du dialogue</p>
      </DialogContent>
    </Dialog>,
  );
}

const hasClass = (tag: OpenTag, cls: string): boolean => new RegExp(`class="[^"]*(^|\\s|")${cls.replace(/[[\]().]/g, "\\$&")}(\\s|")`).test(tag.attrs);

// Position `index` dans l'élément trouvé ; échoue si l'élément n'existe pas (le test ne passe jamais à vide).
function elementContains(html: string, matches: (tag: OpenTag) => boolean, index: number): boolean {
  const range = elementRange(html, matches);
  if (!range) throw new Error("élément introuvable dans le rendu du dialogue");
  return index >= range.start && index < range.end;
}

const isScroller = (tag: OpenTag): boolean => hasClass(tag, "overflow-y-auto");

describe("DialogContent", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("fr");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("la croix « Fermer » n'est pas dans l'élément qui défile", () => {
    const html = render();
    const close = html.indexOf('aria-label="Fermer"');
    expect(close).toBeGreaterThan(-1);
    expect(elementContains(html, isScroller, close)).toBe(false);
  });

  it("l'élément qui défile contient le corps et le contenu garde le plafond de hauteur", () => {
    const html = render();
    expect(elementContains(html, isScroller, html.indexOf("Corps très long du dialogue"))).toBe(true);
    const start = html.indexOf('role="dialog"');
    const contentOpenTag = html.slice(start, html.indexOf(">", start) + 1);
    expect(contentOpenTag).toContain("max-h-[calc(100dvh-2rem)]");
    expect(contentOpenTag).not.toContain("overflow-y-auto");
  });

  it("la croix est un bouton Radix de fermeture à nom accessible « Fermer »", () => {
    const html = render();
    expect(html).toMatch(/<button[^>]*type="button"[^>]*aria-label="Fermer"|<button[^>]*aria-label="Fermer"[^>]*type="button"/);
  });

  it("IN-01 : le titre réserve la place de la croix à droite", () => {
    const html = render();
    const title = html.indexOf("Titre");
    const openTag = html.lastIndexOf("<h2", title);
    expect(html.slice(openTag, title)).toContain("pr-8");
  });

  it("WR-04 : le nom accessible de la croix suit la langue (« Close » en anglais, jamais le français)", async () => {
    await i18n.changeLanguage("en");
    const html = render();
    expect(html).toContain('aria-label="Close"');
    expect(html).not.toContain("Fermer");
  });
});
