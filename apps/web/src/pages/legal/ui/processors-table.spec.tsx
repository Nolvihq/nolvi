import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ProcessorDto } from "@kessel/shared";
import { ProcessorsTable } from "./processors-table";

// Les champs des sous-traitants viennent de la configuration de l'instance : rendus comme du texte.

describe("ProcessorsTable : contenu hostile rendu inerte", () => {
  it("rend un nom, un rôle et un pays contenant du HTML comme du texte échappé", () => {
    const processors: ProcessorDto[] = [
      { key: "hosting", name: "<script>alert(1)</script>", role: '<img src=x onerror="alert(1)">', country: "<b>FR</b>" },
    ];

    const html = renderToStaticMarkup(<ProcessorsTable processors={processors} />);

    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });
});

describe("ProcessorsTable : tableau annoncé correctement (G7)", () => {
  it("est nommé par le titre de la section et porte des en-têtes de colonne", () => {
    const processors: ProcessorDto[] = [{ key: "hosting", name: "Hébergeur", role: "Hébergement", country: "FR" }];

    const html = renderToStaticMarkup(<ProcessorsTable processors={processors} />);

    expect(html).toMatch(/<table[^>]*aria-labelledby="sous-traitants"/);
    expect(html).toMatch(/<h2[^>]*id="sous-traitants"/);
    expect(html.match(/<th[^>]*scope="col"/g)).toHaveLength(3);
  });
});
