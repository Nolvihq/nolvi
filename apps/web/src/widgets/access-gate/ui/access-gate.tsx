import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { PageError } from "@/shared/ui/page-states";
import { useSignOut } from "@/shared/lib/use-session";
import { AuthCard } from "@/widgets/auth-card/ui/auth-card";
import { AcceptTermsForm } from "@/features/accept-terms/ui/accept-terms-form";
import { useAccessState } from "@/entities/access/api";
import { ONBOARDING_PATH, accessDecision } from "@/entities/access/model";

// Garde d'accès (UI-SPEC U-01, Surface 3) : textes en attente, puis assistant (owner seulement), puis
// application. L'écran d'acceptation est rendu À LA PLACE des enfants (jamais une route contournable par
// l'URL). Échec de chargement : PageError plein écran, jamais d'accès par défaut (échec fermé).

const FIRST_ACCEPTANCE_BODY =
  "Kessel a ajouté des conditions d'utilisation et une politique de confidentialité. Vous devez les accepter pour continuer.";
const NEW_VERSION_BODY = "Nos textes ont changé. Relisez-les et acceptez la nouvelle version pour continuer.";

export function AccessGate({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const { data, status, refetch } = useAccessState();
  const signOut = useSignOut();
  const decision = accessDecision({ state: data ?? null, status, path: pathname });

  function handleSignOut() {
    void signOut().then(() => window.location.replace("/login"));
  }

  switch (decision) {
    case "loading":
      return (
        <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-400">
          Chargement…
        </div>
      );
    case "error":
      return (
        <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
          <PageError onRetry={() => void refetch()} />
        </div>
      );
    case "accept":
      return (
        <AuthCard size="lg">
          <h1 className="break-words text-xl font-semibold tracking-tight text-slate-900">
            Conditions d'utilisation
          </h1>
          <p className="mb-6 mt-1 text-sm text-slate-500">
            {data?.isFirstAcceptance ? FIRST_ACCEPTANCE_BODY : NEW_VERSION_BODY}
          </p>
          <AcceptTermsForm pendingTerms={data?.pendingTerms ?? []} onSignOut={handleSignOut} />
        </AuthCard>
      );
    case "onboarding":
      return <Navigate to={ONBOARDING_PATH} replace />;
    case "app":
      return <>{children}</>;
  }
}
