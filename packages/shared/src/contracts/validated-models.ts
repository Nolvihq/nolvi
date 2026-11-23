export const AI_PROVIDER_KINDS = ["anthropic", "bedrock", "openai-compatible"] as const;
export type AiProviderKind = (typeof AI_PROVIDER_KINDS)[number];
export type ModelTestStatus = "tested" | "untested";
export interface ValidatedModel {
  provider: AiProviderKind;
  model: string;
  evidence: { runDate: string; server: string | null; summaryPath: string };
}
export const VALIDATED_MODELS: readonly ValidatedModel[] = [];
export function modelTestStatusIn(
  _list: readonly ValidatedModel[],
  _provider: AiProviderKind,
  _model: string,
): ModelTestStatus {
  return "untested";
}
export function modelTestStatus(provider: AiProviderKind, model: string): ModelTestStatus {
  return modelTestStatusIn(VALIDATED_MODELS, provider, model);
}
