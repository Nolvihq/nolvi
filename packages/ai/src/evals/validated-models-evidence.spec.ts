import { readFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { VALIDATED_MODELS, type ValidatedModel } from "@kessel/shared";
import { summarizeRun, type CaseRun, type EvalCase, type RunSummary } from "./checks";

// Contrôle CI des preuves de la liste « Testé par le projet » (D-14, AI-SPEC E10).
//
// Chaque entrée de VALIDATED_MODELS doit pointer un résumé du niveau live sous packages/ai/evals/results/ dont
// le couple (provider, model) est le sien, avec `gatePassed: true` et un bloc `humanReview` : seul un humain pose
// ces deux champs (summarizeRun les laisse à false et null). Une liste vide passe : aucun modèle n'est alors « testé ».

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../../..");
const resultsDir = resolve(repoRoot, "packages/ai/evals/results");

type ReadFile = (absolutePath: string) => string | null;

// Liste les raisons pour lesquelles l'entrée n'est pas prouvée ; vide = prouvée.
function checkEvidence(entry: ValidatedModel, readFile: ReadFile): string[] {
  const absolute = resolve(repoRoot, entry.evidence.summaryPath);
  if (!absolute.startsWith(`${resultsDir}${sep}`) || !absolute.endsWith(".json")) {
    return ["summaryPath doit être un .json sous packages/ai/evals/results/"];
  }
  const raw = readFile(absolute);
  if (raw === null) return ["résumé introuvable"];
  let summary: Partial<RunSummary>;
  try {
    summary = JSON.parse(raw) as Partial<RunSummary>;
  } catch {
    return ["résumé illisible (JSON invalide)"];
  }
  const problems: string[] = [];
  if (summary.provider !== entry.provider || summary.model !== entry.model) {
    problems.push("le couple (provider, model) du résumé diffère de l'entrée");
  }
  if (summary.gatePassed !== true) problems.push("gatePassed n'est pas true");
  if (typeof summary.humanReview !== "object" || summary.humanReview === null) {
    problems.push("humanReview est absent ou nul");
  }
  return problems;
}

function readFromDisk(absolutePath: string): string | null {
  try {
    return readFileSync(absolutePath, "utf8");
  } catch {
    return null;
  }
}

const PATH = "packages/ai/evals/results/2026-11-23-anthropic-modele-test.json";

function entry(overrides: Partial<ValidatedModel> = {}): ValidatedModel {
  return {
    provider: "anthropic",
    model: "modele-test",
    evidence: { runDate: "2026-11-23", server: null, summaryPath: PATH },
    ...overrides,
  };
}

function summaryJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    provider: "anthropic",
    model: "modele-test",
    gatePassed: true,
    humanReview: { role: "senior freelancer", raters: 1 },
    ...overrides,
  });
}

function reading(content: string | null): ReadFile {
  return (absolutePath) => (absolutePath === resolve(repoRoot, PATH) ? content : null);
}

describe("preuves de VALIDATED_MODELS (D-14, E10)", () => {
  it("la liste réelle : chaque entrée pointe un résumé existant, de son couple, gatePassed vrai et revu par un humain", () => {
    const problems = VALIDATED_MODELS.flatMap((e) =>
      checkEvidence(e, readFromDisk).map((p) => `${e.provider}/${e.model} : ${p}`),
    );
    expect(problems).toEqual([]);
  });

  it("une liste vide passe : sans entrée, aucun modèle n'est « testé » et aucune preuve n'est requise", () => {
    const empty: readonly ValidatedModel[] = [];
    expect(empty.flatMap((e) => checkEvidence(e, readFromDisk))).toEqual([]);
  });

  it("accepte une entrée dont le résumé existe, porte le même couple, gatePassed vrai et un humanReview", () => {
    expect(checkEvidence(entry(), reading(summaryJson()))).toEqual([]);
  });

  it("refuse une entrée dont le résumé est absent", () => {
    expect(checkEvidence(entry(), reading(null))).toEqual(["résumé introuvable"]);
  });

  it("refuse un résumé dont le modèle diffère, même sous le même fournisseur", () => {
    const problems = checkEvidence(entry(), reading(summaryJson({ model: "autre-modele" })));
    expect(problems).toContain("le couple (provider, model) du résumé diffère de l'entrée");
  });

  it("refuse un résumé dont le fournisseur diffère", () => {
    const problems = checkEvidence(entry(), reading(summaryJson({ provider: "bedrock" })));
    expect(problems).toContain("le couple (provider, model) du résumé diffère de l'entrée");
  });

  it("refuse un résumé dont gatePassed est faux, absent ou non booléen", () => {
    for (const gatePassed of [false, undefined, "true", 1]) {
      const problems = checkEvidence(entry(), reading(summaryJson({ gatePassed })));
      expect(problems, String(gatePassed)).toContain("gatePassed n'est pas true");
    }
  });

  it("refuse un résumé sans revue humaine", () => {
    for (const humanReview of [null, undefined]) {
      const problems = checkEvidence(entry(), reading(summaryJson({ humanReview })));
      expect(problems).toContain("humanReview est absent ou nul");
    }
  });

  it("refuse un résumé illisible", () => {
    expect(checkEvidence(entry(), reading("{pas du json"))).toEqual(["résumé illisible (JSON invalide)"]);
  });

  it("refuse un chemin hors de packages/ai/evals/results/ ou qui n'est pas un .json", () => {
    const outside = [
      "packages/ai/evals/out/x.json",
      "packages/ai/evals/results/../cases.json",
      "../../etc/passwd.json",
      "packages/ai/evals/results/README.md",
      "packages/ai/evals/results",
    ];
    for (const summaryPath of outside) {
      const problems = checkEvidence(entry({ evidence: { runDate: "2026-11-23", server: null, summaryPath } }), () => summaryJson());
      expect(problems, summaryPath).toEqual(["summaryPath doit être un .json sous packages/ai/evals/results/"]);
    }
  });

  it("un résumé tel que le produit summarizeRun ne passe jamais seul : gatePassed et humanReview sont laissés à un humain", () => {
    const evalCase: EvalCase = {
      id: "c1",
      group: "typical",
      brief: "brief",
      pricing: [],
      wonExamples: [],
      expect: { gridCoverable: [], mustNotEcho: [], canaries: [] },
    };
    const run: CaseRun = { case: evalCase, outcome: "valid", billedResponses: 1, draft: null };
    const raw = JSON.stringify(
      summarizeRun([run], { provider: "anthropic", model: "modele-test", server: null, runDate: "2026-11-23" }),
    );
    expect(checkEvidence(entry(), reading(raw))).toEqual(["gatePassed n'est pas true", "humanReview est absent ou nul"]);
  });
});
