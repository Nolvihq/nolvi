import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { SignJWT, exportJWK, generateKeyPair, type JWK } from "jose";

// Faux fournisseur d'identité OIDC (e2e SSO) : un vrai serveur HTTP en boucle locale, sans mock du plugin.
// Il imite ce que Google, Okta ou Keycloak exposent : découverte, autorisation, échange du code avec contrôle PKCE S256,
// clés publiques RS256 et userinfo. Le plugin Better Auth le contacte en http://127.0.0.1:<port> : cette origine n'est
// acceptée que parce que la spec l'ajoute à BETTER_AUTH_TRUSTED_ORIGINS (jamais en dehors des tests).

export interface FakeIdpClaims {
  sub: string;
  email: string;
  name?: string;
  /** Absent : vrai, comme un IdP correctement configuré. `null` : la revendication est omise de l'id_token. */
  email_verified?: boolean | null;
}

export interface FakeOidcIdp {
  issuer: string;
  origin: string;
  client: { clientId: string; clientSecret: string };
  /** Change le secret accepté à l'échange du code (rotation chez le fournisseur) ; `client.clientSecret` le reflète. */
  rotateSecret: (value: string) => void;
  setUser: (claims: FakeIdpClaims) => void;
  lastAuthorize: () => URLSearchParams | null;
  stop: () => Promise<void>;
}

interface PendingCode {
  redirectUri: string;
  codeChallenge: string | null;
  nonce: string | null;
  claims: FakeIdpClaims;
}

const ID_TOKEN_TTL_SECONDS = 300;
const KEY_ID = "fake-idp-key-1";
const FAKE_CLIENT = { clientId: "nolvi-test-client", clientSecret: "fake-client-secret-not-real" };

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

/** Identifiants du client lus en client_secret_basic ou en client_secret_post. */
function clientCredentials(req: IncomingMessage, form: URLSearchParams): { id: string; secret: string } {
  const header = req.headers.authorization;
  if (header?.startsWith("Basic ")) {
    const [id = "", secret = ""] = Buffer.from(header.slice(6), "base64").toString("utf8").split(":");
    return { id: decodeURIComponent(id), secret: decodeURIComponent(secret) };
  }
  return { id: form.get("client_id") ?? "", secret: form.get("client_secret") ?? "" };
}

export async function startFakeOidcIdp(opts: { omitJwksUri?: boolean } = {}): Promise<FakeOidcIdp> {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const publicJwk: JWK = { ...(await exportJWK(publicKey)), kid: KEY_ID, alg: "RS256", use: "sig" };

  // Copie par instance : la rotation d'un faux fournisseur ne doit pas changer le secret des autres.
  const client = { ...FAKE_CLIENT };
  let currentUser: FakeIdpClaims = { sub: "fake-sub-default", email: "default@nolvi.test" };
  let lastAuthorizeQuery: URLSearchParams | null = null;
  const codes = new Map<string, PendingCode>();
  const accessTokens = new Map<string, FakeIdpClaims>();
  let issuer = "";

  async function handleToken(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const form = await readForm(req);
    const credentials = clientCredentials(req, form);
    if (credentials.id !== client.clientId || credentials.secret !== client.clientSecret) {
      return sendJson(res, 401, { error: "invalid_client" });
    }
    const code = form.get("code") ?? "";
    const pending = codes.get(code);
    // Un code ne sert qu'une fois, même quand l'échange échoue ensuite.
    codes.delete(code);
    if (!pending) return sendJson(res, 400, { error: "invalid_grant", error_description: "code inconnu ou déjà utilisé" });
    if (form.get("redirect_uri") !== pending.redirectUri) {
      return sendJson(res, 400, { error: "invalid_grant", error_description: "redirect_uri différente" });
    }
    if (pending.codeChallenge !== null) {
      const verifier = form.get("code_verifier") ?? "";
      const computed = createHash("sha256").update(verifier).digest("base64url");
      if (!verifier || computed !== pending.codeChallenge) {
        return sendJson(res, 400, { error: "invalid_grant", error_description: "PKCE S256 invalide" });
      }
    }
    const now = Math.floor(Date.now() / 1000);
    const idToken = await new SignJWT({
      email: pending.claims.email,
      ...(pending.claims.email_verified === null ? {} : { email_verified: pending.claims.email_verified ?? true }),
      name: pending.claims.name,
      ...(pending.nonce ? { nonce: pending.nonce } : {}),
    })
      .setProtectedHeader({ alg: "RS256", kid: KEY_ID })
      .setIssuer(issuer)
      .setAudience(client.clientId)
      .setSubject(pending.claims.sub)
      .setIssuedAt(now)
      .setExpirationTime(now + ID_TOKEN_TTL_SECONDS)
      .sign(privateKey);
    const accessToken = randomBytes(24).toString("base64url");
    accessTokens.set(accessToken, pending.claims);
    sendJson(res, 200, { access_token: accessToken, token_type: "Bearer", expires_in: ID_TOKEN_TTL_SECONDS, id_token: idToken });
  }

  function handleAuthorize(url: URL, res: ServerResponse): void {
    lastAuthorizeQuery = new URLSearchParams(url.search);
    const redirectUri = url.searchParams.get("redirect_uri");
    if (!redirectUri) return sendJson(res, 400, { error: "invalid_request" });
    const code = randomBytes(16).toString("base64url");
    const method = url.searchParams.get("code_challenge_method");
    const challenge = url.searchParams.get("code_challenge");
    codes.set(code, {
      redirectUri,
      codeChallenge: challenge !== null && method === "S256" ? challenge : null,
      nonce: url.searchParams.get("nonce"),
      claims: currentUser,
    });
    const target = new URL(redirectUri);
    target.searchParams.set("code", code);
    const state = url.searchParams.get("state");
    if (state) target.searchParams.set("state", state);
    res.writeHead(302, { location: target.toString() });
    res.end();
  }

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", issuer);
    const run = async (): Promise<void> => {
      if (url.pathname === "/.well-known/openid-configuration") {
        return sendJson(res, 200, {
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          ...(opts.omitJwksUri ? {} : { jwks_uri: `${issuer}/jwks` }),
          userinfo_endpoint: `${issuer}/userinfo`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
          code_challenge_methods_supported: ["S256"],
        });
      }
      if (url.pathname === "/authorize") return handleAuthorize(url, res);
      if (url.pathname === "/token" && req.method === "POST") return handleToken(req, res);
      if (url.pathname === "/jwks") return sendJson(res, 200, { keys: [publicJwk] });
      if (url.pathname === "/userinfo") {
        const token = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
        const claims = accessTokens.get(token);
        return claims ? sendJson(res, 200, claims) : sendJson(res, 401, { error: "invalid_token" });
      }
      sendJson(res, 404, { error: "not_found" });
    };
    run().catch(() => sendJson(res, 500, { error: "server_error" }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;
  // L'émetteur du document de découverte est comparé octet pour octet par le plugin : aucune barre finale.
  issuer = origin;

  return {
    issuer,
    origin,
    client,
    rotateSecret: (value) => {
      client.clientSecret = value;
    },
    setUser: (claims) => {
      currentUser = claims;
    },
    lastAuthorize: () => lastAuthorizeQuery,
    stop: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
