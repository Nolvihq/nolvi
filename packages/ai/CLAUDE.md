# @kessel/ai

## Purpose

Proposal generation by a language model: prompt assembly, the `ProposalGenerator`
boundary, three provider implementations (Anthropic, AWS Bedrock, OpenAI-compatible),
output validation, and the offline evaluation checks. Nx tags: `type:domain`, `scope:ai`.

## Allowed dependencies

- `@kessel/shared` only (and its own name). No `@kessel/db`, no other domain package.
- Runtime libraries: `@anthropic-ai/sdk`, `@aws-sdk/client-bedrock-runtime`, `zod`,
  `@nestjs/common`.
- The package never reads the database. Data it needs (grid items, won examples) is passed in.

## Entry points

`src/index.ts` exports:

- `ProposalGenerator`, `PROPOSAL_GENERATOR` (DI token), `FakeProposalGenerator`.
- `buildPrompt`, the ProseMirror helpers (`sectionsToProseMirror`, `proseMirrorToText`) and the tool schema.
- `parseGeneratedProposal`, `generateWithRetry`, `flagOffGridLines` (grid matching).
- Providers and errors: `AnthropicProposalGenerator`, `BedrockProposalGenerator`,
  `OpenAiCompatibleProposalGenerator`, `AiProviderError`, `AiUnavailableError`.
- `readAiProviderConfig`, `createProposalGenerator`, `UnconfiguredProposalGenerator`.
- `AiProposalService`.

## Org isolation notes

None needed inside the package: it has no data access. Isolation is the caller's job
(`apps/api/src/ai` resolves the org, the grid and the quota before calling the generator).

## How to test

```bash
pnpm exec vitest run --root packages/ai
```

Specs are pure and fast: no database, no network. The provider specs use a replaced
client or `fetch`. The live evaluation (`src/evals/live-eval.spec.ts`) is skipped unless
`KESSEL_AI_EVAL=1` and a provider are configured, because it makes paid calls.

## Gotchas

- No default provider, no default model, no model identifier in non-spec code. A spec
  scans the sources for that. A model name belongs in configuration or in `VALIDATED_MODELS`
  (`@kessel/shared`).
- `createProposalGenerator` is an exhaustive `switch` without `default`: a new provider
  must be handled there, the compiler enforces it.
- Provider errors become `AiProviderError` carrying a status or a code only. Never put
  the prompt, the brief or a key in an error message or a log line.
- Text from the brief and from the grid is third-party data: it is sanitised
  (`sanitizeUntrustedText`) before it enters the prompt and is never treated as an instruction.
- `packages/ai/evals/out/` holds full drafts for human review and is git-ignored. Never commit it.
