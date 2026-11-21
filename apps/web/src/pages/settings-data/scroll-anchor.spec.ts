import { describe, expect, it } from "vitest";
import { scrollAnchorOf } from "./scroll-anchor";

// Le hash de l'URL est une entrée utilisateur : seule une ancre connue de la page peut déclencher un défilement.
describe("scrollAnchorOf", () => {
  it("accepte l'ancre de l'export mensuel", () => {
    expect(scrollAnchorOf("#export-mensuel")).toBe("export-mensuel");
  });

  it("refuse toute autre ancre, y compris l'identifiant d'un autre élément de la page", () => {
    for (const hash of ["#root", "#export-mensuel-2", "#EXPORT-MENSUEL", "#__proto__", "#constructor", "#toString", "#", "", "export-mensuel"]) {
      expect(scrollAnchorOf(hash), hash).toBeNull();
    }
  });
});
