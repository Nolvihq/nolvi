import type { ReactNode } from "react";
import { MobileNotice } from "./mobile-notice";

// Sous 768 px (md), la page « version mobile à venir » remplace l'interface de l'espace connecté, en CSS pur :
// l'interface reste montée (display: none) au lieu d'être démontée par un hook matchMedia. Un redimensionnement
// passager (fenêtre réduite puis agrandie, capture pleine page de Playwright qui passe par 1x1 px) ne perd donc
// ni un dialogue ouvert ni une saisie en cours.
// Limites connues : ce que le CSS ne couvre pas. Les portails Radix (dialogues déjà ouverts) et le Toaster sont
// rendus dans le body, hors du div masqué : ils restent visibles sous 768 px. Les requêtes, les redirections de
// AccessGate et le widget chronomètre continuent de tourner derrière la page de remplacement. Le focus du H1 de
// l'assistant d'inscription sur un nœud masqué n'a aucun effet et n'est pas rejoué à l'agrandissement. Accepté
// tant qu'aucun écran sous 768 px n'existe ; la décision reste ouverte (04 IN-02).
export function MobileGate({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="md:hidden">
        <MobileNotice />
      </div>
      <div className="hidden md:contents">{children}</div>
    </>
  );
}
