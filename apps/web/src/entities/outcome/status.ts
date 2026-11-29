import type { OutcomeKind } from "@kessel/shared";
import { i18n } from "@/shared/i18n";

// OUTCOME_KIND_META — SOURCE UNIQUE du mapping issue -> (label + classes badge) de la vue dataset.
// Réutilise EXACTEMENT les hues de DEAL_STATUS_META (WON green / LOST red, 02-UI-SPEC §Status badge) :
// l'issue d'une proposition est la même sémantique gagné/perdu qu'un deal, donc même langage visuel.
// Le label est un getter résolu à l'appel : il suit la langue active (I18N-01), la forme de l'export reste.
export const OUTCOME_KIND_META: Record<OutcomeKind, { label: string; badge: string }> = {
  WON: {
    get label() {
      return i18n.t("proposals:outcome.won");
    },
    badge: "bg-green-100 text-green-700",
  },
  LOST: {
    get label() {
      return i18n.t("proposals:outcome.lost");
    },
    badge: "bg-red-100 text-red-700",
  },
};
