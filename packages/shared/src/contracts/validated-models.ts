// Liste publique des modèles d'IA « testés par le projet » (D-14). Une entrée n'existe que si un passage réel
// (résumé de plan) la prouve : aucune entrée générique « tous les modèles d'un fournisseur ».
// TypeScript pur, sans dépendance Node : le web importe ce paquet.

// Type de fournisseur d'IA. Il fait partie de ce qu'un passage réel a testé (tool use, Converse, JSON texte).
export const AI_PROVIDER_KINDS = ["anthropic", "bedrock", "openai-compatible"] as const;
export type AiProviderKind = (typeof AI_PROVIDER_KINDS)[number];

export type ModelTestStatus = "tested" | "untested";

export interface ValidatedModel {
  provider: AiProviderKind;
  model: string;
  evidence: { runDate: string; server: string | null; summaryPath: string };
}

// Vide tant qu'aucun passage réel n'est consigné (plan 19) : tout modèle est alors « untested ».
export const VALIDATED_MODELS: readonly ValidatedModel[] = [];

// Égalité stricte du couple après trim() : ni préfixe, ni comparaison partielle, ni modèle d'un autre fournisseur.
export function modelTestStatusIn(
  list: readonly ValidatedModel[],
  provider: AiProviderKind,
  model: string,
): ModelTestStatus {
  const wanted = model.trim();
  if (wanted === "") return "untested";
  return list.some((entry) => entry.provider === provider && entry.model === wanted) ? "tested" : "untested";
}

export function modelTestStatus(provider: AiProviderKind, model: string): ModelTestStatus {
  return modelTestStatusIn(VALIDATED_MODELS, provider, model);
}
