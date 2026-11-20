import { describe, expect, it } from "vitest";
import type { AccessStateDto } from "@kessel/shared";
import { accessDecision, initialOrgName } from "./model";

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
