import { describe, expect, it } from "vitest";
import {
  AI_PROVIDER_KINDS,
  VALIDATED_MODELS,
  modelTestStatus,
  modelTestStatusIn,
  type ValidatedModel,
} from "./validated-models";

const evidence = { runDate: "2026-11-23", server: null, summaryPath: ".planning/phases/05/05-19-SUMMARY.md" };
const LIST: readonly ValidatedModel[] = [{ provider: "anthropic", model: "m-1", evidence }];

describe("modelTestStatus : liste publique des modèles testés", () => {
  it("renvoie untested pour n'importe quel modèle tant que la liste est vide", () => {
    expect(VALIDATED_MODELS).toHaveLength(0);
    expect(modelTestStatus("anthropic", "m-1")).toBe("untested");
    expect(modelTestStatus("bedrock", "claude-whatever")).toBe("untested");
  });

  it("renvoie tested pour le couple exact (type de fournisseur, modèle)", () => {
    expect(modelTestStatusIn(LIST, "anthropic", "m-1")).toBe("tested");
  });

  it("ignore les espaces autour de l'identifiant de modèle", () => {
    expect(modelTestStatusIn(LIST, "anthropic", " m-1 ")).toBe("tested");
  });

  it("renvoie untested pour le même modèle sous un autre type de fournisseur", () => {
    expect(modelTestStatusIn(LIST, "bedrock", "m-1")).toBe("untested");
  });

  it("renvoie untested pour un modèle dont l'identifiant étend celui d'une entrée (aucun préfixe)", () => {
    expect(modelTestStatusIn(LIST, "anthropic", "m-1-mini")).toBe("untested");
  });

  it("renvoie untested pour un identifiant qui n'est qu'un préfixe d'une entrée", () => {
    expect(modelTestStatusIn(LIST, "anthropic", "m")).toBe("untested");
  });

  it("renvoie untested pour un identifiant vide", () => {
    expect(modelTestStatusIn(LIST, "anthropic", "  ")).toBe("untested");
  });

  it("chaque entrée publiée porte une preuve (résumé non vide) et un type de fournisseur connu", () => {
    for (const entry of VALIDATED_MODELS) {
      expect(entry.evidence.summaryPath.trim()).not.toBe("");
      expect(AI_PROVIDER_KINDS).toContain(entry.provider);
    }
  });
});
