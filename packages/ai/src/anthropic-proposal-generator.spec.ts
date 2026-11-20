import { afterEach, describe, expect, it, vi } from "vitest";
import { AnthropicProposalGenerator } from "./anthropic-proposal-generator";

// Le client Anthropic est remplacé par un double : aucun appel réseau.
function generatorWithReply(content: unknown[]): AnthropicProposalGenerator {
  const generator = new AnthropicProposalGenerator();
  (generator as unknown as { client: unknown }).client = {
    messages: { create: vi.fn().mockResolvedValue({ content }) },
  };
  return generator;
}

const INPUT = { brief: "brief", pricing: [], wonExamples: [] };

describe("AnthropicProposalGenerator.generate : onProviderResponse", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("signale la réponse du fournisseur même si elle n'a pas de bloc tool_use (appel facturé)", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-real-looking-key");
    const generator = generatorWithReply([{ type: "text", text: "pas d'outil" }]);
    const onProviderResponse = vi.fn();

    await expect(generator.generate(INPUT, onProviderResponse)).rejects.toThrow("tool_use");

    expect(onProviderResponse).toHaveBeenCalledTimes(1);
  });

  it("ne signale rien quand la clé est absente (aucun appel fournisseur)", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const generator = new AnthropicProposalGenerator();
    const onProviderResponse = vi.fn();

    await expect(generator.generate(INPUT, onProviderResponse)).rejects.toThrow("ANTHROPIC_API_KEY");

    expect(onProviderResponse).not.toHaveBeenCalled();
  });
});
