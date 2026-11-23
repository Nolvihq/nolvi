import { describe, expect, it } from "vitest";
import { countLinesToReview, reviewNoticeText } from "./review";

// Décompte et texte de la notice « à vérifier » (D-07, UI-SPEC S6). Fonctions pures : le web met en
// forme le marqueur renvoyé par l'API, il ne le calcule pas.

describe("countLinesToReview", () => {
  it("renvoie 0 pour un devis sans ligne", () => {
    expect(countLinesToReview([])).toBe(0);
  });

  it("renvoie 0 quand aucune ligne n'est marquée", () => {
    expect(countLinesToReview([{ needsReview: false }, { needsReview: false }])).toBe(0);
  });

  it("compte les lignes marquées (deux sur trois)", () => {
    const lines = [{ needsReview: true }, { needsReview: false }, { needsReview: true }];
    expect(countLinesToReview(lines)).toBe(2);
  });
});

describe("reviewNoticeText", () => {
  it("renvoie null pour 0 ligne : ni notice ni pastille", () => {
    expect(reviewNoticeText(0)).toBeNull();
  });

  it("utilise le singulier pour 1 ligne", () => {
    expect(reviewNoticeText(1)).toBe(
      "1 ligne à vérifier : prix proposé par un assistant, hors de votre grille tarifaire.",
    );
  });

  it("utilise le pluriel pour 3 lignes", () => {
    expect(reviewNoticeText(3)).toBe(
      "3 lignes à vérifier : prix proposés par un assistant, hors de votre grille tarifaire.",
    );
  });
});
