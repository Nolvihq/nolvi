// Squelette du RED (plan 05-07, tâche 2) : remplacé par l'implémentation au commit suivant.
import type { GenerateProposalInput, GeneratedProposal, ProposalGenerator } from "../proposal-generator";

export interface OpenAiCompatibleConfig {
  baseUrl: string;
  model: string;
  apiKey: string | null;
}

export function readChatContent(_body: unknown): unknown {
  return undefined;
}

export class OpenAiCompatibleProposalGenerator implements ProposalGenerator {
  constructor(private readonly config: OpenAiCompatibleConfig) {}

  async generate(_input: GenerateProposalInput, _onProviderResponse?: () => void): Promise<GeneratedProposal> {
    throw new Error(`non implémenté : ${this.config.model}`);
  }
}
