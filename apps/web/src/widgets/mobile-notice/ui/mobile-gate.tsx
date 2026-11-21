import type { ReactNode } from "react";
import { MobileNotice } from "./mobile-notice";

// Sous 768 px (md), la page « version mobile à venir » remplace l'interface de l'espace connecté, en CSS pur :
// l'interface reste montée (display: none) au lieu d'être démontée par un hook matchMedia. Un redimensionnement
// passager (fenêtre réduite puis agrandie, capture pleine page de Playwright qui passe par 1x1 px) ne perd donc
// ni un dialogue ouvert ni une saisie en cours.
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
