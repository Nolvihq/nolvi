import { useState } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound } from "lucide-react";
import type { PublicSsoConfigDto } from "@nolvi/shared";
import { usePublicSso } from "@/entities/sso/api";
import { startSsoSignIn } from "@/shared/lib/auth";
import { Button } from "@/shared/ui/button";
import { Separator } from "@/shared/ui/separator";

// Entrée SSO de la page de connexion (SSO-02, D5), sous le formulaire mot de passe qui reste inchangé (SSO-03).
// Un seul message d'échec par mode : la page ne dit jamais pourquoi la connexion SSO échoue.

// Classes locales (UI-SPEC) : le bloc d'erreur de la page de connexion (px-3) n'est pas réutilisé.
const ERROR_CLASS = "rounded-md bg-red-50 px-4 py-2 text-xs text-red-600";

export type SsoStartStatus = "idle" | "pending" | "error";

interface SsoSignInViewProps {
  config: PublicSsoConfigDto | undefined;
  status: SsoStartStatus;
  onStart: (providerId: string) => void;
}

/** Vue sans état : rien tant que la config est absente ou qu'aucun fournisseur n'est disponible. */
export function SsoSignInView({ config, status, onStart }: SsoSignInViewProps) {
  const { t } = useTranslation();
  const providerId = config?.available === true ? config.providerId : undefined;
  if (providerId === undefined) return null;
  const isPending = status === "pending";
  return (
    <div className="mt-6 flex flex-col gap-4">
      <div className="flex items-center gap-4" aria-hidden="true">
        <Separator className="w-auto flex-1 shrink" />
        <span className="text-xs text-slate-500">{t("auth:sso.divider")}</span>
        <Separator className="w-auto flex-1 shrink" />
      </div>
      <Button
        type="button"
        variant="outline"
        className="w-full font-semibold"
        disabled={isPending}
        aria-busy={isPending || undefined}
        onClick={() => onStart(providerId)}
      >
        <KeyRound className="mr-2 h-4 w-4" aria-hidden="true" />
        {isPending ? t("auth:sso.redirecting") : t("auth:sso.button")}
      </Button>
      {status === "error" && (
        <p role="alert" className={ERROR_CLASS}>
          {t("auth:sso.start_error_single")}
        </p>
      )}
    </div>
  );
}

/** Entrée SSO branchée sur la config publique et sur le démarrage de la connexion. */
export function SsoSignIn() {
  const query = usePublicSso();
  const [status, setStatus] = useState<SsoStartStatus>("idle");

  const handleStart = async (providerId: string) => {
    if (status === "pending") return;
    setStatus("pending");
    try {
      const url = await startSsoSignIn({ providerId, callbackURL: "/", errorCallbackURL: "/login?sso=failed" });
      // Reste en attente : la page quitte /login pour le fournisseur d'identité.
      window.location.assign(url);
    } catch {
      setStatus("error");
    }
  };

  return <SsoSignInView config={query.data} status={status} onStart={(providerId) => void handleStart(providerId)} />;
}
