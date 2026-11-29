import { HttpException, HttpStatus } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ACCOUNT_ERROR_CODE, QUOTE_LINE_MAX_AMOUNT } from "@kessel/shared";
import type { McpI18n, McpToolContext } from "../mcp-tool-context";
import { MCP_NOT_FOUND_MESSAGE, McpToolError } from "../run-tool";
import { McpValidationError } from "../validate-dto";
import type { McpPrincipal } from "../mcp-principal";
import { buildQuoteLines, registerProposalWriteTools, toGenerationError } from "./write-proposals";

// Tests unitaires de buildQuoteLines : aucun conteneur, le contexte est un faux minimal (seule la grille est lue).

const GRID_ID = "11111111-1111-4111-8111-111111111111";
const UNKNOWN_GRID_ID = "22222222-2222-4222-8222-222222222222";

const ctx = {
  proposals: {
    listPricingItems: async () => [{ id: GRID_ID, name: "Journée de conception", unitPrice: "650" }],
  },
} as unknown as McpToolContext;

describe("buildQuoteLines (CR-01)", () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason);
  };

  beforeEach(() => {
    unhandled.length = 0;
    process.on("unhandledRejection", onUnhandled);
  });

  afterEach(() => {
    process.off("unhandledRejection", onUnhandled);
  });

  it("ligne 1 invalide puis ligne 2 sur une grille inconnue : erreur d'outil propre, aucun rejet non géré", async () => {
    const lines = [
      { description: "", quantity: 1, unitPrice: 1 },
      { pricingItemId: UNKNOWN_GRID_ID, description: "x", quantity: 1 },
    ];

    const error = await buildQuoteLines(ctx, "org-1", lines).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(McpToolError);
    expect(error).not.toBeInstanceOf(McpValidationError);
    expect((error as McpToolError).message).toBe(MCP_NOT_FOUND_MESSAGE);
    // Laisse les rejets orphelins éventuels remonter jusqu'à l'événement process.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(unhandled).toEqual([]);
  });

  it("valide les lignes quand toutes les références de grille existent", async () => {
    const result = await buildQuoteLines(ctx, "org-1", [
      { pricingItemId: GRID_ID, description: "ignoré", quantity: 2, unitPrice: 1 },
      { description: "Hébergement", quantity: 1, unitPrice: 30 },
    ]);

    expect(result.map((line) => line.description)).toEqual(["Journée de conception", "Hébergement"]);
    expect(result.map((line) => line.needsReview)).toEqual([false, true]);
  });
});

describe("buildQuoteLines : plafond Decimal(12,2) (WR-04)", () => {
  it("refuse une quantité ou un prix hors plage avant toute écriture", async () => {
    const tooBig = QUOTE_LINE_MAX_AMOUNT + 1;

    const quantity = await buildQuoteLines(ctx, "org-1", [{ description: "x", quantity: tooBig, unitPrice: 1 }]).catch((e: unknown) => e);
    const price = await buildQuoteLines(ctx, "org-1", [{ description: "x", quantity: 1, unitPrice: 1e12 }]).catch((e: unknown) => e);

    expect(quantity).toBeInstanceOf(McpValidationError);
    expect((quantity as McpValidationError).fields).toEqual(["lines.0.quantity"]);
    expect(price).toBeInstanceOf(McpValidationError);
    expect((price as McpValidationError).fields).toEqual(["lines.0.unitPrice"]);
  });

  it("accepte le plafond exact", async () => {
    const result = await buildQuoteLines(ctx, "org-1", [
      { description: "x", quantity: QUOTE_LINE_MAX_AMOUNT, unitPrice: QUOTE_LINE_MAX_AMOUNT },
    ]);

    expect(result).toHaveLength(1);
  });
});

// Faux i18n : t renvoie la clé, seule la langue compte pour la date.
const frI18n = { locale: "fr", t: (key: string) => key, refusal: () => "" } as unknown as McpI18n;

const quotaError = (body: Record<string, unknown>): HttpException =>
  new HttpException({ code: ACCOUNT_ERROR_CODE.QUOTA_EXCEEDED, ...body }, HttpStatus.TOO_MANY_REQUESTS);

describe("toGenerationError (06 IN-07)", () => {
  it("corps de quota complet : message traduisible avec la date en français", () => {
    const result = toGenerationError(
      quotaError({ used: 1, limit: 1, resetAt: "2026-11-30T23:00:00.000Z" }),
      frI18n,
    ) as McpToolError;

    expect(result).toBeInstanceOf(McpToolError);
    expect(result.message).toBe("errors.quota_exceeded");
    expect(result.args).toMatchObject({ used: "1", limit: "1", resetDate: "1er décembre 2026" });
  });

  it.each([
    ["resetAt absent", { used: 1, limit: 1 }],
    ["resetAt illisible", { used: 1, limit: 1, resetAt: "pas une date" }],
    ["used absent", { limit: 1, resetAt: "2026-11-30T23:00:00.000Z" }],
    ["limit non numérique", { used: 1, limit: "beaucoup", resetAt: "2026-11-30T23:00:00.000Z" }],
  ])("%s : l'erreur d'origine est renvoyée, jamais « Invalid Date » ni « undefined »", (_cas, body) => {
    const error = quotaError(body);

    const result = toGenerationError(error, frI18n);

    expect(result).toBe(error);
  });
});

// Faux serveur : enregistre les appels à registerTool pour lire le schéma d'entrée exposé à l'assistant.
function registeredInputKeys(): Record<string, string[]> {
  const keysByTool: Record<string, string[]> = {};
  const server = {
    registerTool: (name: string, config: { inputSchema: { shape: Record<string, unknown> } }) => {
      keysByTool[name] = Object.keys(config.inputSchema.shape);
    },
  };
  registerProposalWriteTools(server as never, {} as McpToolContext, {} as McpPrincipal, frI18n);
  return keysByTool;
}

describe("entrées des outils d'écriture de proposition (05 IN-04)", () => {
  it("generate_proposal_draft n'offre que dealId et brief : la génération ne lit aucun modèle", () => {
    expect(registeredInputKeys().generate_proposal_draft).toEqual(["dealId", "brief"]);
  });

  it("les autres outils d'écriture gardent leurs entrées", () => {
    const keys = registeredInputKeys();

    expect(keys.create_proposal_draft).toEqual(["dealId", "title", "sections", "lines"]);
    expect(keys.update_proposal_draft).toEqual(["proposalId", "title", "sections", "lines"]);
  });
});
