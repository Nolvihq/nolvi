import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MalformedModelOutputError } from "../generated-proposal";
import { AiProviderError } from "./errors";
import { OpenAiCompatibleProposalGenerator, readChatContent } from "./openai-compatible";

const VALID_PROPOSAL = {
  scope: "Refonte du site",
  deliverables: ["Maquettes"],
  effortNotes: "10 jours",
  bodySections: [{ heading: "Périmètre", paragraphs: ["Texte"], bullets: ["Point"] }],
  quoteLines: [{ description: "Journée de conception", quantity: 2, unitPrice: 650 }],
};

const INPUT = { brief: "brief du client", pricing: [], wonExamples: [] };
const BASE_URL = "https://llm.example.test/v1";

const chatBody = (content: string | null, finishReason = "stop") => ({
  choices: [{ message: { role: "assistant", content }, finish_reason: finishReason }],
});
const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const okWith = (content: string) => jsonResponse(chatBody(content));

function generator(apiKey: string | null = "k-test"): OpenAiCompatibleProposalGenerator {
  return new OpenAiCompatibleProposalGenerator({ baseUrl: BASE_URL, model: "m-1", apiKey });
}

describe("OpenAiCompatibleProposalGenerator.generate", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renvoie la proposition d'un contenu JSON valide et envoie la requête attendue", async () => {
    fetchMock.mockResolvedValue(okWith(JSON.stringify(VALID_PROPOSAL)));
    const onProviderResponse = vi.fn();

    const result = await generator().generate(INPUT, onProviderResponse);

    expect(result).toEqual(VALID_PROPOSAL);
    expect(onProviderResponse).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${BASE_URL}/chat/completions`);
    expect(init.method).toBe("POST");
    expect(init.signal).toBeDefined();
    const body = JSON.parse(init.body as string) as {
      model: string;
      response_format: unknown;
      max_tokens: number;
      messages: { role: string; content: string }[];
    };
    expect(body.model).toBe("m-1");
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.max_tokens).toBe(4096);
    expect(body.messages[0].role).toBe("system");
    expect(body.messages[0].content).toContain("JSON");
    expect(body.messages[1]).toEqual({ role: "user", content: "brief du client" });
  });

  it("envoie l'en-tête Authorization seulement quand une clé est déclarée", async () => {
    fetchMock.mockImplementation(async () => okWith(JSON.stringify(VALID_PROPOSAL)));

    await generator("k-test").generate(INPUT);
    await generator(null).generate(INPUT);

    const withKey = (fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
    const withoutKey = (fetchMock.mock.calls[1][1] as RequestInit).headers as Record<string, string>;
    expect(withKey.Authorization).toBe("Bearer k-test");
    expect(withoutKey).not.toHaveProperty("Authorization");
  });

  it("valide un contenu en clôture markdown précédé de prose", async () => {
    const fenced = `Voici la proposition :\n\`\`\`json\n${JSON.stringify(VALID_PROPOSAL)}\n\`\`\``;
    fetchMock.mockResolvedValue(okWith(fenced));

    await expect(generator().generate(INPUT)).resolves.toEqual(VALID_PROPOSAL);
  });

  it.each([401, 429, 503])(
    "convertit un statut %i en AiProviderError sans signal de facturation ni réessai",
    async (status) => {
      fetchMock.mockResolvedValue(jsonResponse({ error: { message: "clé sk-secret refusée" } }, status));
      const onProviderResponse = vi.fn();

      const failure = await generator()
        .generate(INPUT, onProviderResponse)
        .catch((e: unknown) => e);

      expect(failure).toBeInstanceOf(AiProviderError);
      expect((failure as AiProviderError).code).toBe(status);
      expect((failure as AiProviderError).message).not.toContain("sk-secret");
      expect(onProviderResponse).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it("convertit un rejet réseau en AiProviderError(network_or_timeout)", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    const onProviderResponse = vi.fn();

    const failure = await generator()
      .generate(INPUT, onProviderResponse)
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(AiProviderError);
    expect((failure as AiProviderError).code).toBe("network_or_timeout");
    expect(onProviderResponse).not.toHaveBeenCalled();
  });

  it("convertit un délai dépassé (TimeoutError) en AiProviderError(network_or_timeout)", async () => {
    fetchMock.mockRejectedValue(new DOMException("The operation timed out.", "TimeoutError"));

    const failure = await generator()
      .generate(INPUT)
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(AiProviderError);
    expect((failure as AiProviderError).code).toBe("network_or_timeout");
  });

  it("traite un 200 au corps non JSON comme une erreur fournisseur, sans signal de facturation", async () => {
    fetchMock.mockResolvedValue(new Response("<html>passerelle</html>", { status: 200 }));
    const onProviderResponse = vi.fn();

    const failure = await generator()
      .generate(INPUT, onProviderResponse)
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(AiProviderError);
    expect((failure as AiProviderError).code).toBe(200);
    expect(onProviderResponse).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("lève MalformedModelOutputError après deux contenus JSON invalides, en 2 appels et 2 signaux", async () => {
    fetchMock.mockImplementation(async () => okWith("ceci n'est pas du JSON"));
    const onProviderResponse = vi.fn();

    await expect(generator().generate(INPUT, onProviderResponse)).rejects.toBeInstanceOf(
      MalformedModelOutputError,
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onProviderResponse).toHaveBeenCalledTimes(2);
  });

  it("réessaie une fois après un contenu invalide puis accepte la réponse valide", async () => {
    fetchMock
      .mockResolvedValueOnce(okWith("{ pas fini"))
      .mockResolvedValueOnce(okWith(JSON.stringify(VALID_PROPOSAL)));

    await expect(generator().generate(INPUT)).resolves.toEqual(VALID_PROPOSAL);

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("traite finish_reason length avec un JSON tronqué comme une sortie mal formée", async () => {
    const truncated = JSON.stringify(VALID_PROPOSAL).slice(0, 60);
    fetchMock.mockImplementation(async () => jsonResponse(chatBody(truncated, "length")));

    await expect(generator().generate(INPUT)).rejects.toBeInstanceOf(MalformedModelOutputError);

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("traite un contenu nul comme une sortie mal formée", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(chatBody(null)));

    await expect(generator().generate(INPUT)).rejects.toBeInstanceOf(MalformedModelOutputError);
  });
});

describe("readChatContent", () => {
  it("renvoie le contenu texte du premier choix", () => {
    expect(readChatContent(chatBody("bonjour"))).toBe("bonjour");
  });

  it.each([null, undefined, "texte", {}, { choices: [] }, { choices: [{}] }, { choices: [{ message: { content: 3 } }] }])(
    "renvoie null pour un corps inexploitable (%j)",
    (body) => {
      expect(readChatContent(body)).toBeNull();
    },
  );
});
