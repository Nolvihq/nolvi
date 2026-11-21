import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ProcessorDto } from "@kessel/shared";
import { ProcessorsTable } from "./processors-table";

// Les champs des sous-traitants viennent de la configuration de l'instance : rendus comme du texte.

describe("ProcessorsTable : contenu hostile rendu inerte", () => {
  it("rend un nom, un rôle et un pays contenant du HTML comme du texte échappé", () => {
    const processors = [
      { key: "hostile", name: "<script>alert(1)</script>", role: '<img src=x onerror="alert(1)">', country: "<b>FR</b>" },
    ] as ProcessorDto[];

    const html = renderToStaticMarkup(<ProcessorsTable processors={processors} />);

    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });
});
