import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:net";
import type { APIRequestContext } from "@playwright/test";

// Données et helpers des UAT de la phase 05 (connecteurs d'assistants, statut du modèle, lignes à vérifier).
// Tout passe par l'API réelle du harnais (via le proxy Vite) : aucun accès direct à la base. Données factices.

// Origine du web : le harnais fixe BETTER_AUTH_URL dessus, donc l'audience des jetons est `${ORIGIN}/mcp`.
export const MCP_ORIGIN = "http://localhost:5173";
export const MCP_RESOURCE = `${MCP_ORIGIN}/mcp`;
export const ASSISTANT_NAME = "Assistant UAT";
export const ALL_SCOPES = "kessel:read kessel:write offline_access";
const HTTP_CREATED = 201;
const HTTP_OK = 200;
const LONG_DESCRIPTION_CHARS = 200;
const OFF_GRID_UNIT_PRICE = 777;

export interface LoopbackClient {
  clientId: string;
  redirectUri: string;
  clientName: string;
}

export interface Pkce {
  verifier: string;
  challenge: string;
}

// Port libre sur la boucle locale : personne n'y écoute, la navigation vers la redirect_uri est interceptée par Playwright.
async function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

/** Enregistrement dynamique anonyme d'un client OAuth public (PKCE) dont la redirect_uri est sur la boucle locale. */
export async function registerLoopbackClient(
  request: APIRequestContext,
  scope: string = ALL_SCOPES,
  clientName: string = ASSISTANT_NAME,
): Promise<LoopbackClient> {
  const redirectUri = `http://127.0.0.1:${await freeLoopbackPort()}/callback`;
  const res = await request.post(`${MCP_ORIGIN}/api/auth/oauth2/register`, {
    data: {
      redirect_uris: [redirectUri],
      scope,
      client_name: clientName,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
    },
  });
  if (![HTTP_OK, HTTP_CREATED].includes(res.status())) {
    throw new Error(`Enregistrement du client OAuth refusé (${res.status()}) ${await res.text()}`);
  }
  const body = (await res.json()) as { client_id: string };
  return { clientId: body.client_id, redirectUri, clientName };
}

export function pkcePair(): Pkce {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

/** URL d'autorisation à ouvrir dans le navigateur : paramètre `resource` = URL /mcp du harnais. */
export function authorizeUrl(client: LoopbackClient, pkce: Pkce, scope: string = ALL_SCOPES): string {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    scope,
    state: "etat-uat",
    code_challenge: pkce.challenge,
    code_challenge_method: "S256",
    resource: MCP_RESOURCE,
  });
  return `${MCP_ORIGIN}/api/auth/oauth2/authorize?${query}`;
}

/** Échange du code d'autorisation (formulaire url-encodé, comme Claude). Renvoie le jeton d'accès. */
export async function exchangeCode(
  request: APIRequestContext,
  client: LoopbackClient,
  code: string,
  verifier: string,
): Promise<string> {
  const res = await request.post(`${MCP_ORIGIN}/api/auth/oauth2/token`, {
    form: {
      grant_type: "authorization_code",
      client_id: client.clientId,
      code,
      code_verifier: verifier,
      redirect_uri: client.redirectUri,
      resource: MCP_RESOURCE,
    },
  });
  if (!res.ok()) throw new Error(`Échange du code refusé (${res.status()}) ${await res.text()}`);
  return ((await res.json()) as { access_token: string }).access_token;
}

/** Appel JSON-RPC de /mcp avec un jeton Bearer : renvoie le statut HTTP et le corps texte (JSON ou flux SSE). */
export async function mcpCall(
  request: APIRequestContext,
  token: string,
  method: string,
  params?: Record<string, unknown>,
): Promise<{ status: number; body: string }> {
  const res = await request.post(MCP_RESOURCE, {
    headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream" },
    data: { jsonrpc: "2.0", id: 1, method, params },
  });
  return { status: res.status(), body: await res.text() };
}

async function postJson<T>(request: APIRequestContext, path: string, data?: unknown): Promise<T> {
  const res = await request.post(`${MCP_ORIGIN}${path}`, { data });
  if (![HTTP_OK, HTTP_CREATED].includes(res.status())) {
    throw new Error(`POST ${path} a répondu ${res.status()} ${(await res.text()).slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

export interface OffGridProposal {
  id: string;
  title: string;
  longDescription: string;
}

/**
 * Proposition DRAFT à deux lignes hors grille tarifaire (`needsReview: true`, D-07), créée par l'API avec la session
 * de `request` (organisation active du seed). La première ligne porte une description de 200 caractères.
 */
export async function proposalWithOffGridLines(request: APIRequestContext, title: string): Promise<OffGridProposal> {
  const stamp = Date.now();
  const contact = await postJson<{ id: string }>(request, "/api/contacts", {
    name: `Contact lignes ${stamp}`,
    email: `lignes.${stamp}@client-uat.test`,
  });
  const deal = await postJson<{ id: string }>(request, "/api/deals", { title: `Deal ${title}`, contactId: contact.id, status: "LEAD" });
  const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Offre." }] }] };
  const proposal = await postJson<{ id: string }>(request, "/api/proposals", { dealId: deal.id, title, bodyJson: doc });
  const longDescription = `Prestation hors grille ${"détaillée ".repeat(LONG_DESCRIPTION_CHARS)}`.slice(0, LONG_DESCRIPTION_CHARS);
  const lines = [longDescription, "Hébergement spécifique"];
  for (const [position, description] of lines.entries()) {
    await postJson(request, `/api/proposals/${proposal.id}/lines`, {
      description,
      quantity: 1,
      unitPrice: OFF_GRID_UNIT_PRICE + position,
      position,
      needsReview: true,
    });
  }
  return { id: proposal.id, title, longDescription };
}

/** Envoie la proposition et renvoie le jeton de son lien public. */
export async function sendProposal(request: APIRequestContext, proposalId: string): Promise<string> {
  const sent = await postJson<{ token: string }>(request, `/api/proposals/${proposalId}/send`);
  return sent.token;
}
