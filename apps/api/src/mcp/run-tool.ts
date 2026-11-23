import { HttpException, HttpStatus, Logger, NotFoundException } from "@nestjs/common";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { McpAuditService } from "./mcp-audit.service";
import type { McpPrincipal } from "./mcp-principal";
import { MCP_RESPONSE_MAX_CHARS, sanitizeToolOutput } from "./tool-output";

// Adaptateur unique des outils MCP : contrôle d'accès, assainissement, bornes, erreurs propres.

export const MCP_NOT_FOUND_MESSAGE = "Élément introuvable.";
export const MCP_READ_ONLY_MESSAGE =
  "Cette connexion est en lecture seule. Reconnectez l'assistant sans cocher « Lecture seule » pour créer des brouillons.";
export const MCP_UNEXPECTED_MESSAGE = "Une erreur est survenue dans Kessel. Réessayez dans un instant.";
const TRUNCATED_NOTICE = "\n[Réponse tronquée : demandez une page plus petite ou un élément précis.]";

const logger = new Logger("Mcp");

export type McpOutcome = "OK" | "REFUSED_SCOPE" | "REFUSED_ROLE" | "VALIDATION_ERROR" | "NOT_FOUND" | "ERROR";

// Erreur attendue, message destiné au modèle (français, sans détail interne). L'issue sert au journal d'audit.
export class McpToolError extends Error {
  readonly outcome: McpOutcome;

  constructor(message: string, outcome?: McpOutcome) {
    super(message);
    this.outcome = outcome ?? (message === MCP_NOT_FOUND_MESSAGE ? "NOT_FOUND" : "ERROR");
  }
}

export interface RunToolOptions<T> {
  // Outil d'écriture : rôle et portée contrôlés avant tout, une ligne d'audit par appel.
  write?: boolean;
  audit?: McpAuditService;
  // Identifiant de l'objet créé ou modifié, journalisé à la place de tout contenu.
  targetOf?: (result: T) => string | null;
}

// Refus métier d'un service de domaine (400, 403, 409, 422) : leur texte est déjà celui montré par l'interface.
const DOMAIN_REFUSAL_STATUSES: readonly number[] = [
  HttpStatus.BAD_REQUEST,
  HttpStatus.FORBIDDEN,
  HttpStatus.CONFLICT,
  HttpStatus.UNPROCESSABLE_ENTITY,
];

function textResult(text: string, isError = false): CallToolResult {
  return isError ? { isError: true, content: [{ type: "text", text }] } : { content: [{ type: "text", text }] };
}

// Contrôle d'accès des écritures (D-02) : le rôle d'abord (un lecteur est aussi en lecture seule), puis la portée.
function assertCanWrite(principal: McpPrincipal): void {
  if (principal.role === "viewer") throw new McpToolError(MCP_READ_ONLY_MESSAGE, "REFUSED_ROLE");
  if (principal.readOnly) throw new McpToolError(MCP_READ_ONLY_MESSAGE, "REFUSED_SCOPE");
}

// Une exception Nest d'un service de domaine devient une erreur d'outil : introuvable unique, refus métier verbatim.
function toToolError(error: unknown): McpToolError | null {
  if (error instanceof McpToolError) return error;
  if (error instanceof NotFoundException) return new McpToolError(MCP_NOT_FOUND_MESSAGE);
  if (error instanceof HttpException && DOMAIN_REFUSAL_STATUSES.includes(error.getStatus())) {
    const body = error.getResponse();
    const message = typeof body === "string" ? body : (body as { message?: unknown }).message;
    if (typeof message === "string" && message !== "") return new McpToolError(message);
  }
  return null;
}

async function recordAudit(
  options: RunToolOptions<never>,
  principal: McpPrincipal,
  tool: string,
  outcome: McpOutcome,
  targetId: string | null,
): Promise<void> {
  if (!options.write || !options.audit) return;
  try {
    await options.audit.record({
      orgId: principal.orgId,
      userId: principal.userId,
      connectionId: principal.connectionId,
      apiKeyId: principal.apiKeyId,
      tool,
      outcome,
      targetId,
    });
  } catch (error) {
    // L'écriture a déjà eu lieu ou a été refusée : un journal en échec ne change pas la réponse faite à l'assistant.
    logger.error(`Audit de l'outil ${tool} en échec (${error instanceof Error ? error.name : typeof error}).`);
  }
}

export async function runTool<T>(
  principal: McpPrincipal,
  name: string,
  fn: () => Promise<T>,
  opts: RunToolOptions<T> = {},
): Promise<CallToolResult> {
  const startedAt = Date.now();
  let outcome: McpOutcome = "OK";
  let targetId: string | null = null;
  let result: CallToolResult;
  try {
    if (opts.write) assertCanWrite(principal);
    const value = await fn();
    targetId = opts.targetOf?.(value) ?? null;
    const serialized = JSON.stringify(sanitizeToolOutput(value));
    result = textResult(
      serialized.length > MCP_RESPONSE_MAX_CHARS
        ? `${serialized.slice(0, MCP_RESPONSE_MAX_CHARS)}${TRUNCATED_NOTICE}`
        : serialized,
    );
  } catch (error) {
    const expected = toToolError(error);
    if (expected) {
      outcome = expected.outcome;
      result = textResult(expected.message, true);
    } else {
      outcome = "ERROR";
      // Journal sans arguments ni contenu client : le nom de l'outil et la classe d'erreur suffisent.
      logger.error(`Outil ${name} en échec (${error instanceof Error ? error.name : typeof error}).`);
      result = textResult(MCP_UNEXPECTED_MESSAGE, true);
    }
  }
  await recordAudit(opts as RunToolOptions<never>, principal, name, outcome, targetId);
  logger.log({
    event: "mcp.tool.call",
    tool: name,
    connectionId: principal.connectionId,
    orgId: principal.orgId,
    outcome,
    latencyMs: Date.now() - startedAt,
  });
  return result;
}

// Outils de lecture (D-11) : ni écriture, ni accès à un système tiers.
export const READ_TOOL_ANNOTATIONS = { readOnlyHint: true, openWorldHint: false } as const;

// Outils d'écriture (D-11) : brouillons seulement ; destructiveHint déclenche la confirmation du client IA.
export const WRITE_TOOL_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
} as const;
