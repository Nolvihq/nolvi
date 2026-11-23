import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect } from "vitest";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { Client, StreamableHTTPClientTransport, type VersionNegotiationOptions } from "@modelcontextprotocol/client";
import type { TestApp } from "./time-fixtures";

// Helpers e2e du serveur MCP (plan 05) : clé API de test, JSON-RPC brut dans les deux ères du protocole,
// appel d'outil. Nom hors `.spec.ts` : fichier d'aide, pas une suite. Postgres réel, aucun mock.

export type McpEra = "legacy" | "modern";

// Révision du protocole de l'ère moderne (enveloppe par requête, sans session). LATEST_PROTOCOL_VERSION du SDK est la dernière révision legacy.
export const MODERN_PROTOCOL_VERSION = "2026-07-28";

export interface McpHttpResult {
  status: number;
  headers: Headers;
  text: string;
  json: unknown;
}

export interface McpRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

export interface McpToolResult {
  isError: boolean;
  text: string;
  // Texte décodé en JSON quand il l'est, sinon undefined (message d'erreur en clair).
  data: unknown;
}

const ACCEPT = "application/json, text/event-stream";

/** Crée une org pour l'utilisateur de la cookie (route de harnais) et la rend active. */
export async function createTestOrg(app: TestApp, cookie: string, name: string): Promise<string> {
  const res = await fetch(`${app.baseUrl}/api/auth/organization/create`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name, slug: `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}` }),
  });
  expect([200, 201]).toContain(res.status);
  return ((await res.json()) as { id: string }).id;
}

/** Insère directement une ApiKey hachée (comme ApiKeyService) rattachée à `userId` (null = clé historique). */
export async function createMcpApiKey(
  app: TestApp,
  orgId: string,
  userId: string | null,
  opts: { revoked?: boolean } = {},
): Promise<{ key: string; id: string }> {
  const key = `ksl_live_${randomBytes(16).toString("hex")}`;
  const row = await app.basePrisma.apiKey.create({
    data: {
      orgId,
      userId,
      name: `mcp-test-${randomUUID().slice(0, 8)}`,
      keyHash: createHash("sha256").update(key).digest("hex"),
      prefix: key.slice(0, 17),
      revokedAt: opts.revoked ? new Date() : null,
    },
  });
  return { key, id: row.id };
}

// Une réponse MCP est du JSON simple ou un flux SSE : on en extrait le dernier message JSON-RPC.
function parseBody(contentType: string | null, text: string): unknown {
  if (!text) return undefined;
  if (contentType?.includes("text/event-stream")) {
    const payloads = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    const last = payloads.at(-1);
    return last ? JSON.parse(last) : undefined;
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** POST /mcp brut. `key` null = aucun en-tête Authorization. */
export async function mcpPost(
  app: TestApp,
  key: string | null,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<McpHttpResult> {
  const res = await fetch(`${app.baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: ACCEPT,
      ...(key ? { authorization: `Bearer ${key}` } : {}),
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, json: parseBody(res.headers.get("content-type"), text) };
}

let rpcId = 0;

/**
 * Requête JSON-RPC dans l'ère demandée. Legacy (2025) : aucun en-tête ni enveloppe, pas de Mcp-Session-Id.
 * Moderne (2026-07-28) : en-têtes MCP-Protocol-Version / Mcp-Method (+ Mcp-Name pour tools/call) et enveloppe `_meta`.
 */
export async function mcpRpcRaw(
  app: TestApp,
  key: string | null,
  method: string,
  params: Record<string, unknown> = {},
  era: McpEra = "legacy",
): Promise<McpHttpResult> {
  const id = ++rpcId;
  if (era === "legacy") {
    return mcpPost(app, key, { jsonrpc: "2.0", id, method, params });
  }
  const meta = {
    [PROTOCOL_VERSION_META_KEY]: MODERN_PROTOCOL_VERSION,
    [CLIENT_INFO_META_KEY]: { name: "kessel-test", version: "0.0.0" },
    [CLIENT_CAPABILITIES_META_KEY]: {},
  };
  const headers: Record<string, string> = {
    "mcp-protocol-version": MODERN_PROTOCOL_VERSION,
    "mcp-method": method,
  };
  if (method === "tools/call" && typeof params.name === "string") headers["mcp-name"] = params.name;
  return mcpPost(app, key, { jsonrpc: "2.0", id, method, params: { ...params, _meta: meta } }, headers);
}

/** Comme mcpRpcRaw, mais exige un 200 et renvoie le message JSON-RPC. */
export async function mcpRpc(
  app: TestApp,
  key: string,
  method: string,
  params: Record<string, unknown> = {},
  era: McpEra = "legacy",
): Promise<McpRpcResponse> {
  const res = await mcpRpcRaw(app, key, method, params, era);
  expect(res.status, res.text).toBe(200);
  return res.json as McpRpcResponse;
}

/** tools/call → résultat d'outil décodé (texte, drapeau d'erreur, données JSON si le texte en est). */
export async function mcpCallTool(
  app: TestApp,
  key: string,
  name: string,
  args: Record<string, unknown> = {},
  era: McpEra = "legacy",
): Promise<McpToolResult> {
  const rpc = await mcpRpc(app, key, "tools/call", { name, arguments: args }, era);
  expect(rpc.error, JSON.stringify(rpc.error)).toBeUndefined();
  return toolResult(rpc.result);
}

export function toolResult(result: Record<string, unknown> | undefined): McpToolResult {
  const content = (result?.content ?? []) as Array<{ type: string; text?: string }>;
  const text = content.find((block) => block.type === "text")?.text ?? "";
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    data = undefined;
  }
  return { isError: result?.isError === true, text, data };
}

export interface McpClientSession {
  client: Client;
  // Requêtes HTTP émises par le client (méthode JSON-RPC + en-têtes) : preuve de la forme de chaque ère.
  sent: Array<{ method: string | undefined; headers: Record<string, string> }>;
}

/** Vrai client officiel (@modelcontextprotocol/client) connecté à /mcp avec `Authorization: Bearer <clé>`. */
export async function connectMcpClient(
  app: TestApp,
  key: string,
  negotiation: VersionNegotiationOptions | undefined = undefined,
): Promise<McpClientSession> {
  const sent: McpClientSession["sent"] = [];
  const recordingFetch: typeof fetch = async (input, init) => {
    let method: string | undefined;
    if (typeof init?.body === "string") {
      try {
        method = (JSON.parse(init.body) as { method?: string }).method;
      } catch {
        method = undefined;
      }
    }
    sent.push({ method, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
    return fetch(input, init);
  };
  const transport = new StreamableHTTPClientTransport(new URL(`${app.baseUrl}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${key}` } },
    fetch: recordingFetch,
  });
  const client = new Client({ name: "kessel-contract-test", version: "0.0.0" }, { versionNegotiation: negotiation });
  await client.connect(transport);
  return { client, sent };
}
