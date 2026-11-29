import Anthropic from "@anthropic-ai/sdk";
import { Logger } from "@nestjs/common";
import type {
  GenerateProposalInput,
  GeneratedProposal,
  ProposalGenerator,
} from "../proposal-generator";
import { generateWithRetry } from "../generate-with-retry";
import { MAX_OUTPUT_TOKENS, buildPrompt } from "../prompt";
import { GENERATE_TOOL, GENERATE_TOOL_NAME } from "../proposal-tool-schema";
import { AiProviderError } from "./errors";
import { ANTHROPIC_SDK_MAX_RETRIES, REQUEST_TIMEOUT_MS } from "./limits";

// providers/anthropic.ts : fournisseur Anthropic (API Messages), configuré par injection.
//
// Le modèle et la clé viennent de la configuration déclarée par l'admin (ai-provider-config.ts) : aucune
// lecture de l'environnement ici, aucun modèle par défaut (D-12).
//
// Non-fuite (T-4-leak, T-05-25) : on ne logue JAMAIS le brief, la clé, ni le payload de réponse (seules des
// métadonnées : fournisseur, modèle, stop_reason), et `AiProviderError` ne porte que le statut.
//
// Sortie : tool_choice automatique (les modèles récents refusent le choix d'outil forcé, Pitfall 5) ; une
// réponse sans bloc tool_use est une sortie mal formée, validée puis réessayée une fois par generateWithRetry.

const logger = new Logger("AnthropicProposalGenerator");

const NETWORK_OR_TIMEOUT = "network_or_timeout";

export interface AnthropicConfig {
  model: string;
  apiKey: string;
}

// Les erreurs du SDK (statut HTTP, connexion, délai) deviennent une erreur de transport neutre : le statut
// seul, jamais le message ni le corps du fournisseur. Une connexion coupée ou un délai n'a pas de statut.
function toProviderError(error: unknown): unknown {
  if (error instanceof Anthropic.APIError) return new AiProviderError(error.status ?? NETWORK_OR_TIMEOUT);
  return error;
}

export class AnthropicProposalGenerator implements ProposalGenerator {
  // Client créé paresseusement : jamais d'instanciation au démarrage.
  private client: Anthropic | null = null;

  constructor(private readonly config: AnthropicConfig) {}

  private getClient(): Anthropic {
    this.client ??= new Anthropic({
      apiKey: this.config.apiKey,
      maxRetries: ANTHROPIC_SDK_MAX_RETRIES,
      timeout: REQUEST_TIMEOUT_MS,
    });
    return this.client;
  }

  async generate(
    input: GenerateProposalInput,
    onProviderResponse?: () => void,
  ): Promise<GeneratedProposal> {
    const client = this.getClient();
    const { model } = this.config;
    const { system, user } = buildPrompt(input);

    return generateWithRetry(
      async () => {
        let message: Anthropic.Message;
        try {
          message = await client.messages.create({
            model,
            max_tokens: MAX_OUTPUT_TOKENS,
            system: `${system}

Réponds uniquement en appelant l'outil ${GENERATE_TOOL_NAME}.`,
            messages: [{ role: "user", content: user }],
            tools: [GENERATE_TOOL],
            tool_choice: { type: "auto" },
          });
        } catch (error) {
          throw toProviderError(error);
        }
        logger.log({ provider: "anthropic", model, stop_reason: message.stop_reason });

        // Le SDK a déjà parsé .input. Ne jamais loguer `message` (peut contenir un écho du brief).
        // Seul le bloc de l'outil emit_proposal est lu : un appel d'outil inventé par la réponse (send_invoice...)
        // n'est ni exécuté ni parsé comme proposition (T-05-68).
        const block = message.content.find((b) => b.type === "tool_use" && b.name === GENERATE_TOOL_NAME);
        return block?.type === "tool_use" ? block.input : null;
      },
      onProviderResponse,
      { provider: "anthropic", model },
    );
  }
}
