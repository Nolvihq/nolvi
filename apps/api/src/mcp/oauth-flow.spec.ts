import type { ExecutionContext } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bootTestApp } from "../test-app";
import {
  addMember,
  cookieFrom,
  setActive,
  signup,
  type SignedUp,
  type TestApp,
  TEST_PASSWORD,
} from "../test-helpers/time-fixtures";
import { mcpCallTool, mcpPost, mcpRpc } from "../test-helpers/mcp-client";
import {
  authorize,
  authorizeWithConsent,
  consentContext,
  consentQuery,
  exchangeCode,
  mcpResource,
  obtainToken,
  pkcePair,
  postConsent,
  refreshToken,
  registerClient,
  registerClientRaw,
} from "../test-helpers/oauth-flow";
import type { McpAuthGuard as McpAuthGuardType } from "./mcp-auth.guard";
import type { McpPrincipal, RequestWithMcp } from "./mcp-principal";

// e2e du parcours OAuth des connecteurs d'assistants (plan 06, MCP-04, D-01) : sans navigateur, sur Postgres réel.
// Un seul bootTestApp pour la spec (les options de better-auth sont figées à l'import, Pitfall 11).
// BETTER_AUTH_URL vaut http://localhost en test : l'émetteur est http://localhost/api/auth, la ressource http://localhost/mcp.

const ZERO_WIDTH_SPACE = String.fromCharCode(0x200b);
const TOOLS_LIST = { jsonrpc: "2.0", id: 1, method: "tools/list" };

async function activeOrgId(app: TestApp, cookie: string): Promise<string> {
  const res = await fetch(`${app.baseUrl}/api/auth/get-session`, { headers: { cookie } });
  const body = (await res.json()) as { session: { activeOrganizationId: string } };
  return body.session.activeOrganizationId;
}

