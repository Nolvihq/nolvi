import { BedrockRuntimeClient, ConverseCommand, type ConverseCommandOutput } from "@aws-sdk/client-bedrock-runtime";
import { Logger } from "@nestjs/common";
import type { GenerateProposalInput, GeneratedProposal, ProposalGenerator } from "../proposal-generator";
import { generateWithRetry } from "../generate-with-retry";
import { MAX_OUTPUT_TOKENS, buildPrompt, jsonShapeInstruction } from "../prompt";
import { AiProviderError } from "./errors";
import { BEDROCK_MAX_ATTEMPTS, REQUEST_TIMEOUT_MS } from "./limits";

// providers/bedrock.ts : fournisseur Amazon Bedrock par l'API Converse (agnostique du modèle).
//
// Sortie : JSON en texte, validé par le même parseur que les autres fournisseurs. Aucun `toolConfig` : le
// support des outils varie selon le modèle Bedrock. Identifiants par la chaîne AWS par défaut (variables
// d'environnement, profil, rôle) : aucun secret ne passe par Kessel. Région : AI_AWS_REGION.
//
// Non-fuite (T-05-25) : le journal ne porte que fournisseur, modèle et stopReason ; AiProviderError ne porte
// que le nom de l'erreur AWS (ThrottlingException...) ou un code réseau, jamais son message.

const logger = new Logger("BedrockProposalGenerator");

const NETWORK_OR_TIMEOUT = "network_or_timeout";
// Noms d'erreur sans information de service : coupure réseau, annulation ou délai du signal.
const TRANSPORT_ERROR_NAMES = new Set(["Error", "TypeError", "AbortError", "TimeoutError"]);

export interface BedrockConfig {
  region: string;
  model: string;
}

// Les erreurs du client AWS portent leur code dans `name` (ThrottlingException, AccessDeniedException,
// CredentialsProviderError...). Le nom seul est conservé, jamais le message.
function toProviderError(error: unknown): AiProviderError {
  if (error instanceof Error && !TRANSPORT_ERROR_NAMES.has(error.name)) return new AiProviderError(error.name);
  return new AiProviderError(NETWORK_OR_TIMEOUT);
}

export class BedrockProposalGenerator implements ProposalGenerator {
  // Client créé paresseusement : jamais d'instanciation au démarrage.
  private client: BedrockRuntimeClient | null = null;

  constructor(private readonly config: BedrockConfig) {}

  private getClient(): BedrockRuntimeClient {
    this.client ??= new BedrockRuntimeClient({ region: this.config.region, maxAttempts: BEDROCK_MAX_ATTEMPTS });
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
        let output: ConverseCommandOutput;
        try {
          output = await client.send(
            new ConverseCommand({
              modelId: model,
              system: [{ text: `${system}\n\n${jsonShapeInstruction()}` }],
              messages: [{ role: "user", content: [{ text: user }] }],
              inferenceConfig: { maxTokens: MAX_OUTPUT_TOKENS },
            }),
            { abortSignal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
          );
        } catch (error) {
          throw toProviderError(error);
        }
        logger.log({ provider: "bedrock", model, stopReason: output.stopReason });

        // Sortie tronquée par le plafond de jetons : jamais validée comme une proposition complète.
        if (output.stopReason === "max_tokens") return null;
        const blocks = output.output?.message?.content ?? [];
        const text = blocks.flatMap((block) => ("text" in block && typeof block.text === "string" ? [block.text] : [])).join("");
        return text === "" ? null : text;
      },
      onProviderResponse,
      { provider: "bedrock", model },
    );
  }
}
