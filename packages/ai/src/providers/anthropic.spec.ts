import Anthropic from "@anthropic-ai/sdk";
import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MalformedModelOutputError } from "../generated-proposal";
import { GENERATE_TOOL } from "../proposal-tool-schema";
import { AnthropicProposalGenerator } from "./anthropic";
import { AiProviderError } from "./errors";
import { ANTHROPIC_SDK_MAX_RETRIES, REQUEST_TIMEOUT_MS } from "./limits";

const VALID_PROPOSAL = {
  scope: "Refonte du site",
  deliverables: ["Maquettes"],
  effortNotes: "10 jours",
  bodySections: [{ heading: "Périmètre", paragraphs: ["Texte"], bullets: ["Point"] }],
  quoteLines: [{ description: "Journée de conception", quantity: 2, unitPrice: 650 }],
};

const toolReply = (input: unknown) => ({
  content: [{ type: "tool_use", id: "tu_1", name: "emit_proposal", input }],
});
const textReply = { content: [{ type: "text", text: "Voici ma proposition, sans outil." }] };

// Le client Anthropic est remplacé par un double : aucun appel réseau.
function generatorWith(create: ReturnType<typeof vi.fn>): AnthropicProposalGenerator {
  const generator = new AnthropicProposalGenerator({ model: "m-1", apiKey: "k" });
  (generator as unknown as { client: unknown }).client = { messages: { create } };
  return generator;
}

const INPUT = { brief: "brief du client", pricing: [], wonExamples: [] };

