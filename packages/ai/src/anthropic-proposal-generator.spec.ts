import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnthropicProposalGenerator } from "./anthropic-proposal-generator";
import { MalformedModelOutputError } from "./generated-proposal";
import { GENERATE_TOOL } from "./proposal-tool-schema";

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
  const generator = new AnthropicProposalGenerator();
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
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-real-looking-key");
    const create = vi.fn().mockResolvedValue(toolReply(VALID_PROPOSAL));
    const onProviderResponse = vi.fn();

    const result = await generatorWith(create).generate(INPUT, onProviderResponse);

    expect(result).toEqual(VALID_PROPOSAL);
    expect(create).toHaveBeenCalledTimes(1);
    expect(onProviderResponse).toHaveBeenCalledTimes(1);
  });

  it("(b) réessaie une fois après une réponse texte seule puis accepte la réponse valide", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-real-looking-key");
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
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-real-looking-key");
    const create = vi.fn().mockResolvedValue(textReply);
    const onProviderResponse = vi.fn();

    await expect(generatorWith(create).generate(INPUT, onProviderResponse)).rejects.toBeInstanceOf(
      MalformedModelOutputError,
    );

    expect(create).toHaveBeenCalledTimes(2);
    expect(onProviderResponse).toHaveBeenCalledTimes(2);
  });

  it("(d) lève MalformedModelOutputError quand quoteLines est vide deux fois", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-real-looking-key");
    const create = vi.fn().mockResolvedValue(toolReply({ ...VALID_PROPOSAL, quoteLines: [] }));

    await expect(generatorWith(create).generate(INPUT)).rejects.toBeInstanceOf(MalformedModelOutputError);

    expect(create).toHaveBeenCalledTimes(2);
  });

  it("(e) laisse remonter une erreur de transport sans réessai ni signal de facturation", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-real-looking-key");
    const transport = Object.assign(new Error("connexion refusée"), { status: 503 });
    const create = vi.fn().mockRejectedValue(transport);
    const onProviderResponse = vi.fn();

    const failure = await generatorWith(create)
      .generate(INPUT, onProviderResponse)
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(MalformedModelOutputError);
    expect(create).toHaveBeenCalledTimes(1);
    expect(onProviderResponse).not.toHaveBeenCalled();
  });

  it("(f) présente comme mal formée une sortie dont le 2e essai échoue en transport après un 1er essai mal formé", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-real-looking-key");
    const create = vi
      .fn()
      .mockResolvedValueOnce(textReply)
      .mockRejectedValueOnce(Object.assign(new Error("coupure"), { status: 529 }));

    await expect(generatorWith(create).generate(INPUT)).rejects.toBeInstanceOf(MalformedModelOutputError);

    expect(create).toHaveBeenCalledTimes(2);
  });

  it("(g) envoie un tool_choice automatique, l'outil emit_proposal et le brief seul dans le message user", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-real-looking-key");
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
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-real-looking-key");
    const create = vi
      .fn()
      .mockResolvedValue(toolReply({ ...VALID_PROPOSAL, status: "SENT", orgId: "org-pirate" }));

    const result = await generatorWith(create).generate(INPUT);

    expect(result).toEqual(VALID_PROPOSAL);
    expect(result).not.toHaveProperty("status");
    expect(result).not.toHaveProperty("orgId");
  });

  it("ne signale rien quand la clé est absente (aucun appel fournisseur)", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const generator = new AnthropicProposalGenerator();
    const onProviderResponse = vi.fn();

    await expect(generator.generate(INPUT, onProviderResponse)).rejects.toMatchObject({
      name: "AiUnavailableError",
    });

    expect(onProviderResponse).not.toHaveBeenCalled();
  });
});
