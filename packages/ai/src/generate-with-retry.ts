import { Logger } from "@nestjs/common";
import { MalformedModelOutputError, parseGeneratedProposal } from "./generated-proposal";
import type { GeneratedProposal } from "./proposal-generator";

// generate-with-retry.ts : réessai unique D-16, commun aux fournisseurs.
//
// - Un seul réessai, et seulement sur une sortie mal formée : une erreur de transport n'est jamais
//   réessayée ici (le coût d'un appel payé ne double pas sur une panne, T-05-10).
// - Un échec de transport au 2e essai, après un 1er essai mal formé, ressort comme sortie mal formée.
//   Politique D-16 appliquée par AiGenerationService : une sortie mal formée est rendue au quota (« pas
//   décompté » côté UI), même si le modèle a déjà répondu une fois.
// - Le journal `ai.generate.attempt` ne porte jamais de contenu (T-05-09).

export const MAX_GENERATION_ATTEMPTS = 2;

const logger = new Logger("AiGenerate");

export interface GenerationMeta {
  provider: string;
  model: string;
}

type AttemptOutcome = "ok" | "malformed" | "provider_error";

function logAttempt(
  meta: GenerationMeta,
  attempt: number,
  outcome: AttemptOutcome,
  issueCodes: string[] = [],
): void {
  logger.log({
    event: "ai.generate.attempt",
    provider: meta.provider,
    model: meta.model,
    attempt,
    outcome,
    issueCodes,
  });
}

// `call` renvoie la sortie brute du modèle (objet de bloc outil, texte JSON) ou null si le fournisseur
// a répondu sans bloc exploitable. `onProviderResponse` est appelé une fois par réponse reçue,
// avant validation, jamais pour une erreur de transport.
export async function generateWithRetry(
  call: () => Promise<unknown>,
  onProviderResponse?: () => void,
  meta: GenerationMeta = { provider: "unknown", model: "unknown" },
): Promise<GeneratedProposal> {
  let lastMalformed: MalformedModelOutputError | undefined;

  for (let attempt = 1; attempt <= MAX_GENERATION_ATTEMPTS; attempt += 1) {
    let raw: unknown;
    try {
      raw = await call();
    } catch (error) {
      logAttempt(meta, attempt, "provider_error");
      throw lastMalformed ?? error;
    }
    onProviderResponse?.();

    try {
      const proposal = parseGeneratedProposal(raw);
      logAttempt(meta, attempt, "ok");
      return proposal;
    } catch (error) {
      if (!(error instanceof MalformedModelOutputError)) throw error;
      lastMalformed = error;
      logAttempt(
        meta,
        attempt,
        "malformed",
        error.issues.map((issue) => issue.code),
      );
    }
  }

  // Au moins un essai a eu lieu (MAX_GENERATION_ATTEMPTS >= 1) : lastMalformed est défini ici.
  throw lastMalformed as MalformedModelOutputError;
}
