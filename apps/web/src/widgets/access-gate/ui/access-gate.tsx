import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Navigate, useLocation } from "react-router-dom";
import { PageError } from "@/shared/ui/page-states";
import { applyOrgLanguage } from "@/shared/i18n";
import { useSignOut } from "@/shared/lib/use-session";
import { AuthCard } from "@/widgets/auth-card/ui/auth-card";
import { AcceptTermsForm } from "@/features/accept-terms/ui/accept-terms-form";
import { useAccessState, useOnboardingSettings } from "@/entities/access/api";
import { ONBOARDING_PATH, accessDecision } from "@/entities/access/model";

// Garde d'accès (UI-SPEC U-01, Surface 3) : textes en attente, puis assistant (owner seulement), puis
// application. L'écran d'acceptation est rendu À LA PLACE des enfants (jamais une route contournable par
// l'URL). Échec de chargement : PageError plein écran, jamais d'accès par défaut (échec fermé).

export function AccessGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const { data, status, refetch } = useAccessState();
  const signOut = useSignOut();
  const decision = accessDecision({ state: data ?? null, status, path: pathname });

  // Langue par défaut de l'organisation (UI-SPEC A-07) : lue seulement quand l'accès est ouvert (avant, l'API
  // refuserait les réglages pour textes en attente), appliquée une fois par valeur. Un choix mémorisé
  // de l'utilisateur l'emporte toujours (applyOrgLanguage l'ignore alors).
  const isSettingsReadable = decision === "app" || decision === "onboarding";
  const { data: settings } = useOnboardingSettings(isSettingsReadable);
  const orgLocale = settings?.defaultLocale;
  useEffect(() => {
    if (orgLocale) void applyOrgLanguage(orgLocale);
  }, [orgLocale]);

  function handleSignOut() {
    void signOut().then(() => window.location.replace("/login"));
  }

  switch (decision) {
    case "loading":
      return (
        <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-400">
          {t("shell:loading")}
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
            {t("shell:access_gate.heading")}
          </h1>
          <p className="mb-6 mt-1 text-sm text-slate-500">
            {data?.isFirstAcceptance
              ? t("shell:access_gate.first_acceptance_body")
              : t("shell:access_gate.new_version_body")}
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
