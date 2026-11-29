import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpI18n } from "./mcp-tool-context";
import type { McpPrincipal } from "./mcp-principal";
import { runTool } from "./run-tool";
import { MCP_FIELD_MAX_CHARS, MCP_RESPONSE_MAX_CHARS } from "./tool-output";

// Tests unitaires de runTool : aucun conteneur, le traducteur et le principal sont des faux minimaux.

const i18n: McpI18n = {
  locale: "fr",
  t: (key) => key,
  refusal: () => "refus",
};

const principal: McpPrincipal = {
  kind: "api_key",
  orgId: "org-1",
  userId: null,
  role: "owner",
  readOnly: false,
  apiKeyId: null,
  connectionId: null,
  clientId: null,
  locale: "fr",
};

interface TruncatedEnvelope {
  truncated: boolean;
  notice: string;
  partial: string;
}

// Chaque champ est plafonné à MCP_FIELD_MAX_CHARS par l'assainisseur : un résultat trop long est donc une liste de champs.
function manyFields(fieldChars: number, unit: string): string[] {
  const field = unit.repeat(fieldChars);
  const count = Math.ceil((MCP_RESPONSE_MAX_CHARS * 1.5) / (field.length + 3));
  return Array.from({ length: count }, () => field);
}

function textOf(result: Awaited<ReturnType<typeof runTool>>): string {
  const first = result.content[0];
  if (first?.type !== "text") throw new Error("contenu non textuel");
  return first.text;
}

describe("runTool : troncature et résultat vide (05 IN-03)", () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rend un JSON valide d'au plus MCP_RESPONSE_MAX_CHARS caractères quand le résultat est trop long", async () => {
    // Arrange
    const value = manyFields(MCP_FIELD_MAX_CHARS, "x");

    // Act
    const result = await runTool(i18n, principal, "liste", async () => value);

    // Assert
    const text = textOf(result);
    const envelope = JSON.parse(text) as TruncatedEnvelope;
    expect(result.isError).toBeFalsy();
    expect(envelope.truncated).toBe(true);
    expect(envelope.notice).toBe("errors.truncated");
    expect(typeof envelope.partial).toBe("string");
    expect(text.length).toBeLessThanOrEqual(MCP_RESPONSE_MAX_CHARS);
  });

  it.each([0, 1, 2, 3, 4, 5, 6, 7])(
    "ne coupe jamais une paire de substitution (décalage %i)",
    async (offset) => {
      // Arrange : le décalage déplace la coupure d'un caractère à chaque cas, une paire finit par la croiser.
      const value = ["x".repeat(offset), ...manyFields(MCP_FIELD_MAX_CHARS, "😀")];

      // Act
      const result = await runTool(i18n, principal, "liste", async () => value);

      // Assert
      const text = textOf(result);
      const envelope = JSON.parse(text) as TruncatedEnvelope;
      const lastUnit = envelope.partial.charCodeAt(envelope.partial.length - 1);
      expect(lastUnit >= 0xd800 && lastUnit <= 0xdbff).toBe(false);
      expect(text.length).toBeLessThanOrEqual(MCP_RESPONSE_MAX_CHARS);
    },
  );

  it("garde le plafond quand l'échappement allonge le préfixe (guillemets)", async () => {
    // Arrange
    const value = manyFields(MCP_FIELD_MAX_CHARS, '"');

    // Act
    const result = await runTool(i18n, principal, "liste", async () => value);

    // Assert
    const text = textOf(result);
    expect(() => JSON.parse(text)).not.toThrow();
    expect(text.length).toBeLessThanOrEqual(MCP_RESPONSE_MAX_CHARS);
  });

  it("rend le texte null, sans erreur, quand l'outil renvoie undefined", async () => {
    // Act
    const result = await runTool(i18n, principal, "vide", async () => undefined);

    // Assert
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toBe("null");
  });

  it("rend tel quel le JSON assaini d'un résultat sous le plafond", async () => {
    // Arrange
    const value = { nom: "Dupont\u200BSARL", total: 3 };

    // Act
    const result = await runTool(i18n, principal, "fiche", async () => value);

    // Assert
    expect(textOf(result)).toBe(JSON.stringify({ nom: "DupontSARL", total: 3 }));
  });
});