describe("AnthropicProposalGenerator.generate", () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("(a) renvoie la proposition d'un bloc tool_use valide en un seul appel", async () => {
    const create = vi.fn().mockResolvedValue(toolReply(VALID_PROPOSAL));
    const onProviderResponse = vi.fn();

    const result = await generatorWith(create).generate(INPUT, onProviderResponse);

    expect(result).toEqual(VALID_PROPOSAL);
    expect(create).toHaveBeenCalledTimes(1);
    expect(onProviderResponse).toHaveBeenCalledTimes(1);
  });

  it("(b) réessaie une fois après une réponse texte seule puis accepte la réponse valide", async () => {
    const create = vi
      .fn()
      .mockResolvedValueOnce(textReply)
      .mockResolvedValueOnce(toolReply(VALID_PROPOSAL));
    const onProviderResponse = vi.fn();

    const result = await generatorWith(create).generate(INPUT, onProviderResponse);

    expect(result).toEqual(VALID_PROPOSAL);
    expect(create).toHaveBeenCalledTimes(2);
    expect(onProviderResponse).toHaveBeenCalledTimes(2);
  });

  it("(c) lève MalformedModelOutputError après deux réponses sans bloc outil, en exactement 2 appels", async () => {
    const create = vi.fn().mockResolvedValue(textReply);
    const onProviderResponse = vi.fn();

    await expect(generatorWith(create).generate(INPUT, onProviderResponse)).rejects.toBeInstanceOf(
      MalformedModelOutputError,
    );

    expect(create).toHaveBeenCalledTimes(2);
    expect(onProviderResponse).toHaveBeenCalledTimes(2);
  });

  it("(d) lève MalformedModelOutputError quand quoteLines est vide deux fois", async () => {
    const create = vi.fn().mockResolvedValue(toolReply({ ...VALID_PROPOSAL, quoteLines: [] }));

    await expect(generatorWith(create).generate(INPUT)).rejects.toBeInstanceOf(MalformedModelOutputError);

    expect(create).toHaveBeenCalledTimes(2);
  });

  it("(e) laisse remonter une erreur de transport sans réessai ni signal de facturation", async () => {
    const transport = Anthropic.APIError.generate(503, undefined, "service indisponible", new Headers());
    const create = vi.fn().mockRejectedValue(transport);
    const onProviderResponse = vi.fn();

    const failure = await generatorWith(create)
      .generate(INPUT, onProviderResponse)
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(AiProviderError);
    expect((failure as AiProviderError).code).toBe(503);
    expect(failure).not.toBeInstanceOf(MalformedModelOutputError);
    expect(create).toHaveBeenCalledTimes(1);
    expect(onProviderResponse).not.toHaveBeenCalled();
  });

  it("(f) présente comme mal formée une sortie dont le 2e essai échoue en transport après un 1er essai mal formé", async () => {
    const create = vi
      .fn()
      .mockResolvedValueOnce(textReply)
      .mockRejectedValueOnce(Anthropic.APIError.generate(529, undefined, "surcharge", new Headers()));

    await expect(generatorWith(create).generate(INPUT)).rejects.toBeInstanceOf(MalformedModelOutputError);

    expect(create).toHaveBeenCalledTimes(2);
  });

  it("(g) envoie un tool_choice automatique, l'outil emit_proposal et le brief seul dans le message user", async () => {
    const create = vi.fn().mockResolvedValue(toolReply(VALID_PROPOSAL));

    await generatorWith(create).generate(INPUT);

    const request = create.mock.calls[0][0] as {
      tool_choice: unknown;
      tools: unknown[];
      system: string;
      messages: unknown[];
    };
    expect(request.tool_choice).toEqual({ type: "auto" });
    expect(request.tools).toEqual([GENERATE_TOOL]);
    expect(request.system).toContain("emit_proposal");
    expect(request.system).not.toContain("brief du client");
    expect(request.messages).toEqual([{ role: "user", content: "brief du client" }]);
  });

  it("(h) retire les clés inconnues d'un tool_use.input (status, orgId)", async () => {
    const create = vi
      .fn()
      .mockResolvedValue(toolReply({ ...VALID_PROPOSAL, status: "SENT", orgId: "org-pirate" }));

    const result = await generatorWith(create).generate(INPUT);

    expect(result).toEqual(VALID_PROPOSAL);
    expect(result).not.toHaveProperty("status");
    expect(result).not.toHaveProperty("orgId");
  });

  it("(i) ne lit que le bloc nommé emit_proposal : un autre appel d'outil, même valide, est ignoré", async () => {
    const otherTool = { type: "tool_use", id: "tu_0", name: "autre_outil", input: { ...VALID_PROPOSAL, scope: "Autre" } };
    const emit = { type: "tool_use", id: "tu_1", name: "emit_proposal", input: VALID_PROPOSAL };
    const create = vi.fn().mockResolvedValue({ content: [otherTool, emit] });

    const result = await generatorWith(create).generate(INPUT);

    expect(result).toEqual(VALID_PROPOSAL);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("envoie le modèle déclaré dans la requête", async () => {
    const create = vi.fn().mockResolvedValue(toolReply(VALID_PROPOSAL));

    await generatorWith(create).generate(INPUT);

    expect((create.mock.calls[0][0] as { model: string }).model).toBe("m-1");
  });

  it("convertit une APIError 401 en AiProviderError(401), sans signal de facturation ni réessai", async () => {
    const create = vi
      .fn()
      .mockRejectedValue(Anthropic.APIError.generate(401, undefined, "clé refusée sk-ant-secret", new Headers()));
    const onProviderResponse = vi.fn();

    const failure = await generatorWith(create)
      .generate(INPUT, onProviderResponse)
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(AiProviderError);
    expect((failure as AiProviderError).code).toBe(401);
    expect((failure as AiProviderError).message).not.toContain("sk-ant-secret");
    expect(onProviderResponse).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("convertit un délai dépassé du client en AiProviderError(network_or_timeout)", async () => {
    const create = vi.fn().mockRejectedValue(new Anthropic.APIConnectionTimeoutError());

    const failure = await generatorWith(create)
      .generate(INPUT)
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(AiProviderError);
    expect((failure as AiProviderError).code).toBe("network_or_timeout");
  });

  it("construit le client avec la clé injectée, un réessai SDK et un délai de 120 s", () => {
    const generator = new AnthropicProposalGenerator({ model: "m-1", apiKey: "k-injectee" });

    const client = (generator as unknown as { getClient(): Anthropic }).getClient();

    expect(client.apiKey).toBe("k-injectee");
    expect(client.maxRetries).toBe(ANTHROPIC_SDK_MAX_RETRIES);
    expect(client.timeout).toBe(REQUEST_TIMEOUT_MS);
  });
});
