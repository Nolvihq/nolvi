import { Logger } from "@nestjs/common";
import type { GenerateProposalInput, GeneratedProposal, ProposalGenerator } from "../proposal-generator";
import { generateWithRetry } from "../generate-with-retry";
import { MAX_OUTPUT_TOKENS, buildPrompt, jsonShapeInstruction } from "../prompt";
import { AiProviderError } from "./errors";
import { REQUEST_TIMEOUT_MS } from "./limits";

// providers/openai-compatible.ts : tout service qui parle `POST {base}/chat/completions` (Mistral, Scaleway,
// OVHcloud, Ollama, OpenAI), par `fetch` natif, sans SDK.
//
// Sortie : JSON en texte (response_format json_object + forme demandée dans le message system), pas de tool
// calling : le choix d'outil forcé diffère d'un service à l'autre. Le contenu passe par le validateur commun,
// clôtures markdown retirées.
//
// `fetch` ne lève rien sur un 4xx/5xx : le statut est vérifié AVANT de lire le corps et AVANT de signaler une
// réponse (sinon un 401/429/503 serait facturé et réessayé comme une sortie mal formée). Les erreurs ne portent
// que le statut ou un code réseau, jamais le message du service ni son corps (T-05-25).
//
// `AI_BASE_URL` est une variable d'admin de confiance (T-05-28) ; `max_tokens` est envoyé tel quel (les
// modèles de raisonnement OpenAI qui exigent `max_completion_tokens` ne sont pas pris en charge).

const logger = new Logger("OpenAiCompatibleProposalGenerator");

const NETWORK_OR_TIMEOUT = "network_or_timeout";
const CHAT_PATH = "/chat/completions";

export interface OpenAiCompatibleConfig {
  baseUrl: string;
  model: string;
  apiKey: string | null;
}

interface ChatChoice {
  message?: { content?: unknown };
  finish_reason?: unknown;
}

function firstChoice(body: unknown): ChatChoice | null {
  if (typeof body !== "object" || body === null) return null;
  const { choices } = body as { choices?: unknown };
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const choice: unknown = choices[0];
  return typeof choice === "object" && choice !== null ? (choice as ChatChoice) : null;
}

// Contenu texte du premier choix, ou null si le corps n'en porte pas.
export function readChatContent(body: unknown): unknown {
  const content = firstChoice(body)?.message?.content;
  return typeof content === "string" ? content : null;
}

export class OpenAiCompatibleProposalGenerator implements ProposalGenerator {
  constructor(private readonly config: OpenAiCompatibleConfig) {}

  private async post(system: string, user: string): Promise<unknown> {
    const { baseUrl, model, apiKey } = this.config;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (apiKey !== null) headers.Authorization = `Bearer ${apiKey}`;

    let response: Response;
    let text: string;
    try {
      response = await fetch(`${baseUrl}${CHAT_PATH}`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          max_tokens: MAX_OUTPUT_TOKENS,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: `${system}\n\n${jsonShapeInstruction()}` },
            { role: "user", content: user },
          ],
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) throw new AiProviderError(response.status);
      text = await response.text();
    } catch (error) {
      if (error instanceof AiProviderError) throw error;
      throw new AiProviderError(NETWORK_OR_TIMEOUT);
    }

    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new AiProviderError(response.status);
    }
  }

  async generate(
    input: GenerateProposalInput,
    onProviderResponse?: () => void,
  ): Promise<GeneratedProposal> {
    const { model } = this.config;
    const { system, user } = buildPrompt(input);

    return generateWithRetry(
      async () => {
        const body = await this.post(system, user);
        const finishReason = firstChoice(body)?.finish_reason;
        logger.log({ provider: "openai-compatible", model, finish_reason: finishReason });

        // Sortie tronquée par le plafond de jetons : jamais validée comme une proposition complète.
        if (finishReason === "length") return null;
        return readChatContent(body);
      },
      onProviderResponse,
      { provider: "openai-compatible", model },
    );
  }
}
