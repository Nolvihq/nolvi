import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MalformedModelOutputError } from "./generated-proposal";
import { MAX_GENERATION_ATTEMPTS, generateWithRetry } from "./generate-with-retry";

const VALID = {
  scope: "Périmètre",
  deliverables: [],
  effortNotes: "",
  bodySections: [],
  quoteLines: [{ description: "Journée", quantity: 1, unitPrice: 650 }],
};
const META = { provider: "anthropic", model: "modele-x" };

describe("generateWithRetry", () => {
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it("limite les essais à 2", () => {
    expect(MAX_GENERATION_ATTEMPTS).toBe(2);
  });

  it("accepte la sortie d'un 1er essai valide sans réessayer", async () => {
    const call = vi.fn().mockResolvedValue(VALID);

    await expect(generateWithRetry(call)).resolves.toEqual(VALID);

    expect(call).toHaveBeenCalledTimes(1);
  });

  it("accepte aussi un JSON texte en clôture markdown", async () => {
    const call = vi.fn().mockResolvedValue("```json\n" + JSON.stringify(VALID) + "\n```");

    await expect(generateWithRetry(call)).resolves.toEqual(VALID);
  });

  it("réessaie une seule fois après une sortie mal formée", async () => {
    const call = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(VALID);

    await expect(generateWithRetry(call)).resolves.toEqual(VALID);

    expect(call).toHaveBeenCalledTimes(2);
  });

  it("ne tente jamais un 3e appel quand les deux sorties sont mal formées", async () => {
    const call = vi.fn().mockResolvedValue("pas du json");

    await expect(generateWithRetry(call)).rejects.toBeInstanceOf(MalformedModelOutputError);

    expect(call).toHaveBeenCalledTimes(2);
  });

  it("ne réessaie pas une erreur de transport et ne la présente pas comme mal formée", async () => {
    const transport = new Error("réseau");
    const call = vi.fn().mockRejectedValue(transport);
    const onProviderResponse = vi.fn();

    await expect(generateWithRetry(call, onProviderResponse)).rejects.toBe(transport);

    expect(call).toHaveBeenCalledTimes(1);
    expect(onProviderResponse).not.toHaveBeenCalled();
  });

  it("présente comme mal formée une panne de transport au 2e essai après un 1er essai mal formé", async () => {
    const call = vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("réseau"));

    await expect(generateWithRetry(call)).rejects.toBeInstanceOf(MalformedModelOutputError);
  });

  it("signale chaque réponse reçue, avant validation", async () => {
    const order: string[] = [];
    const call = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(VALID);

    await generateWithRetry(call, () => order.push("response"), META);

    expect(order).toEqual(["response", "response"]);
  });

  it("journalise un événement par essai avec seulement fournisseur, modèle, essai, résultat et codes", async () => {
    const secretBrief = "BRIEF-CONFIDENTIEL";
    const call = vi
      .fn()
      .mockResolvedValueOnce({ ...VALID, quoteLines: [], scope: secretBrief })
      .mockResolvedValueOnce(VALID);

    await generateWithRetry(call, undefined, META);

    expect(logSpy).toHaveBeenCalledTimes(2);
    expect(logSpy.mock.calls[0][0]).toEqual({
      event: "ai.generate.attempt",
      provider: "anthropic",
      model: "modele-x",
      attempt: 1,
      outcome: "malformed",
      issueCodes: ["too_small"],
    });
    expect(logSpy.mock.calls[1][0]).toMatchObject({ attempt: 2, outcome: "ok", issueCodes: [] });
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain(secretBrief);
  });

  it("journalise provider_error sans contenu pour une erreur de transport", async () => {
    const call = vi.fn().mockRejectedValue(new Error("clé sk-secrète rejetée"));

    await generateWithRetry(call, undefined, META).catch(() => undefined);

    expect(logSpy.mock.calls[0][0]).toMatchObject({ outcome: "provider_error", attempt: 1 });
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain("sk-secrète");
  });
});
