import { createHash, randomBytes } from "node:crypto";
import { expect } from "vitest";
import type { TestApp } from "./time-fixtures";

// Helpers e2e du parcours OAuth des connecteurs d'assistants (plan 06), sans navigateur : enregistrement
// dynamique, autorisation PKCE S256, consentement via l'API Kessel, échange du code. Postgres réel, aucun mock.

export const OAUTH_CALLBACK = "http://127.0.0.1:33418/callback";
export const ALL_SCOPES = "kessel:read kessel:write offline_access";

export interface HttpResult<T = unknown> {
  status: number;
  headers: Headers;
  json: T;
}

export interface RegisteredClient {
  client_id: string;
  client_name?: string;
  scope?: string;
  redirect_uris?: string[];
}

export interface ConsentContext {
  clientName: string;
  redirectUri: string;
  orgName: string;
  role: "owner" | "member" | "viewer";
  requestedWrite: boolean;
  mcpEnabled: boolean;
}

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  scope?: string;
  token_type?: string;
  error?: string;
}

/** URL de la ressource /mcp telle que publiée (audience des jetons). */
export function mcpResource(): string {
  return `${(process.env.BETTER_AUTH_URL ?? "").replace(/\/+$/, "")}/mcp`;
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

async function readJson<T>(res: Response): Promise<HttpResult<T>> {
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, json: json as T };
}

/** POST /api/auth/oauth2/register (enregistrement dynamique anonyme, client public avec PKCE). */
export async function registerClientRaw(
  app: TestApp,
  body: Record<string, unknown>,
): Promise<HttpResult<RegisteredClient & { error?: string; error_description?: string }>> {
  const res = await fetch(`${app.baseUrl}/api/auth/oauth2/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return readJson(res);
}

export async function registerClient(
  app: TestApp,
  opts: { redirectUri?: string; scope?: string; name?: string } = {},
): Promise<RegisteredClient> {
  const res = await registerClientRaw(app, {
    redirect_uris: [opts.redirectUri ?? OAUTH_CALLBACK],
    scope: opts.scope ?? ALL_SCOPES,
    client_name: opts.name ?? "Assistant de test",
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
  });
  expect([200, 201], JSON.stringify(res.json)).toContain(res.status);
  return res.json;
}

export interface AuthorizeParams {
  clientId: string;
  scope?: string;
  challenge: string;
  redirectUri?: string;
  // Absent : le client n'envoie pas `resource` (jeton opaque). Défaut : l'URL de /mcp.
  resource?: string | null;
}

/** GET /api/auth/oauth2/authorize avec le cookie de session ; renvoie la cible de la redirection (non suivie). */
export async function authorize(app: TestApp, cookie: string, params: AuthorizeParams): Promise<string> {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: params.clientId,
    redirect_uri: params.redirectUri ?? OAUTH_CALLBACK,
    scope: params.scope ?? ALL_SCOPES,
    state: "etat-de-test",
    code_challenge: params.challenge,
    code_challenge_method: "S256",
  });
  const resource = params.resource === undefined ? mcpResource() : params.resource;
  if (resource) query.set("resource", resource);
  const res = await fetch(`${app.baseUrl}/api/auth/oauth2/authorize?${query}`, {
    headers: { cookie },
    redirect: "manual",
  });
  // Un client fetch (sec-fetch-mode: cors) reçoit la redirection en JSON ; une navigation reçoit un 302.
  if (res.status === 200) {
    const body = (await res.json()) as { redirect?: boolean; url?: string };
    expect(body.redirect, JSON.stringify(body)).toBe(true);
    return body.url as string;
  }
  const location = res.headers.get("location");
  expect([301, 302, 303, 307], `authorize : ${res.status}`).toContain(res.status);
  expect(location).toBeTruthy();
  return location as string;
}

/** Requête (signée par le plugin) reçue par la page /consent : la partie après `?` de la redirection. */
export function consentQuery(location: string): string {
  expect(location.startsWith("/consent?"), location).toBe(true);
  return location.slice("/consent?".length);
}

export async function consentContext(
  app: TestApp,
  cookie: string,
  query: string,
): Promise<HttpResult<ConsentContext & { code?: string }>> {
  return readJson(await fetch(`${app.baseUrl}/api/mcp/consent-context?${query}`, { headers: { cookie } }));
}

export async function postConsent(
  app: TestApp,
  cookie: string,
  body: { accept: boolean; readOnly: boolean; query: string },
): Promise<HttpResult<{ redirectTo?: string; code?: string }>> {
  return readJson(
    await fetch(`${app.baseUrl}/api/mcp/consent`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    }),
  );
}

export interface ConsentOutcome {
  context: ConsentContext;
  redirectTo: string;
  code: string | null;
  iss: string | null;
}

/** Autorisation puis consentement : GET authorize, contexte, POST consentement. */
export async function authorizeWithConsent(
  app: TestApp,
  cookie: string,
  params: AuthorizeParams,
  decision: { accept: boolean; readOnly: boolean } = { accept: true, readOnly: false },
): Promise<ConsentOutcome> {
  const query = consentQuery(await authorize(app, cookie, params));
  const context = await consentContext(app, cookie, query);
  expect(context.status, JSON.stringify(context.json)).toBe(200);
  const result = await postConsent(app, cookie, { ...decision, query });
  expect(result.status, JSON.stringify(result.json)).toBeLessThan(300);
  const redirectTo = result.json.redirectTo as string;
  expect(redirectTo, JSON.stringify(result.json)).toMatch(/^https?:/);
  const target = new URL(redirectTo);
  return { context: context.json, redirectTo, code: target.searchParams.get("code"), iss: target.searchParams.get("iss") };
}

/** POST /api/auth/oauth2/token en application/x-www-form-urlencoded (Claude l'exige, Pitfall 8). */
export async function tokenRequest(app: TestApp, form: Record<string, string>): Promise<HttpResult<TokenResponse>> {
  const res = await fetch(`${app.baseUrl}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(form).toString(),
  });
  return readJson(res);
}

