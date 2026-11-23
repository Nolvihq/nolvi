import { AI_PROVIDER_KINDS, missingAiProviderVars, resolveAiProviderSettings } from "@kessel/shared";
import type { GenerateProposalInput, GeneratedProposal, ProposalGenerator } from "./proposal-generator";
import { AnthropicProposalGenerator } from "./providers/anthropic";
import { AiUnavailableError } from "./providers/errors";
import { OpenAiCompatibleProposalGenerator } from "./providers/openai-compatible";

// ai-provider-config.ts : le fournisseur d'IA déclaré par l'admin, lu une fois au démarrage (D-12, D-13).
//
// Aucun modèle ni fournisseur par défaut : sans AI_PROVIDER l'IA est désactivée, et une déclaration incomplète
// est refusée. La définition de « configuré » est celle de @kessel/shared (la même que Joi et la config
// d'instance). Les secrets (ANTHROPIC_API_KEY, AI_API_KEY) ne sont lus qu'ici.
//
// Changer AI_PROVIDER ou le modèle exige un redémarrage de l'API : pas de bascule à chaud.

export type AiProviderConfig =
  | { kind: "anthropic"; model: string; apiKey: string }
  | { kind: "bedrock"; model: string; region: string }
  | { kind: "openai-compatible"; model: string; baseUrl: string; apiKey: string | null };

type Env = Record<string, string | undefined>;

function nonBlank(value: string | undefined): string | null {
  const trimmed = (value ?? "").trim();
  return trimmed === "" ? null : trimmed;
}

// null : IA désactivée (AI_PROVIDER vide). Throw : déclaration incomplète ou fournisseur inconnu.
export function readAiProviderConfig(env: Env): AiProviderConfig | null {
  const declared = nonBlank(env.AI_PROVIDER);
  if (declared === null) return null;

  const missing = missingAiProviderVars(env);
  if (missing.length > 0) {
    throw new Error(
      `Configuration IA incomplète : AI_PROVIDER=${declared} exige ${missing.join(", ")}. Renseignez-les, ou videz AI_PROVIDER pour désactiver l'IA.`,
    );
  }

  const settings = resolveAiProviderSettings(env);
  if (settings === null) {
    throw new Error(`AI_PROVIDER=${declared} est inconnu. Valeurs acceptées : ${AI_PROVIDER_KINDS.join(", ")}.`);
  }

  switch (settings.kind) {
    case "anthropic":
      return { kind: "anthropic", model: settings.model, apiKey: (env.ANTHROPIC_API_KEY ?? "").trim() };
    case "bedrock":
      return { kind: "bedrock", model: settings.model, region: settings.awsRegion ?? "" };
    case "openai-compatible":
      return {
        kind: "openai-compatible",
        model: settings.model,
        baseUrl: (settings.baseUrl ?? "").replace(/\/+$/, ""),
        apiKey: nonBlank(env.AI_API_KEY),
      };
  }
}

// Générateur de l'instance sans IA déclarée : l'API démarre et sert, la génération répond 503 (T-4-degrade).
export class UnconfiguredProposalGenerator implements ProposalGenerator {
  async generate(_input: GenerateProposalInput, _onProviderResponse?: () => void): Promise<GeneratedProposal> {
    throw new AiUnavailableError();
  }
}

// Le switch est exhaustif et sans `default` : ajouter un fournisseur à AiProviderConfig casse la compilation
// tant qu'il n'est pas traité ici.
export function createProposalGenerator(config: AiProviderConfig | null): ProposalGenerator {
  if (config === null) return new UnconfiguredProposalGenerator();
  switch (config.kind) {
    case "anthropic":
      return new AnthropicProposalGenerator(config);
    case "openai-compatible":
      return new OpenAiCompatibleProposalGenerator(config);
    case "bedrock":
      // Branché à la tâche suivante du plan 05-07 : en attendant, la génération est refusée.
      return new UnconfiguredProposalGenerator();
  }
  const unhandled: never = config;
  return unhandled;
}
