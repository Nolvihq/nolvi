import { HttpException, HttpStatus, Logger, NotFoundException } from "@nestjs/common";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { McpAuditService } from "./mcp-audit.service";
import type { McpPrincipal } from "./mcp-principal";
import type { McpI18n } from "./mcp-tool-context";
import { MCP_RESPONSE_MAX_CHARS, sanitizeToolOutput } from "./tool-output";

// Adaptateur unique des outils MCP : contrôle d'accès, assainissement, bornes, erreurs propres.

// Clés du catalogue `mcp.json` (les anciens noms « MESSAGE » sont conservés) : le texte est rendu dans la langue de
// l'organisation par runTool, à la frontière, jamais à l'endroit où l'erreur est levée.
export const MCP_NOT_FOUND_MESSAGE = "errors.not_found";
export const MCP_READ_ONLY_MESSAGE = "errors.read_only";
export const MCP_UNEXPECTED_MESSAGE = "errors.unexpected";
const TRUNCATED_NOTICE_KEY = "errors.truncated";

const logger = new Logger("Mcp");

export type McpOutcome = "OK" | "REFUSED_SCOPE" | "REFUSED_ROLE" | "VALIDATION_ERROR" | "NOT_FOUND" | "ERROR";

// Erreur attendue, destinée au modèle (sans détail interne). `message` est une clé du catalogue `mcp.json` et `args`
// ses arguments d'interpolation. L'issue sert au journal d'audit.
export class McpToolError extends Error {
  readonly outcome: McpOutcome;

  constructor(
    key: string,
    outcome?: McpOutcome,
    readonly args?: Record<string, unknown>,
  ) {
    super(key);
    this.outcome = outcome ?? (key === MCP_NOT_FOUND_MESSAGE ? "NOT_FOUND" : "ERROR");
  }
}

// Clé de catalogue portée par un refus de domaine (`i18nKey`), pour reconnaître un refus sans comparer son texte.
export function domainRefusalKey(error: HttpException): string | undefined {
  const body = error.getResponse();
  return typeof body === "object" && body !== null ? (body as { i18nKey?: string }).i18nKey : undefined;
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

// Préfixe de `text` d'au plus `length` unités UTF-16, sans jamais finir sur la moitié haute d'une paire de substitution.
function prefixWithoutSplitPair(text: string, length: number): string {
  const end = Math.max(0, Math.min(length, text.length));
  const lastUnit = end > 0 ? text.charCodeAt(end - 1) : 0;
  const splitsPair = end < text.length && lastUnit >= 0xd800 && lastUnit <= 0xdbff;
  return text.slice(0, splitsPair ? end - 1 : end);
}

// Résultat trop long : l'enveloppe reste du JSON valide pour un client qui analyse le texte (05 IN-03). Le préfixe est
// dimensionné pour que l'enveloppe entière tienne dans MCP_RESPONSE_MAX_CHARS ; l'échappement peut allonger le préfixe,
// on le raccourcit donc du dépassement mesuré jusqu'à ce que l'enveloppe tienne.
function truncateToJsonEnvelope(serialized: string, notice: string): string {
  const envelopeOf = (partial: string): string => JSON.stringify({ truncated: true, notice, partial });
  let cut = MCP_RESPONSE_MAX_CHARS - envelopeOf("").length;
  let text = envelopeOf(prefixWithoutSplitPair(serialized, cut));
  while (text.length > MCP_RESPONSE_MAX_CHARS && cut > 0) {
    cut -= text.length - MCP_RESPONSE_MAX_CHARS;
    text = envelopeOf(prefixWithoutSplitPair(serialized, cut));
  }
  return text;
}

// Contrôle d'accès des écritures (D-02) : le rôle d'abord (un lecteur est aussi en lecture seule), puis la portée.
function assertCanWrite(principal: McpPrincipal): void {
  if (principal.role === "viewer") throw new McpToolError(MCP_READ_ONLY_MESSAGE, "REFUSED_ROLE");
  if (principal.readOnly) throw new McpToolError(MCP_READ_ONLY_MESSAGE, "REFUSED_SCOPE");
}

interface ToolFailure {
  outcome: McpOutcome;
  text: string;
}

// Une exception Nest d'un service de domaine devient une erreur d'outil : introuvable unique, refus métier traduit
// dans la langue de l'organisation (sans clé ni argument brut).
function toToolFailure(error: unknown, i18n: McpI18n): ToolFailure | null {
  if (error instanceof McpToolError) return { outcome: error.outcome, text: i18n.t(error.message, error.args) };
  if (error instanceof NotFoundException) return { outcome: "NOT_FOUND", text: i18n.t(MCP_NOT_FOUND_MESSAGE) };
  if (error instanceof HttpException && DOMAIN_REFUSAL_STATUSES.includes(error.getStatus())) {
    const body = error.getResponse();
    const message = typeof body === "string" ? body : (body as { message?: unknown }).message;
    if (typeof message === "string" && message !== "") {
      const relayed = typeof body === "string" ? message : i18n.refusal({ ...(body as object), message });
      return { outcome: "ERROR", text: relayed };
    }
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
  i18n: McpI18n,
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
    // `JSON.stringify(undefined)` rend undefined : un outil sans résultat répond par le JSON `null`.
    const serialized = JSON.stringify(sanitizeToolOutput(value)) ?? "null";
    result = textResult(
      serialized.length > MCP_RESPONSE_MAX_CHARS
        ? truncateToJsonEnvelope(serialized, i18n.t(TRUNCATED_NOTICE_KEY))
        : serialized,
    );
  } catch (error) {
    const expected = toToolFailure(error, i18n);
    if (expected) {
      outcome = expected.outcome;
      result = textResult(expected.text, true);
    } else {
      outcome = "ERROR";
      // Journal sans arguments ni contenu client : le nom de l'outil et la classe d'erreur suffisent.
      logger.error(`Outil ${name} en échec (${error instanceof Error ? error.name : typeof error}).`);
      result = textResult(i18n.t(MCP_UNEXPECTED_MESSAGE), true);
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
