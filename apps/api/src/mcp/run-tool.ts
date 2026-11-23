import { Logger } from "@nestjs/common";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { McpPrincipal } from "./mcp-principal";
import { MCP_RESPONSE_MAX_CHARS, sanitizeToolOutput } from "./tool-output";

// Adaptateur unique des outils MCP : contrôle d'accès, assainissement, bornes, erreurs propres.

export const MCP_NOT_FOUND_MESSAGE = "Élément introuvable.";
export const MCP_READ_ONLY_MESSAGE =
  "Cette connexion est en lecture seule. Reconnectez l'assistant sans cocher « Lecture seule » pour créer des brouillons.";
export const MCP_UNEXPECTED_MESSAGE = "Une erreur est survenue dans Kessel. Réessayez dans un instant.";
const TRUNCATED_NOTICE = "\n[Réponse tronquée : demandez une page plus petite ou un élément précis.]";

const logger = new Logger("Mcp");

// Erreur attendue, message destiné au modèle (français, sans détail interne).
export class McpToolError extends Error {}

export interface RunToolOptions {
  write?: boolean;
}

function textResult(text: string, isError = false): CallToolResult {
  return isError ? { isError: true, content: [{ type: "text", text }] } : { content: [{ type: "text", text }] };
}

export async function runTool<T>(
  principal: McpPrincipal,
  name: string,
  fn: () => Promise<T>,
  opts: RunToolOptions = {},
): Promise<CallToolResult> {
  try {
    if (opts.write && (principal.readOnly || principal.role === "viewer")) {
      throw new McpToolError(MCP_READ_ONLY_MESSAGE);
    }
    const serialized = JSON.stringify(sanitizeToolOutput(await fn()));
    return textResult(
      serialized.length > MCP_RESPONSE_MAX_CHARS
        ? `${serialized.slice(0, MCP_RESPONSE_MAX_CHARS)}${TRUNCATED_NOTICE}`
        : serialized,
    );
  } catch (error) {
    if (error instanceof McpToolError) return textResult(error.message, true);
    // Journal sans arguments ni contenu client : le nom de l'outil et la classe d'erreur suffisent.
    logger.error(`Outil ${name} en échec (${error instanceof Error ? error.name : typeof error}).`);
    return textResult(MCP_UNEXPECTED_MESSAGE, true);
  }
}

// Outils de lecture (D-11) : ni écriture, ni accès à un système tiers.
export const READ_TOOL_ANNOTATIONS = { readOnlyHint: true, openWorldHint: false } as const;
