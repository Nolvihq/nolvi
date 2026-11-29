import type { OperationCategory } from "@kessel/shared";
import { i18n } from "@/shared/i18n";

// Libellé de la catégorie d'opération dans la langue active. Le libellé exporté par @kessel/shared reste
// français (il sert aussi au PDF) : l'interface passe donc par le catalogue.
export const OPERATION_CATEGORIES: readonly OperationCategory[] = ["SERVICES", "GOODS", "MIXED"];

export function operationCategoryLabel(category: OperationCategory): string {
  switch (category) {
    case "SERVICES":
      return i18n.t("invoice-detail:category.services");
    case "GOODS":
      return i18n.t("invoice-detail:category.goods");
    case "MIXED":
      return i18n.t("invoice-detail:category.mixed");
  }
}
