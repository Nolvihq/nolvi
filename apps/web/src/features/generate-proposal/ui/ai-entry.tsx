import { Link } from "react-router-dom";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";

// Reflet de l'état IA aux points d'entrée de génération (deals, propositions) — 04-UI-SPEC Surface 6,
// D-11, D-26. IA désactivée : boutons visibles mais inactifs, une seule notice par page. Quota atteint :
// le bouton reste actif (le serveur reste l'autorité). Le web ne calcule aucun quota.

const DISABLED_OWNER_HINT = "IA désactivée pour votre org. Activez-la dans IA & quotas.";
const DISABLED_MEMBER_HINT = "IA désactivée par l'owner.";
const NOTICE_OWNER = "IA désactivée pour votre org.";

interface AiDisabledHintProps {
  /** `id` du texte sr-only relié au bouton par `aria-describedby`. */
  id: string;
  isOwner: boolean;
  children: (describedBy: string) => React.ReactElement;
}

/** Enveloppe un bouton désactivé : Tooltip (souris, focus clavier) + texte sr-only (lecteurs d'écran). */
export function AiDisabledHint({ id, isOwner, children }: AiDisabledHintProps) {
  const hint = isOwner ? DISABLED_OWNER_HINT : DISABLED_MEMBER_HINT;
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex" tabIndex={0} aria-describedby={id}>
            {children(id)}
          </span>
        </TooltipTrigger>
        <TooltipContent>{hint}</TooltipContent>
      </Tooltip>
      <span id={id} className="sr-only">
        {hint}
      </span>
    </TooltipProvider>
  );
}

/** Notice de page unique (pas de bruit par ligne) quand l'IA est désactivée pour l'org. */
export function AiDisabledNotice({ isOwner }: { isOwner: boolean }) {
  return (
    <p role="status" className="mb-4 rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
      {isOwner ? (
        <>
          {NOTICE_OWNER}{" "}
          <Link to="/settings/ai" className="font-semibold text-slate-900 underline underline-offset-2">
            Réglages IA
          </Link>
        </>
      ) : (
        DISABLED_MEMBER_HINT
      )}
    </p>
  );
}
