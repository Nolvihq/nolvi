import { useEffect, useRef, useState } from "react";

// Annonce lecteur d'écran (06-UI-SPEC S6, 02-UI-SPEC S2) : un texte sr-only par changement réel de libellé, jamais au
// premier rendu ni à un rafraîchissement sans changement. La détection est une fonction pure (les effets ne tournent
// pas au rendu serveur, donc elle se teste seule) ; le hook ne fait que la câbler.

export function nextAnnouncement(
  previousLabel: string | null,
  label: string,
  announce: (label: string) => string,
): string | null {
  if (previousLabel === null || previousLabel === label) return null;
  return announce(label);
}

// `label` est le libellé déjà traduit de la pastille, `announce` fabrique la phrase lue. La référence garde le
// libellé du rendu précédent (aucun toast : la pastille est dans une zone aria-live).
export function useStatusAnnouncement(label: string, announce: (label: string) => string): string {
  const previousLabel = useRef<string | null>(null);
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    const next = nextAnnouncement(previousLabel.current, label, announce);
    if (next !== null) setAnnouncement(next);
    previousLabel.current = label;
  }, [label, announce]);

  return announcement;
}
