// Squelette du RED (plan 05-07, tâche 3) : remplacé par l'implémentation au commit suivant.
import type { GenerateProposalInput, GeneratedProposal, ProposalGenerator } from "../proposal-generator";

export interface BedrockConfig {
  region: string;
  model: string;
}

export class BedrockProposalGenerator implements ProposalGenerator {
  constructor(private readonly config: BedrockConfig) {}

  async generate(_input: GenerateProposalInput, _onProviderResponse?: () => void): Promise<GeneratedProposal> {
    throw new Error(`non implémenté : ${this.config.model}`);
  }
}
