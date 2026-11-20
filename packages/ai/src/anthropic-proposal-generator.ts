import Anthropic from "@anthropic-ai/sdk";
import { DEFAULT_AI_MODEL, isConfiguredValue } from "@kessel/shared";
import type {
  GenerateProposalInput,
  GeneratedProposal,
  ProposalGenerator,
} from "./proposal-generator";
import { buildPrompt } from "./prompt";
import { GENERATE_TOOL, GENERATE_TOOL_NAME } from "./proposal-tool-schema";

// anthropic-proposal-generator.ts — la SEULE classe qui touche le réseau (l'impl prod de la frontière).
//
// Dégradation gracieuse (Pitfall 2 / T-4-degrade) : si ANTHROPIC_API_KEY est absente, on NE crée PAS
// le client au boot (pas de crash). C'est l'appel `generate()` qui lève `AiUnavailableError` -> le
// controller le mappe en 503. Le reste de l'API (CRM, propositions manuelles) fonctionne sans clé.
//
// Non-fuite (Pitfall 3 / T-4-leak) : on ne logue JAMAIS le brief, la clé, ni le payload de réponse —
// seules des métadonnées (model, status) sont émises.

const MAX_TOKENS = 4096;

// Modèle de génération : KESSEL_AI_MODEL s'il est renseigné (non blanc), sinon le défaut partagé
// (une seule définition, lue aussi par la config d'instance). Un `KESSEL_AI_MODEL=` vide du compose
// ne doit pas produire un modèle vide.
export function resolveAiModel(env: Record<string, string | undefined>): string {
  const configured = (env.KESSEL_AI_MODEL ?? "").trim();
  return configured === "" ? DEFAULT_AI_MODEL : configured;
}

// Erreur typée signalant que la génération IA est indisponible (clé manquante / appel impossible).
export class AiUnavailableError extends Error {
  constructor(message = "Génération IA indisponible : ANTHROPIC_API_KEY non configurée.") {
    super(message);
    this.name = "AiUnavailableError";
  }
}

export class AnthropicProposalGenerator implements ProposalGenerator {
  // Client créé paresseusement : null tant que la clé est absente (jamais d'instanciation au boot).
  private client: Anthropic | null = null;

  // Indique si la génération IA est disponible : clé réellement configurée (ni vide ni placeholder de
  // .env.example), pour ne jamais envoyer un brief au fournisseur avec une fausse clé (T-04-11).
  isAvailable(): boolean {
    return isConfiguredValue(process.env.ANTHROPIC_API_KEY);
  }

  private getClient(): Anthropic {
    if (!this.isAvailable()) throw new AiUnavailableError();
    if (!this.client) this.client = new Anthropic(); // lit ANTHROPIC_API_KEY de l'env
    return this.client;
  }

  async generate(
    input: GenerateProposalInput,
    onProviderResponse?: () => void,
  ): Promise<GeneratedProposal> {
    const client = this.getClient();
    const model = resolveAiModel(process.env);
    const { system, messages } = buildPrompt(input);

    const message = await client.messages.create({
      model,
      max_tokens: MAX_TOKENS,
      system,
      messages,
      tools: [GENERATE_TOOL],
      tool_choice: { type: "tool", name: GENERATE_TOOL_NAME }, // force l'outil -> pas de texte libre
    });
    // Facturé dès ici : avant la vérification du bloc tool_use, sinon une réponse inexploitable
    // ferait rendre l'unité de quota d'un appel payé.
    onProviderResponse?.();

    // Le SDK a déjà parsé .input. Ne jamais loguer `message` (peut contenir un écho du brief).
    const block = message.content.find((b) => b.type === "tool_use");
    if (!block || block.type !== "tool_use") {
      throw new Error("Réponse IA sans bloc tool_use exploitable.");
    }
    return block.input as GeneratedProposal;
  }
}
