import { i18n } from "@/shared/i18n";

// Marqueur « à vérifier » du constructeur de devis (D-07, UI-SPEC S6). Le web met en forme le marqueur
// renvoyé par l'API : il ne le calcule jamais et ne le pose jamais à vrai.

export function countLinesToReview(lines: { needsReview: boolean }[]): number {
  return lines.filter((line) => line.needsReview).length;
}

// Texte de la notice ambre au-dessus du tableau ; null quand aucune ligne n'est marquée.
// Résolu à l'appel : suit la langue active (pluriel _one / _other).
export function reviewNoticeText(n: number): string | null {
  if (n <= 0) return null;
  return i18n.t("proposal-editor:quote.review_notice", { count: n });
}
