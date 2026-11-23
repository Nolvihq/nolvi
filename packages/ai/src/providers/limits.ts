// providers/limits.ts : bornes d'appel communes aux fournisseurs IA (T-05-27).
//
// Pire délai de bout en bout : MAX_GENERATION_ATTEMPTS (2) x (1 + réessais du SDK) x REQUEST_TIMEOUT_MS.
// Anthropic : 2 x 2 x 120 s ; Bedrock : 2 x 2 x 120 s ; openai-compatible : 2 x 1 x 120 s.

export const REQUEST_TIMEOUT_MS = 120_000;
export const ANTHROPIC_SDK_MAX_RETRIES = 1;
export const BEDROCK_MAX_ATTEMPTS = 2;