export async function exchangeCode(
  app: TestApp,
  p: { clientId: string; code: string; verifier: string; redirectUri?: string; resource?: string | null },
): Promise<HttpResult<TokenResponse>> {
  const resource = p.resource === undefined ? mcpResource() : p.resource;
  return tokenRequest(app, {
    grant_type: "authorization_code",
    client_id: p.clientId,
    code: p.code,
    code_verifier: p.verifier,
    redirect_uri: p.redirectUri ?? OAUTH_CALLBACK,
    ...(resource ? { resource } : {}),
  });
}

export async function refreshToken(
  app: TestApp,
  p: { clientId: string; refreshToken: string; resource?: string | null },
): Promise<HttpResult<TokenResponse>> {
  const resource = p.resource === undefined ? mcpResource() : p.resource;
  return tokenRequest(app, {
    grant_type: "refresh_token",
    client_id: p.clientId,
    refresh_token: p.refreshToken,
    ...(resource ? { resource } : {}),
  });
}

/** Parcours complet jusqu'à un jeton d'accès (cas nominal des specs). */
export async function obtainToken(
  app: TestApp,
  cookie: string,
  opts: { client?: RegisteredClient; scope?: string; readOnly?: boolean; resource?: string | null } = {},
): Promise<{ client: RegisteredClient; token: TokenResponse; outcome: ConsentOutcome }> {
  const client = opts.client ?? (await registerClient(app, { scope: opts.scope }));
  const { verifier, challenge } = pkcePair();
  const outcome = await authorizeWithConsent(
    app,
    cookie,
    { clientId: client.client_id, challenge, scope: opts.scope, resource: opts.resource },
    { accept: true, readOnly: opts.readOnly ?? false },
  );
  expect(outcome.code).toBeTruthy();
  const res = await exchangeCode(app, {
    clientId: client.client_id,
    code: outcome.code as string,
    verifier,
    resource: opts.resource,
  });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return { client, token: res.json, outcome };
}
