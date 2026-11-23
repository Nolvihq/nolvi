import { ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MalformedModelOutputError } from "../generated-proposal";
import { BedrockProposalGenerator } from "./bedrock";
import { AiProviderError } from "./errors";
import { BEDROCK_MAX_ATTEMPTS } from "./limits";

const VALID_PROPOSAL = {
  scope: "Refonte du site",
  deliverables: ["Maquettes"],
  effortNotes: "10 jours",
  bodySections: [{ heading: "Périmètre", paragraphs: ["Texte"], bullets: ["Point"] }],
  quoteLines: [{ description: "Journée de conception", quantity: 2, unitPrice: 650 }],
};

const INPUT = { brief: "brief du client", pricing: [], wonExamples: [] };

const converseReply = (texts: string[], stopReason = "end_turn") => ({
  output: { message: { role: "assistant", content: texts.map((text) => ({ text })) } },
  stopReason,
});

// Le client AWS est remplacé par un double injecté dans le champ client : aucun appel réseau.
function generatorWith(send: ReturnType<typeof vi.fn>): BedrockProposalGenerator {
  const generator = new BedrockProposalGenerator({ region: "eu-west-3", model: "m-3" });
  (generator as unknown as { client: unknown }).client = { send };
  return generator;
}

describe("BedrockProposalGenerator.generate", () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("joint les blocs texte JSON en une proposition et envoie la commande Converse attendue", async () => {
    const json = JSON.stringify(VALID_PROPOSAL);
    const send = vi.fn().mockResolvedValue(converseReply([json.slice(0, 40), json.slice(40)]));
    const onProviderResponse = vi.fn();

    const result = await generatorWith(send).generate(INPUT, onProviderResponse);

    expect(result).toEqual(VALID_PROPOSAL);
    expect(onProviderResponse).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    const [command, options] = send.mock.calls[0] as [ConverseCommand, { abortSignal?: AbortSignal }];
    expect(command).toBeInstanceOf(ConverseCommand);
    expect(command.input.modelId).toBe("m-3");
    expect(command.input.system?.[0]?.text).toContain("JSON");
    expect(command.input.messages?.[0]?.role).toBe("user");
    expect(command.input.messages?.[0]?.content?.[0]?.text).toBe("brief du client");
    expect(command.input.inferenceConfig?.maxTokens).toBe(4096);
    expect(command.input).not.toHaveProperty("toolConfig");
    expect(options.abortSignal).toBeDefined();
  });

  it("valide un texte en clôture markdown précédé de prose", async () => {
    const fenced = `Voici :\n\`\`\`json\n${JSON.stringify(VALID_PROPOSAL)}\n\`\`\``;
    const send = vi.fn().mockResolvedValue(converseReply([fenced]));

    await expect(generatorWith(send).generate(INPUT)).resolves.toEqual(VALID_PROPOSAL);
  });

  it("convertit une ThrottlingException en AiProviderError sans signal de facturation ni réessai", async () => {
    const throttling = Object.assign(new Error("Too many requests, secret-detail"), { name: "ThrottlingException" });
    const send = vi.fn().mockRejectedValue(throttling);
    const onProviderResponse = vi.fn();

    const failure = await generatorWith(send)
      .generate(INPUT, onProviderResponse)
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(AiProviderError);
    expect((failure as AiProviderError).code).toBe("ThrottlingException");
    expect((failure as AiProviderError).message).not.toContain("secret-detail");
    expect(onProviderResponse).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("convertit un délai dépassé en AiProviderError(network_or_timeout)", async () => {
    const send = vi.fn().mockRejectedValue(new DOMException("The operation timed out.", "TimeoutError"));

    const failure = await generatorWith(send)
      .generate(INPUT)
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(AiProviderError);
    expect((failure as AiProviderError).code).toBe("network_or_timeout");
  });

  it("lève MalformedModelOutputError après deux sorties texte non JSON, en 2 envois et 2 signaux", async () => {
    const send = vi.fn().mockResolvedValue(converseReply(["je ne sais pas faire du JSON"]));
    const onProviderResponse = vi.fn();

    await expect(generatorWith(send).generate(INPUT, onProviderResponse)).rejects.toBeInstanceOf(
      MalformedModelOutputError,
    );

    expect(send).toHaveBeenCalledTimes(2);
    expect(onProviderResponse).toHaveBeenCalledTimes(2);
  });

  it("traite stopReason max_tokens comme une sortie mal formée", async () => {
    const truncated = JSON.stringify(VALID_PROPOSAL).slice(0, 60);
    const send = vi.fn().mockResolvedValue(converseReply([truncated], "max_tokens"));

    await expect(generatorWith(send).generate(INPUT)).rejects.toBeInstanceOf(MalformedModelOutputError);

    expect(send).toHaveBeenCalledTimes(2);
  });

  it("traite une réponse sans bloc texte comme une sortie mal formée", async () => {
    const send = vi.fn().mockResolvedValue({ output: undefined, stopReason: "end_turn" });

    await expect(generatorWith(send).generate(INPUT)).rejects.toBeInstanceOf(MalformedModelOutputError);
  });

  it("construit le client dans la région déclarée avec deux tentatives au plus", async () => {
    const generator = new BedrockProposalGenerator({ region: "eu-west-3", model: "m-3" });

    const client = (generator as unknown as {
      getClient(): { config: { region(): Promise<string>; maxAttempts(): Promise<number> } };
    }).getClient();

    await expect(client.config.region()).resolves.toBe("eu-west-3");
    await expect(client.config.maxAttempts()).resolves.toBe(BEDROCK_MAX_ATTEMPTS);
  });
});
