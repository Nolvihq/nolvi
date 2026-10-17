import { useState } from "react";

// Texte de champ local resynchronisé quand la valeur serveur change (état dérivé pendant le rendu, sans effet).
// Tant que la valeur serveur est stable, la saisie en cours de l'utilisateur n'est jamais écrasée.
export function useSyncedText(serverValue: string): [string, (value: string) => void] {
  const [text, setText] = useState(serverValue);
  const [seen, setSeen] = useState(serverValue);
  if (seen !== serverValue) {
    setSeen(serverValue);
    setText(serverValue);
  }
  return [text, setText];
}
