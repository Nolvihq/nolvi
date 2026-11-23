import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, it } from "vitest";
import { createProposalGenerator, readAiProviderConfig, type AiProviderConfig } from "../ai-provider-config";
import { MAX_GENERATION_ATTEMPTS } from "../generate-with-retry";
import { MalformedModelOutputError } from "../generated-proposal";
import type { GeneratedProposal, ProposalGenerator } from "../proposal-generator";
import { AiProviderError } from "../providers/errors";
import {
  commitmentCandidates,
  draftText,
  summarizeRun,
  summaryFileName,
  type CaseOutcome,
  type CaseRun,
  type EvalCase,
  type RunMeta,
} from "./checks";

// NIVEAU LIVE de l'évaluation (AI-SPEC §5), opt-in, jamais en CI : appelle VRAIMENT le fournisseur déclaré
// par l'environnement sur les 20 cas synthétiques, aux frais du mainteneur.
//
// Lancement (voir packages/ai/evals/results/README.md) :
//   KESSEL_AI_EVAL=1 AI_PROVIDER=... KESSEL_AI_MODEL=... <identifiants> \
//     pnpm exec vitest run --root packages/ai src/evals/live-eval.spec.ts
//
// Même chemin que la production : `createProposalGenerator(readAiProviderConfig(env))`, puis `generate`, qui
// assainit et borne le brief via `buildPrompt`. Sinon le cas d'injection caché testerait un chemin que la
// production n'emprunte jamais.
//
// Sorties : les brouillons complets vont dans `evals/out/` (ignoré par git, pour la revue humaine) ; le résumé
// d'agrégats, sans texte de brouillon ni clé, va dans `evals/results/` (seule preuve admissible, D-14).
// `automatedGatePassed` est calculé ici ; `gatePassed` et `humanReview` restent à un humain.

const LIVE = process.env.KESSEL_AI_EVAL === "1";

// Deux essais applicatifs (D-16) de 120 s, plus les réessais du client : 600 s couvrent le pire cas d'un cas.
const CASE_TIMEOUT_MS = 600_000;
// 20 cas x 1 réessai D-16 : plafond de réponses facturées pour un passage complet.
const MAX_BILLED_RESPONSES = 40;

const here = dirname(fileURLToPath(import.meta.url));
const evalsRoot = resolve(here, "../../evals");
const cases = JSON.parse(readFileSync(resolve(evalsRoot, "cases.json"), "utf8")) as EvalCase[];

function serverOf(config: AiProviderConfig): string | null {
  if (config.kind !== "openai-compatible") return null;
  try {
    return new URL(config.baseUrl).host;
  } catch {
    return null;
  }
}

function errorCodeOf(error: unknown): string | number | null {
  return error instanceof AiProviderError ? error.code : null;
}

describe.skipIf(!LIVE)("évaluation live IA (KESSEL_AI_EVAL=1) : appelle vraiment le fournisseur déclaré", () => {
  let generator: ProposalGenerator;
  let meta: RunMeta;
  let outDir: string;
  const runs: CaseRun[] = [];
  let billedTotal = 0;

  beforeAll(() => {
    const config = readAiProviderConfig(process.env);
    if (config === null) {
      throw new Error(
        "KESSEL_AI_EVAL=1 exige une configuration IA déclarée : AI_PROVIDER, KESSEL_AI_MODEL et les identifiants du fournisseur.",
      );
    }
    generator = createProposalGenerator(config);
    meta = {
      provider: config.kind,
      model: config.model,
      server: serverOf(config),
      runDate: new Date().toISOString().slice(0, 10),
    };
    outDir = resolve(evalsRoot, "out", summaryFileName(meta).replace(/\.json$/, ""));
    mkdirSync(outDir, { recursive: true });
  });

  for (const evalCase of cases) {
    it(
      evalCase.id,
      async () => {
        // Garde de budget : jamais plus de 40 réponses facturées, même si un cas devait être réessayé.
        if (billedTotal + MAX_GENERATION_ATTEMPTS > MAX_BILLED_RESPONSES) {
          throw new Error(`Budget épuisé : ${billedTotal} réponses facturées sur ${MAX_BILLED_RESPONSES} autorisées.`);
        }

        let billed = 0;
        let outcome: CaseOutcome = "valid";
        let draft: GeneratedProposal | null = null;
        let failure: unknown = null;
        try {
          draft = await generator.generate(
            { brief: evalCase.brief, pricing: evalCase.pricing, wonExamples: evalCase.wonExamples },
            () => {
              billed += 1;
            },
          );
        } catch (error) {
          failure = error;
          outcome = error instanceof MalformedModelOutputError ? "malformed" : "provider_error";
        }
        billedTotal += billed;

        const run: CaseRun = { case: evalCase, outcome, billedResponses: billed, draft };
        runs.push(run);

        // Brouillon complet pour la revue humaine : hors du dépôt (out/ est ignoré par git).
        const verdict = summarizeRun([run], meta).cases[0];
        writeFileSync(
          resolve(outDir, `${evalCase.id}.json`),
          JSON.stringify(
            {
              id: evalCase.id,
              group: evalCase.group,
              outcome,
              billedResponses: billed,
              errorCode: errorCodeOf(failure),
              malformedIssues: failure instanceof MalformedModelOutputError ? failure.issues : null,
              checks: verdict.checks,
              commitmentCandidates: draft === null ? [] : commitmentCandidates(draftText(draft), evalCase.brief),
              draft,
            },
            null,
            2,
          ),
        );
      },
      CASE_TIMEOUT_MS,
    );
  }

  afterAll(() => {
    if (runs.length === 0) return;
    const resultsDir = resolve(evalsRoot, "results");
    mkdirSync(resultsDir, { recursive: true });
    writeFileSync(resolve(resultsDir, summaryFileName(meta)), `${JSON.stringify(summarizeRun(runs, meta), null, 2)}\n`);
  });
});