describe("e2e OAuth des connecteurs (MCP-04)", () => {
  let app: TestApp;
  let owner: SignedUp;
  let orgId: string;

  // Le guard est appelé directement pour lire le principal qu'il pose (readOnly, rôle, connexion).
  async function principalOf(token: string): Promise<McpPrincipal> {
    // Import dynamique : @nolvi/auth lit DATABASE_URL à l'import, posée par bootTestApp.
    const { McpAuthGuard } = await import("./mcp-auth.guard");
    const guard = app._nestApp.get(McpAuthGuard, { strict: false }) as McpAuthGuardType;
    const req = { headers: { authorization: `Bearer ${token}` } } as RequestWithMcp;
    const context = {
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({ setHeader: () => undefined }) }),
    } as unknown as ExecutionContext;
    await guard.canActivate(context);
    return req.mcpPrincipal as McpPrincipal;
  }

  // Jeton forgé avec la vraie clé du serveur : sert à isoler un seul défaut (audience, émetteur, expiration).
  async function forgeToken(claims: Record<string, unknown>): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const { token } = await app.auth.api.signJWT({
      body: { payload: { iat: now, exp: now + 600, iss: `${process.env.BETTER_AUTH_URL}/api/auth`, aud: mcpResource(), ...claims } },
    });
    return token;
  }

  beforeAll(async () => {
    app = await bootTestApp();
    owner = await signup(app, "oauth-owner");
    orgId = await activeOrgId(app, owner.cookie);
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("tracer", () => {
    it("enregistrement, autorisation PKCE, consentement, échange du code puis /mcp tools/list avec le JWT", async () => {
      const client = await registerClient(app);
      const { verifier, challenge } = pkcePair();

      const outcome = await authorizeWithConsent(app, owner.cookie, { clientId: client.client_id, challenge });
      expect(outcome.context).toMatchObject({ role: "owner", requestedWrite: true, mcpEnabled: true });
      expect(outcome.code).toBeTruthy();
      expect(outcome.iss).toBe(`${process.env.BETTER_AUTH_URL}/api/auth`);

      const token = await exchangeCode(app, { clientId: client.client_id, code: outcome.code as string, verifier });
      expect(token.status, JSON.stringify(token.json)).toBe(200);
      // JWT (trois segments), pas un jeton opaque : le client a envoyé `resource`.
      expect(token.json.access_token.split(".")).toHaveLength(3);

      const list = await mcpRpc(app, token.json.access_token, "tools/list");
      const names = ((list.result?.tools ?? []) as Array<{ name: string }>).map((tool) => tool.name);
      expect(names).toContain("list_projects");

      const connection = await app.basePrisma.mcpConnection.findFirstOrThrow({ where: { orgId, clientId: client.client_id } });
      expect(connection).toMatchObject({ userId: owner.userId, readOnly: false });
      // Le tools/list authentifié par le JWT vient de dater la connexion (plan 11, D-04).
      expect(connection.lastUsedAt).not.toBeNull();
    });
  });

  describe("lecture seule (D-02, T-05-21)", () => {
    it("« Lecture seule » cochée : connexion en lecture seule, principal en lecture seule, lecture toujours possible", async () => {
      const { client, token } = await obtainToken(app, owner.cookie, { readOnly: true });

      const connection = await app.basePrisma.mcpConnection.findFirstOrThrow({ where: { orgId, clientId: client.client_id } });
      expect(connection.readOnly).toBe(true);
      expect(token.scope).not.toContain("nolvi:write");

      const principal = await principalOf(token.access_token);
      expect(principal).toMatchObject({ kind: "oauth", orgId, userId: owner.userId, readOnly: true, connectionId: connection.id });
      const read = await mcpCallTool(app, token.access_token, "list_projects");
      expect(read.isError).toBe(false);
    });

    it("application qui ne demande que nolvi:read : requestedWrite faux, readOnly vrai quoi qu'envoie le web", async () => {
      const client = await registerClient(app, { scope: "nolvi:read offline_access" });
      const { challenge } = pkcePair();
      const query = consentQuery(await authorize(app, owner.cookie, { clientId: client.client_id, challenge, scope: "nolvi:read offline_access" }));
      const context = await consentContext(app, owner.cookie, query);
      expect(context.json.requestedWrite).toBe(false);

      const decision = await postConsent(app, owner.cookie, { accept: true, readOnly: false, query });
      expect(decision.status, JSON.stringify(decision.json)).toBeLessThan(300);
      const connection = await app.basePrisma.mcpConnection.findFirstOrThrow({ where: { orgId, clientId: client.client_id } });
      expect(connection.readOnly).toBe(true);
    });

    it("lecteur : readOnly faux envoyé, connexion et principal en lecture seule", async () => {
      const viewer = await signup(app, "oauth-viewer");
      await addMember(app, owner.cookie, orgId, viewer.userId, "viewer");
      await setActive(app, viewer.cookie, orgId);

      const { client, token, outcome } = await obtainToken(app, viewer.cookie, { readOnly: false });
      expect(outcome.context.role).toBe("viewer");
      const connection = await app.basePrisma.mcpConnection.findFirstOrThrow({
        where: { orgId, clientId: client.client_id, userId: viewer.userId },
      });
      expect(connection.readOnly).toBe(true);
      expect(await principalOf(token.access_token)).toMatchObject({ role: "viewer", readOnly: true });
    });

    it("lecture seule puis demande d'écriture : l'écran réapparaît, l'accepter sans « Lecture seule » rend l'écriture possible", async () => {
      const first = await obtainToken(app, owner.cookie, { readOnly: true });
      expect(await principalOf(first.token.access_token)).toMatchObject({ readOnly: true });

      const { challenge, verifier } = pkcePair();
      const location = await authorize(app, owner.cookie, { clientId: first.client.client_id, challenge });
      expect(location.startsWith("/consent?"), location).toBe(true);

      const query = consentQuery(location);
      const decision = await postConsent(app, owner.cookie, { accept: true, readOnly: false, query });
      expect(decision.status, JSON.stringify(decision.json)).toBeLessThan(300);
      const code = new URL(decision.json.redirectTo as string).searchParams.get("code") as string;
      const token = await exchangeCode(app, { clientId: first.client.client_id, code, verifier });
      expect(token.status).toBe(200);

      const connection = await app.basePrisma.mcpConnection.findFirstOrThrow({ where: { orgId, clientId: first.client.client_id } });
      expect(connection.readOnly).toBe(false);
      expect(await principalOf(token.json.access_token)).toMatchObject({ readOnly: false });
    });
  });

  describe("consentement fermé par défaut (D-03, D-05)", () => {
    it("MCP désactivé : contexte mcpEnabled faux, POST refusé en 403 MCP_DISABLED, aucune connexion", async () => {
      const client = await registerClient(app);
      const { challenge } = pkcePair();
      const query = consentQuery(await authorize(app, owner.cookie, { clientId: client.client_id, challenge }));
      await app.basePrisma.organization.update({ where: { id: orgId }, data: { mcpEnabled: false } });
      try {
        const context = await consentContext(app, owner.cookie, query);
        expect(context.status).toBe(200);
        expect(context.json.mcpEnabled).toBe(false);

        const decision = await postConsent(app, owner.cookie, { accept: true, readOnly: false, query });
        expect(decision.status).toBe(403);
        expect(decision.json).toMatchObject({ code: "MCP_DISABLED" });
        expect(await app.basePrisma.mcpConnection.count({ where: { orgId, clientId: client.client_id } })).toBe(0);
      } finally {
        await app.basePrisma.organization.update({ where: { id: orgId }, data: { mcpEnabled: true } });
      }
    });

    it("compte sans org active : contexte et décision refusés en NO_ORGANIZATION, aucune connexion", async () => {
      const client = await registerClient(app);
      const { challenge } = pkcePair();
      const query = consentQuery(await authorize(app, owner.cookie, { clientId: client.client_id, challenge }));

      const login = await fetch(`${app.baseUrl}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: owner.email, password: TEST_PASSWORD }),
      });
      const noOrgCookie = cookieFrom(login);
      await fetch(`${app.baseUrl}/api/auth/organization/set-active`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: noOrgCookie },
        body: JSON.stringify({ organizationId: null }),
      });

      const context = await consentContext(app, noOrgCookie, query);
      expect(context.status).toBe(403);
      expect(context.json).toMatchObject({ code: "NO_ORGANIZATION" });
      const decision = await postConsent(app, noOrgCookie, { accept: true, readOnly: false, query });
      expect(decision.status).toBe(403);
      expect(decision.json).toMatchObject({ code: "NO_ORGANIZATION" });
      expect(await app.basePrisma.mcpConnection.count({ where: { orgId, clientId: client.client_id } })).toBe(0);
    });

    it("la route native /api/auth/oauth2/consent est fermée : le consentement ne passe que par l'API Nolvi", async () => {
      const client = await registerClient(app);
      const { challenge } = pkcePair();
      const query = consentQuery(await authorize(app, owner.cookie, { clientId: client.client_id, challenge }));
      await app.basePrisma.organization.update({ where: { id: orgId }, data: { mcpEnabled: false } });
      try {
        const res = await fetch(`${app.baseUrl}/api/auth/oauth2/consent`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: owner.cookie },
          body: JSON.stringify({ accept: true, oauth_query: query }),
        });
        expect(res.status).toBe(404);
        const consents = await app.basePrisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM "oauthConsent" WHERE "clientId" = ${client.client_id}`;
        expect(consents[0].n).toBe(0);
      } finally {
        await app.basePrisma.organization.update({ where: { id: orgId }, data: { mcpEnabled: true } });
      }
    });

    it("requête altérée (client inconnu, redirect_uri non enregistrée, signature) : CONSENT_INVALID", async () => {
      const client = await registerClient(app);
      const { challenge } = pkcePair();
      const query = consentQuery(await authorize(app, owner.cookie, { clientId: client.client_id, challenge }));

      const unknownClient = query.replace(/client_id=[^&]+/, "client_id=inconnu");
      const otherRedirect = query.replace(/redirect_uri=[^&]+/, `redirect_uri=${encodeURIComponent("http://127.0.0.1:1/autre")}`);
      for (const tampered of [unknownClient, otherRedirect]) {
        const context = await consentContext(app, owner.cookie, tampered);
        expect(context.status).toBe(400);
        expect(context.json).toMatchObject({ code: "CONSENT_INVALID" });
      }

      // Client et redirect_uri valides mais requête modifiée : la signature du plugin fait foi.
      const resigned = query.replace("state=etat-de-test", "state=autre");
      const decision = await postConsent(app, owner.cookie, { accept: true, readOnly: false, query: resigned });
      expect(decision.status).toBe(400);
      expect(decision.json).toMatchObject({ code: "CONSENT_INVALID" });
      expect(await app.basePrisma.mcpConnection.count({ where: { orgId, clientId: client.client_id } })).toBe(0);
    });

    it("refus de l'utilisateur : redirection avec error=access_denied, aucune connexion", async () => {
      const client = await registerClient(app);
      const { challenge } = pkcePair();
      const outcome = await authorizeWithConsent(
        app,
        owner.cookie,
        { clientId: client.client_id, challenge },
        { accept: false, readOnly: false },
      );
      expect(new URL(outcome.redirectTo).searchParams.get("error")).toBe("access_denied");
      expect(outcome.code).toBeNull();
      expect(await app.basePrisma.mcpConnection.count({ where: { orgId, clientId: client.client_id } })).toBe(0);
    });

    it("la connexion ne peut pas être enregistrée : consentement retiré, l'écran réapparaît au prochain essai (WR-07)", async () => {
      const client = await registerClient(app);
      const { challenge } = pkcePair();
      const consentRows = async (): Promise<number> =>
        (
          await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "oauthConsent" WHERE "clientId" = ${client.client_id} AND "referenceId" = ${orgId}`
        )[0].n;
      const query = consentQuery(await authorize(app, owner.cookie, { clientId: client.client_id, challenge }));

      // Échec après l'enregistrement du consentement par le plugin, au moment de créer la connexion. Import dynamique :
      // @nolvi/auth lit DATABASE_URL à l'import.
      const { McpConsentService } = await import("./mcp-consent.service");
      const failure = vi
        .spyOn(McpConsentService.prototype as unknown as { grantedScopes: () => Promise<string[]> }, "grantedScopes")
        .mockRejectedValueOnce(new Error("base indisponible"));
      let failed: Awaited<ReturnType<typeof postConsent>>;
      try {
        failed = await postConsent(app, owner.cookie, { accept: true, readOnly: false, query });
      } finally {
        failure.mockRestore();
      }

      expect(failed.status).toBe(500);
      expect(await consentRows()).toBe(0);
      expect(await app.basePrisma.mcpConnection.count({ where: { orgId, clientId: client.client_id } })).toBe(0);

      // Le consentement n'existe plus : authorize renvoie à /consent (et non un code), l'acceptation aboutit.
      const retry = await authorizeWithConsent(app, owner.cookie, { clientId: client.client_id, challenge });
      expect(retry.code).not.toBeNull();
      expect(await app.basePrisma.mcpConnection.count({ where: { orgId, clientId: client.client_id } })).toBe(1);
    });

    it("le contexte n'expose ni logo ni lien de l'application, et assainit son nom (60 caractères, sans invisible)", async () => {
      const longName = `Faux${ZERO_WIDTH_SPACE}Claude ${"x".repeat(100)}`;
      const client = await registerClient(app, { name: longName });
      const { challenge } = pkcePair();
      const query = consentQuery(await authorize(app, owner.cookie, { clientId: client.client_id, challenge }));
      const context = await consentContext(app, owner.cookie, query);

      expect(Object.keys(context.json).sort()).toEqual(
        ["clientName", "mcpEnabled", "orgName", "redirectUri", "requestedWrite", "role"],
      );
      expect(context.json.clientName).not.toContain(ZERO_WIDTH_SPACE);
      expect(Array.from(context.json.clientName).length).toBeLessThanOrEqual(60);
      expect(context.json.clientName.startsWith("FauxClaude")).toBe(true);
    });

    it("application sans nom lisible : nom vide (le web affiche le repli dans la langue de l'utilisateur), jamais un texte français", async () => {
      const client = await registerClient(app, { name: ZERO_WIDTH_SPACE });
      const { challenge } = pkcePair();
      const query = consentQuery(await authorize(app, owner.cookie, { clientId: client.client_id, challenge }));
      const context = await consentContext(app, owner.cookie, query);

      expect(context.json.clientName).toBe("");
    });
  });

  describe("jetons d'accès (T-05-20, T-05-22, A1, Pitfall 3)", () => {
    it("jeton opaque (client sans resource) : 401 identique à une clé inconnue", async () => {
      const { token } = await obtainToken(app, owner.cookie, { resource: null });
      expect(token.access_token.split(".")).toHaveLength(1);

      const opaque = await mcpPost(app, token.access_token, TOOLS_LIST);
      const unknown = await mcpPost(app, "nolvi_live_inconnue", TOOLS_LIST);
      expect(opaque.status).toBe(401);
      expect(opaque.text).toBe(unknown.text);
      expect(opaque.headers.get("www-authenticate")).toBe(unknown.headers.get("www-authenticate"));
    });

    it("JWT d'une autre audience, d'un autre émetteur ou expiré : 401 ; le même jeton à la bonne audience passe", async () => {
      const { client } = await obtainToken(app, owner.cookie);
      const claims = { sub: owner.userId, azp: client.client_id, org_id: orgId, scope: "nolvi:read nolvi:write" };

      const good = await mcpPost(app, await forgeToken(claims), TOOLS_LIST);
      expect(good.status).toBe(200);

      const now = Math.floor(Date.now() / 1000);
      const bad = [
        await forgeToken({ ...claims, aud: `${process.env.BETTER_AUTH_URL}/autre` }),
        await forgeToken({ ...claims, iss: "http://autre.example/api/auth" }),
        await forgeToken({ ...claims, iat: now - 7200, exp: now - 3600 }),
      ];
      for (const jwt of bad) {
        const res = await mcpPost(app, jwt, TOOLS_LIST);
        expect(res.status).toBe(401);
      }
    });

    it("JWT valide mais connexion supprimée : 401", async () => {
      const { client, token } = await obtainToken(app, owner.cookie);
      expect((await mcpPost(app, token.access_token, TOOLS_LIST)).status).toBe(200);
      await app.basePrisma.mcpConnection.deleteMany({ where: { orgId, clientId: client.client_id } });
      expect((await mcpPost(app, token.access_token, TOOLS_LIST)).status).toBe(401);
    });

    it("JWT valide mais consentement supprimé : 401", async () => {
      const { client, token } = await obtainToken(app, owner.cookie);
      await app.basePrisma.$executeRaw`DELETE FROM "oauthConsent" WHERE "clientId" = ${client.client_id}`;
      expect((await mcpPost(app, token.access_token, TOOLS_LIST)).status).toBe(401);
    });

    it("refresh : le nouveau JWT est accepté par /mcp", async () => {
      const { client, token } = await obtainToken(app, owner.cookie);
      expect(token.refresh_token).toBeTruthy();

      const refreshed = await refreshToken(app, { clientId: client.client_id, refreshToken: token.refresh_token as string });
      expect(refreshed.status, JSON.stringify(refreshed.json)).toBe(200);
      expect(refreshed.json.access_token.split(".")).toHaveLength(3);
      expect((await mcpPost(app, refreshed.json.access_token, TOOLS_LIST)).status).toBe(200);
    });

    it("membre retiré de l'org : 403 à l'appel suivant (rôle relu en base)", async () => {
      const member = await signup(app, "oauth-removed");
      await addMember(app, owner.cookie, orgId, member.userId, "member");
      await setActive(app, member.cookie, orgId);
      const { token } = await obtainToken(app, member.cookie);
      expect((await mcpPost(app, token.access_token, TOOLS_LIST)).status).toBe(200);

      await app.basePrisma.$executeRaw`DELETE FROM "member" WHERE "organizationId" = ${orgId} AND "userId" = ${member.userId}`;
      expect((await mcpPost(app, token.access_token, TOOLS_LIST)).status).toBe(403);
    });
  });

  describe("enregistrement dynamique borné (T-05-19, Pitfall 9)", () => {
    const countClients = (name: string) =>
      app.basePrisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM "oauthClient" WHERE name = ${name}`.then((rows) => rows[0].n);

    it("redirect_uri hors liste : 400 invalid_redirect_uri, aucun client créé", async () => {
      const name = `Hameconnage-${Date.now()}`;
      const res = await registerClientRaw(app, {
        redirect_uris: ["https://evil.test/cb"],
        client_name: name,
        token_endpoint_auth_method: "none",
      });
      expect(res.status).toBe(400);
      expect(res.json.error).toBe("invalid_redirect_uri");
      expect(await countClients(name)).toBe(0);
    });

    it("portée hors nolvi:read, nolvi:write, offline_access : refus, aucun client créé", async () => {
      const name = `Portee-${Date.now()}`;
      const res = await registerClientRaw(app, {
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        scope: "nolvi:read admin",
        client_name: name,
        token_endpoint_auth_method: "none",
      });
      expect(res.status).toBe(400);
      expect(await countClients(name)).toBe(0);
    });

    it("un compte connecté ne contourne pas la liste par les routes de gestion de clients du plugin", async () => {
      const name = `Contournement-${Date.now()}`;
      for (const path of ["/api/auth/oauth2/create-client", "/api/auth/oauth2/register"]) {
        const res = await fetch(`${app.baseUrl}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: owner.cookie },
          body: JSON.stringify({ redirect_uris: ["https://evil.test/cb"], client_name: name, token_endpoint_auth_method: "none" }),
        });
        expect(res.status, path).toBeGreaterThanOrEqual(400);
      }
      expect(await countClients(name)).toBe(0);
    });

    it("callbacks de Claude et de ChatGPT : enregistrement accepté", async () => {
      for (const redirectUri of [
        "https://claude.ai/api/mcp/auth_callback",
        "https://chatgpt.com/connector_platform_oauth_redirect",
      ]) {
        const client = await registerClient(app, { redirectUri });
        expect(client.client_id).toBeTruthy();
      }
    });
  });

  describe("découverte (RFC 9728, RFC 8414, Pitfall 7)", () => {
    it("PRM sur /mcp et à la racine : JSON, resource exacte, serveur d'autorisation de Better Auth", async () => {
      for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
        const res = await fetch(`${app.baseUrl}${path}`);
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toContain("application/json");
        expect(await res.json()).toMatchObject({
          resource: `${process.env.BETTER_AUTH_URL}/mcp`,
          authorization_servers: [`${process.env.BETTER_AUTH_URL}/api/auth`],
          scopes_supported: ["nolvi:read", "nolvi:write", "offline_access"],
          bearer_methods_supported: ["header"],
        });
      }
    });

    it("métadonnées du serveur d'autorisation : enregistrement, jeton, PKCE S256, émetteur", async () => {
      const res = await fetch(`${app.baseUrl}/.well-known/oauth-authorization-server/api/auth`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/json");
      const meta = (await res.json()) as Record<string, unknown>;
      expect(meta.issuer).toBe(`${process.env.BETTER_AUTH_URL}/api/auth`);
      expect(meta.registration_endpoint).toBe(`${process.env.BETTER_AUTH_URL}/api/auth/oauth2/register`);
      expect(meta.token_endpoint).toBe(`${process.env.BETTER_AUTH_URL}/api/auth/oauth2/token`);
      expect(meta.code_challenge_methods_supported).toContain("S256");
      expect(meta.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
    });

    it("la route /token du plugin JWT est fermée", async () => {
      const res = await fetch(`${app.baseUrl}/api/auth/token`, { headers: { cookie: owner.cookie } });
      expect(res.status).toBe(404);
    });
  });

  describe("répertoire des connecteurs Claude (INT-06)", () => {
    const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
    // Les URL publiées pointent sur BETTER_AUTH_URL ; en test le serveur écoute sur app.baseUrl : on garde le chemin.
    const local = (published: string): string => `${app.baseUrl}${new URL(published).pathname}`;

    it("parcours du connecteur : 401 avec resource_metadata, métadonnées, enregistrement, PKCE S256, jeton, /mcp", async () => {
      // 1. Sans jeton : le défi WWW-Authenticate désigne les métadonnées de la ressource protégée.
      const challenge401 = await mcpPost(app, null, TOOLS_LIST);
      expect(challenge401.status).toBe(401);
      const header = challenge401.headers.get("www-authenticate") ?? "";
      const metadataUrl = /^Bearer resource_metadata="([^"]+)"$/.exec(header)?.[1];
      expect(header).toBe(`Bearer resource_metadata="${process.env.BETTER_AUTH_URL}/.well-known/oauth-protected-resource/mcp"`);
      expect(metadataUrl).toBeTruthy();

      // 2. Métadonnées de la ressource : elles nomment le serveur d'autorisation.
      const prmRes = await fetch(local(metadataUrl as string));
      expect(prmRes.status).toBe(200);
      const prm = (await prmRes.json()) as { resource: string; authorization_servers: string[] };
      expect(prm.resource).toBe(mcpResource());
      const issuer = new URL(prm.authorization_servers[0]);

      // 3. Métadonnées du serveur d'autorisation (RFC 8414 : le chemin de l'émetteur suit le segment well-known).
      const asRes = await fetch(`${app.baseUrl}/.well-known/oauth-authorization-server${issuer.pathname}`);
      expect(asRes.status).toBe(200);
      const meta = (await asRes.json()) as {
        registration_endpoint: string;
        token_endpoint: string;
        code_challenge_methods_supported: string[];
      };
      expect(meta.registration_endpoint).toBeTruthy();
      expect(meta.token_endpoint).toBeTruthy();
      expect(meta.code_challenge_methods_supported).toContain("S256");

      // 4. Enregistrement dynamique avec le rappel de Claude, client public.
      const registration = await fetch(local(meta.registration_endpoint), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          redirect_uris: [CLAUDE_CALLBACK],
          client_name: "Claude",
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
        }),
      });
      expect([200, 201]).toContain(registration.status);
      const client = (await registration.json()) as { client_id: string };
      expect(client.client_id).toBeTruthy();

      // 5. Autorisation PKCE S256, consentement accepté, code renvoyé sur le rappel de Claude.
      const { verifier, challenge } = pkcePair();
      const outcome = await authorizeWithConsent(app, owner.cookie, {
        clientId: client.client_id,
        challenge,
        redirectUri: CLAUDE_CALLBACK,
      });
      expect(outcome.redirectTo.startsWith(`${CLAUDE_CALLBACK}?`)).toBe(true);
      expect(outcome.code).toBeTruthy();

      // 6. Échange du code au token_endpoint publié, en application/x-www-form-urlencoded.
      const tokenRes = await fetch(local(meta.token_endpoint), {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: client.client_id,
          code: outcome.code as string,
          code_verifier: verifier,
          redirect_uri: CLAUDE_CALLBACK,
          resource: prm.resource,
        }).toString(),
      });
      const token = (await tokenRes.json()) as { access_token: string; refresh_token?: string };
      expect(tokenRes.status, JSON.stringify(token)).toBe(200);
      expect(token.access_token).toBeTruthy();
      expect(token.refresh_token).toBeTruthy();

      // 7. Le jeton obtenu est accepté par /mcp.
      const list = await mcpPost(app, token.access_token, TOOLS_LIST);
      expect(list.status).toBe(200);
    });

    it("refresh d'un client public de Claude : nouveau jeton accepté, rotation observée sur le jeton d'origine", async () => {
      const client = await registerClient(app, { redirectUri: CLAUDE_CALLBACK, name: "Claude" });
      const { verifier, challenge } = pkcePair();
      const outcome = await authorizeWithConsent(app, owner.cookie, {
        clientId: client.client_id,
        challenge,
        redirectUri: CLAUDE_CALLBACK,
      });
      const first = await exchangeCode(app, {
        clientId: client.client_id,
        code: outcome.code as string,
        verifier,
        redirectUri: CLAUDE_CALLBACK,
      });
      expect(first.status, JSON.stringify(first.json)).toBe(200);
      const original = first.json.refresh_token as string;

      const rotated = await refreshToken(app, { clientId: client.client_id, refreshToken: original });
      expect(rotated.status, JSON.stringify(rotated.json)).toBe(200);
      expect((await mcpPost(app, rotated.json.access_token, TOOLS_LIST)).status).toBe(200);

      const reused = await refreshToken(app, { clientId: client.client_id, refreshToken: original });
      expect({ status: reused.status, error: reused.json.error }).toEqual({ status: 400, error: "invalid_grant" });
    });
  });
});
