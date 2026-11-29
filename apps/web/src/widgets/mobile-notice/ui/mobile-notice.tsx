import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/button";
import { useSignOut } from "@/shared/lib/use-session";
import { AuthCard } from "@/widgets/auth-card/ui/auth-card";

// Page affichée à la place de l'espace connecté sous 768 px : Kessel n'a pas encore de version mobile.
// Les pages publiques (connexion, inscription, textes légaux, portail) ne passent pas par ici.
export function MobileNotice() {
  const { t } = useTranslation();
  const signOut = useSignOut();

  return (
    <AuthCard size="sm">
      <h1 className="break-words text-xl font-semibold tracking-tight text-slate-900">{t("shell:mobile_notice.title")}</h1>
      <p className="mb-6 mt-1 text-sm text-slate-500">{t("shell:mobile_notice.body")}</p>
      <Button type="button" variant="outline" onClick={() => void signOut().then(() => window.location.replace("/login"))}>
        {t("shell:mobile_notice.sign_out")}
      </Button>
    </AuthCard>
  );
}
