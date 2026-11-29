import { describe, expect, it } from "vitest";
import type { AccessStateDto } from "@kessel/shared";
import {
  accessDecision,
  brandingStepColorError,
  brandingStepInitial,
  brandingStepPatch,
  initialOrgName,
  legalStepErrors,
  legalStepInitial,
  legalStepPatch,
  type LegalStepSaved,
} from "./model";

function state(over: Partial<AccessStateDto> = {}): AccessStateDto {
  return {
    pendingTerms: [],
    isFirstAcceptance: false,
    onboardingCompleted: true,
    orgName: "Agence",
    role: "owner",
    ...over,
  };
}

describe("accessDecision", () => {
  it("renvoie loading pendant le chargement", () => {
    expect(accessDecision({ state: null, status: "pending", path: "/" })).toBe("loading");
  });

  it("renvoie error en échec, même si un état est présent (échec fermé)", () => {
    expect(accessDecision({ state: null, status: "error", path: "/" })).toBe("error");
    expect(accessDecision({ state: state(), status: "error", path: "/" })).toBe("error");
  });

  it("renvoie error quand la requête réussit sans état", () => {
    expect(accessDecision({ state: null, status: "success", path: "/" })).toBe("error");
  });

  it("renvoie accept dès qu'un texte est en attente, quel que soit le chemin", () => {
    const pending = state({ pendingTerms: [{ document: "terms", version: "2026-11-20" }] });
    expect(accessDecision({ state: pending, status: "success", path: "/" })).toBe("accept");
    expect(accessDecision({ state: pending, status: "success", path: "/onboarding" })).toBe("accept");
    expect(accessDecision({ state: pending, status: "success", path: "/invoices/abc" })).toBe("accept");
  });

  it("renvoie accept avant onboarding quand les deux s'appliquent", () => {
    const both = state({
      pendingTerms: [{ document: "privacy", version: "2026-11-20" }],
      onboardingCompleted: false,
    });
    expect(accessDecision({ state: both, status: "success", path: "/" })).toBe("accept");
  });

  it("renvoie onboarding pour un owner dont l'assistant n'est pas terminé", () => {
    const owner = state({ onboardingCompleted: false });
    expect(accessDecision({ state: owner, status: "success", path: "/" })).toBe("onboarding");
    expect(accessDecision({ state: owner, status: "success", path: "/proposals/1" })).toBe("onboarding");
  });

  it("laisse l'owner sur /onboarding", () => {
    const owner = state({ onboardingCompleted: false });
    expect(accessDecision({ state: owner, status: "success", path: "/onboarding" })).toBe("app");
  });

  it("laisse l'owner sur /consent : la demande d'un assistant ne passe pas par l'assistant d'onboarding", () => {
    const owner = state({ onboardingCompleted: false });
    expect(accessDecision({ state: owner, status: "success", path: "/consent" })).toBe("app");
  });

  it("renvoie accept sur /consent quand un texte est en attente", () => {
    const pending = state({ pendingTerms: [{ document: "terms", version: "2026-11-20" }] });
    expect(accessDecision({ state: pending, status: "success", path: "/consent" })).toBe("accept");
  });

  it("ne redirige jamais un membre ou un viewer", () => {
    for (const role of ["member", "viewer", "admin"]) {
      const other = state({ role, onboardingCompleted: false });
      expect(accessDecision({ state: other, status: "success", path: "/" })).toBe("app");
    }
  });

  it("renvoie app quand tout est en règle", () => {
    expect(accessDecision({ state: state(), status: "success", path: "/" })).toBe("app");
  });
});

describe("initialOrgName", () => {
  it("renvoie le nom enregistré", () => {
    expect(initialOrgName("Agence Dupont")).toBe("Agence Dupont");
  });

  it("ne pré-remplit jamais un nom contenant @ (nom provisoire = email)", () => {
    expect(initialOrgName("jean@exemple.fr")).toBe("");
    expect(initialOrgName("Cabinet @ Paris")).toBe("");
  });

  it("renvoie une chaîne vide pour un nom absent", () => {
    expect(initialOrgName("")).toBe("");
    expect(initialOrgName(undefined)).toBe("");
  });
});

describe("étape légale de l'assistant", () => {
  const saved: LegalStepSaved = {
    siret: null,
    legalStreet: null,
    legalPostalCode: null,
    legalCity: null,
    legalCountry: null,
    defaultOperationCategory: null,
    vatRegime: null,
  };
  const initial = legalStepInitial(saved);

  it("applique les défauts des réglages aux valeurs de départ", () => {
    expect(initial).toMatchObject({ siret: "", legalCountry: "FR", defaultOperationCategory: "SERVICES", vatRegime: "FRANCHISE" });
  });

  it("n'envoie rien et ne signale rien quand rien n'est saisi", () => {
    expect(legalStepErrors(initial, null)).toEqual({});
    expect(legalStepPatch(initial, initial)).toEqual({});
  });

  it("n'envoie que les champs saisis", () => {
    const values = { ...initial, legalCity: " Lyon ", vatRegime: "NORMAL" };
    expect(legalStepPatch(values, initial)).toEqual({ legalCity: "Lyon", vatRegime: "NORMAL" });
  });

  it("signale un SIRET saisi invalide mais pas les champs vides", () => {
    const errors = legalStepErrors({ ...initial, siret: "123" }, null);
    expect(Object.keys(errors)).toEqual(["siret"]);
  });

  it("accepte un SIRET valide et le normalise", () => {
    const values = { ...initial, siret: "732 829 320 00074" };
    expect(legalStepErrors(values, null)).toEqual({});
    expect(legalStepPatch(values, initial)).toEqual({ siret: "73282932000074" });
  });

  it("n'efface jamais un champ enregistré laissé vide", () => {
    const withSaved = legalStepInitial({ ...saved, legalStreet: "12 rue de la Paix" });
    expect(legalStepPatch({ ...withSaved, legalStreet: "" }, withSaved)).toEqual({});
  });
});

describe("étape branding de l'assistant", () => {
  const initial = brandingStepInitial({ logo: null, brandColor: null });

  it("pré-remplit la couleur par défaut sans l'envoyer", () => {
    expect(initial.brandColor).not.toBe("");
    expect(brandingStepPatch(initial, initial)).toEqual({});
  });

  it("n'envoie que le logo et la couleur modifiés", () => {
    expect(brandingStepPatch({ logo: " https://exemple.fr/logo.png ", brandColor: "#112233" }, initial)).toEqual({
      logo: "https://exemple.fr/logo.png",
      brandColor: "#112233",
    });
  });

  it("signale une couleur invalide", () => {
    expect(brandingStepColorError("rouge")).toMatch(/hexadécimal/);
    expect(brandingStepColorError("#4F46E5")).toBeNull();
    expect(brandingStepColorError("")).toBeNull();
  });
});
