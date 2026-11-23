---
name: add-ai-provider
description: Use when adding an AI provider kind behind `ProposalGenerator` in `packages/ai`, or when asking to add a model to the public validated-models list.
---

# Add an AI provider

Proposal generation goes through the `ProposalGenerator` interface of `@kessel/ai`. The instance
administrator declares the provider and the model with environment variables. Kessel has no opinion
about providers: there is **no default provider and no default model**, and the label "Tested by the
project" depends only on the public validated list, never on the provider's name.

Read `MODULES.md` (section "AI providers") and `packages/ai/CLAUDE.md` first.

## When to use

- A new provider kind with its own wire protocol (the existing `openai-compatible` kind already covers
  any service that speaks `POST {base}/chat/completions`: try it before writing a new class).
- Adding a `(provider, model)` pair to the validated list, after a real evaluation run.

## Neutrality rules (repeat them in your change)

- No provider and no model is ever chosen silently. A model identifier does not appear in
  non-spec code: it belongs in configuration or in `VALIDATED_MODELS`. A spec scans for it.
- A model is labelled "tested" only on proof (see "Validated list" below). Being a former default,
  being popular or being the author's favourite is not proof.
- Provider errors carry a status or a network code only. Never a key, a brief, a response body.

## Steps

1. **Write the provider class** `packages/ai/src/providers/<kind>.ts` implementing `ProposalGenerator`
   (`packages/ai/src/proposal-generator.ts`). Model it on
   `packages/ai/src/providers/openai-compatible.ts`:
   - Build the prompt with `buildPrompt` (`packages/ai/src/prompt.ts`): it sanitises and bounds the brief.
   - Wrap the call in `generateWithRetry` (`packages/ai/src/generate-with-retry.ts`) and read the model
     output with `parseGeneratedProposal` (`packages/ai/src/generated-proposal.ts`). They give one retry
     on a malformed output and the single validator all providers share. Call the
     `onProviderResponse` callback as soon as the provider has answered, before validation.
   - Check the HTTP status before reading the body, and throw `AiProviderError(code)` from
     `packages/ai/src/providers/errors.ts` with the status or a network code only.
   - Use the timeout from `packages/ai/src/providers/limits.ts`.
   - Logs carry the provider, the model and counts, never content.
2. **Export it** from `packages/ai/src/index.ts`.
3. **Declare the kind.** Add the string to `AI_PROVIDER_KINDS` in
   `packages/shared/src/contracts/validated-models.ts`. The Joi schema of the API reads this list, so
   `AI_PROVIDER` validation follows.
4. **Declare what it needs.** In `packages/shared/src/contracts/instance-config.ts`, extend
   `missingAiProviderVars` (and `AiProviderSettings` if a new variable is read) so an incomplete
   declaration is refused with the names of the missing variables. Add the variable to the Joi schema in
   `apps/api/src/config/env.validation.ts`.
5. **Wire the configuration.** In `packages/ai/src/ai-provider-config.ts`: add a member to `AiProviderConfig`,
   a case in `readAiProviderConfig`, and a case in `createProposalGenerator`. The `switch` in
   `createProposalGenerator` has no `default` on purpose: until you add the case, the compilation fails.
6. **Document it.** Add the variables, commented, to `.env.example` and a row in the per-provider table
   of `UPGRADE.md`.
7. **Do not touch `VALIDATED_MODELS`** in this change unless you have the evidence (next section).

## Validated list (`VALIDATED_MODELS`)

The list is in `packages/shared/src/contracts/validated-models.ts`. An entry needs a committed evaluation
summary with `gatePassed: true`, produced by the live evaluation tier and reviewed by a human. The run,
the summary format, the admission bar and the review steps are described in
`packages/ai/evals/results/README.md`. In short:

1. Run the live tier (opt-in, paid, never in CI), see `packages/ai/src/evals/live-eval.spec.ts`.
2. A human completes `humanReview` in the summary and sets `gatePassed` only if both the automated and the
   human bars are met.
3. Commit the summary in `packages/ai/evals/results/`, then add one entry with the exact
   `(provider, model)` pair, `runDate`, `server` and `summaryPath`.
4. `packages/ai/src/evals/validated-models-evidence.spec.ts` fails in CI if an entry has no summary, if the
   pair differs, or if the gate is not passed.

Without an entry, the model works and is shown as "Untested". That is the correct state for a new provider.

## Checklist

- [ ] A provider spec next to the class with a replaced client or `fetch` (model it on
      `packages/ai/src/providers/openai-compatible.spec.ts`): valid output, malformed output retried once,
      transport error not retried, status checked before the body, no secret in an error.
- [ ] A case in `packages/ai/src/ai-provider-config.spec.ts` for the new kind (complete, incomplete, unknown).
- [ ] `pnpm exec vitest run --root packages/ai`
- [ ] `pnpm exec vitest run --root packages/shared/src`
- [ ] `pnpm exec vitest run --root apps/api src/config --maxWorkers=3`
- [ ] The compiler passes (the `switch` is exhaustive): `pnpm exec tsc -p packages/ai/tsconfig.json --noEmit`

## Pitfalls

- A new kind without its case in `createProposalGenerator` does not compile: do not add a `default` to silence it.
- `AI_PROVIDER` empty means AI off: generation answers 503 and the rest of the API keeps serving. An
  incomplete declaration stops the API from starting, with a message naming the missing variables.
- The provider, the model and the keys are read once at start-up. Changing them needs a restart.
- Tool calling is not portable: forced tool choice differs from one service to another. Prefer JSON text
  validated by `parseGeneratedProposal` unless the protocol guarantees structured output.
- The brief and the grid are third-party text: they reach the model only through `buildPrompt`.
- Never copy real client data into the evaluation dataset or the results folder.
