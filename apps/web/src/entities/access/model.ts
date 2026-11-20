import type { AccessStateDto } from "@kessel/shared";

// Décision de garde d'accès (UI-SPEC U-01) : fonction pure, testable sans DOM.
// Ordre : chargement, échec, textes en attente, assistant (owner seulement), application.
// Échec fermé : une erreur de chargement, ou une réponse sans état, n'ouvre jamais l'application.

export const ONBOARDING_PATH = "/onboarding";

export type AccessDecision = "loading" | "error" | "accept" | "onboarding" | "app";

interface AccessDecisionInput {
  state: AccessStateDto | null;
  status: "pending" | "error" | "success";
  path: string;
}

export function accessDecision({ state, status, path }: AccessDecisionInput): AccessDecision {
  if (status === "pending") return "loading";
  if (status === "error" || state === null) return "error";
  if (state.pendingTerms.length > 0) return "accept";
  if (state.role === "owner" && !state.onboardingCompleted && path !== ONBOARDING_PATH) return "onboarding";
  return "app";
}

/** Nom pré-rempli à l'écran 1 : jamais le nom provisoire (l'email de l'inscription, donc avec @). */
export function initialOrgName(savedName: string | undefined): string {
  if (!savedName || savedName.includes("@")) return "";
  return savedName;
}
