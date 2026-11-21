import { Button } from "@/shared/ui/button";
import { useSignOut } from "@/shared/lib/use-session";
import { AuthCard } from "@/widgets/auth-card/ui/auth-card";

// Page affichée à la place de l'espace connecté sous 768 px : Kessel n'a pas encore de version mobile.
// Les pages publiques (connexion, inscription, textes légaux, portail) ne passent pas par ici.
const TITLE = "La version mobile arrive bientôt";
const BODY =
  "Kessel s'utilise pour l'instant sur un ordinateur ou une tablette. Reconnectez-vous depuis un écran plus large.";
const SIGN_OUT_LABEL = "Se déconnecter";

export function MobileNotice() {
  const signOut = useSignOut();

  return (
    <AuthCard size="sm">
      <h1 className="break-words text-xl font-semibold tracking-tight text-slate-900">{TITLE}</h1>
      <p className="mb-6 mt-1 text-sm text-slate-500">{BODY}</p>
      <Button type="button" variant="outline" onClick={() => void signOut().then(() => window.location.replace("/login"))}>
        {SIGN_OUT_LABEL}
      </Button>
    </AuthCard>
  );
}
