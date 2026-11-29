import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createProposalGenerator, readAiProviderConfig } from "./ai-provider-config";
import { AnthropicProposalGenerator } from "./providers/anthropic";
import { BedrockProposalGenerator } from "./providers/bedrock";
import { OpenAiCompatibleProposalGenerator } from "./providers/openai-compatible";

const INPUT = { brief: "brief du client", pricing: [], wonExamples: [] };
const KEY = "sk-ant-api03-test";

describe("readAiProviderConfig", () => {
  it("renvoie null quand AI_PROVIDER est absent, vide ou blanc", () => {
    expect(readAiProviderConfig({})).toBeNull();
    expect(readAiProviderConfig({ AI_PROVIDER: "" })).toBeNull();
    expect(readAiProviderConfig({ AI_PROVIDER: "   " })).toBeNull();
  });

  it("ne configure pas l'IA sur la seule clé Anthropic", () => {
    expect(readAiProviderConfig({ ANTHROPIC_API_KEY: KEY, KESSEL_AI_MODEL: "m-1" })).toBeNull();
  });

  it("lit le fournisseur anthropic avec son modèle et sa clé", () => {
    const env = { AI_PROVIDER: "anthropic", KESSEL_AI_MODEL: "m-1", ANTHROPIC_API_KEY: KEY };

    expect(readAiProviderConfig(env)).toEqual({ kind: "anthropic", model: "m-1", apiKey: KEY });
  });

  it("lève le message D-12 quand le modèle manque, sans citer la clé", () => {
    const env = { AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: KEY };

    expect(() => readAiProviderConfig(env)).toThrow(
      "Configuration IA incomplète : AI_PROVIDER=anthropic exige KESSEL_AI_MODEL. Renseignez-les, ou videz AI_PROVIDER pour désactiver l'IA.",
    );
    expect(() => readAiProviderConfig(env)).not.toThrow(KEY);
  });

  it("lève le message D-12 quand la clé est le placeholder de .env.example", () => {
    const env = { AI_PROVIDER: "anthropic", KESSEL_AI_MODEL: "m-1", ANTHROPIC_API_KEY: "changeme-anthropic-api-key" };

    expect(() => readAiProviderConfig(env)).toThrow("exige ANTHROPIC_API_KEY");
  });

  it("lit openai-compatible : sans AI_API_KEY la clé est nulle (Ollama local)", () => {
    const env = { AI_PROVIDER: "openai-compatible", KESSEL_AI_MODEL: "m-2", AI_BASE_URL: "http://localhost:11434/v1" };

    expect(readAiProviderConfig(env)).toEqual({
      kind: "openai-compatible",
      model: "m-2",
      baseUrl: "http://localhost:11434/v1",
      apiKey: null,
    });
  });

  it("lit openai-compatible : clé déclarée conservée, barres obliques finales retirées de l'URL", () => {
    const env = {
      AI_PROVIDER: "openai-compatible",
      KESSEL_AI_MODEL: "m-2",
      AI_BASE_URL: "https://api.example.test/v1//",
      AI_API_KEY: "k-openai",
    };

    expect(readAiProviderConfig(env)).toMatchObject({ baseUrl: "https://api.example.test/v1", apiKey: "k-openai" });
  });

  it("lit bedrock avec son modèle et sa région, sans secret (chaîne d'identifiants AWS)", () => {
    const env = { AI_PROVIDER: "bedrock", KESSEL_AI_MODEL: "m-3", AI_AWS_REGION: "eu-west-3" };

    expect(readAiProviderConfig(env)).toEqual({ kind: "bedrock", model: "m-3", region: "eu-west-3" });
  });

  it("refuse bedrock sans AI_AWS_REGION", () => {
    const env = { AI_PROVIDER: "bedrock", KESSEL_AI_MODEL: "m-3" };

    expect(() => readAiProviderConfig(env)).toThrow("exige AI_AWS_REGION");
  });

  it("refuse openai-compatible sans AI_BASE_URL", () => {
    const env = { AI_PROVIDER: "openai-compatible", KESSEL_AI_MODEL: "m-2" };

    expect(() => readAiProviderConfig(env)).toThrow("exige AI_BASE_URL");
  });

  it("refuse un fournisseur inconnu au lieu de retomber sur un autre", () => {
    expect(() => readAiProviderConfig({ AI_PROVIDER: "gemini", KESSEL_AI_MODEL: "m-1" })).toThrow(
      /AI_PROVIDER=gemini/,
    );
  });
});

describe("createProposalGenerator", () => {
  it("renvoie un générateur qui lève AiUnavailableError quand rien n'est configuré", async () => {
    await expect(createProposalGenerator(null).generate(INPUT)).rejects.toMatchObject({
      name: "AiUnavailableError",
    });
  });

  it("ne signale aucune réponse fournisseur quand rien n'est configuré", async () => {
    let signalled = false;

    await createProposalGenerator(null)
      .generate(INPUT, () => {
        signalled = true;
      })
      .catch(() => undefined);

    expect(signalled).toBe(false);
  });

  it("construit le générateur Anthropic pour la config anthropic", () => {
    const generator = createProposalGenerator({ kind: "anthropic", model: "m-1", apiKey: KEY });

    expect(generator).toBeInstanceOf(AnthropicProposalGenerator);
  });

  it("construit le générateur Bedrock pour la config bedrock", () => {
    const generator = createProposalGenerator({ kind: "bedrock", model: "m-3", region: "eu-west-3" });

    expect(generator).toBeInstanceOf(BedrockProposalGenerator);
  });

  it("construit le générateur openai-compatible pour la config openai-compatible", () => {
    const generator = createProposalGenerator({
      kind: "openai-compatible",
      model: "m-2",
      baseUrl: "http://localhost:11434/v1",
      apiKey: null,
    });

    expect(generator).toBeInstanceOf(OpenAiCompatibleProposalGenerator);
  });
});

// E2 (AI-SPEC) : aucun identifiant de modèle ni repli de modèle dans le code livré de packages/ai/src.
describe("aucun modèle de repli dans packages/ai/src (D-12)", () => {
  const SRC = dirname(fileURLToPath(import.meta.url));
  const MODEL_LITERAL = /["'`](claude-|gpt-|mistral-|anthropic\.|meta\.llama)/;
  // Noms construits par concaténation : ce spec ne les contient pas lui-même.
  const REMOVED_IDENTIFIERS = [["DEFAULT", "AI", "MODEL"].join("_"), ["resolve", "Ai", "Model"].join("")];

  function sourceFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return sourceFiles(path);
      return entry.name.endsWith(".ts") && !entry.name.endsWith(".spec.ts") ? [path] : [];
    });
  }

  const files = sourceFiles(SRC);

  it("parcourt bien des fichiers source", () => {
    expect(files.length).toBeGreaterThan(5);
  });

  it("ne contient aucun littéral d'identifiant de modèle", () => {
    const offenders = files.filter((file) => MODEL_LITERAL.test(readFileSync(file, "utf8")));

    expect(offenders).toEqual([]);
  });

  it("ne référence plus le modèle par défaut historique ni sa fonction de résolution", () => {
    const offenders = files.filter((file) => {
      const content = readFileSync(file, "utf8");
      return REMOVED_IDENTIFIERS.some((name) => content.includes(name));
    });

    expect(offenders).toEqual([]);
  });
});
