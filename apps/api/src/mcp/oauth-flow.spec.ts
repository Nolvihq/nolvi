import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { mcpRpc } from "../test-helpers/mcp-client";
import {
  authorizeWithConsent,
  exchangeCode,
  mcpResource,
  pkcePair,
  registerClient,
} from "../test-helpers/oauth-flow";

// e2e du parcours OAuth des connecteurs d'assistants (plan 06, MCP-04, D-01) : sans navigateur, sur Postgres réel.
// Un seul bootTestApp pour la spec (les options de better-auth sont figées à l'import, Pitfall 11).
// BETTER_AUTH_URL vaut http://localhost en test : l'émetteur est http://localhost/api/auth, la ressource http://localhost/mcp.

async function activeOrgId(app: TestApp, cookie: string): Promise<string> {
  const res = await fetch(`${app.baseUrl}/api/auth/get-session`, { headers: { cookie } });
  const body = (await res.json()) as { session: { activeOrganizationId: string } };
  return body.session.activeOrganizationId;
}

describe("e2e OAuth des connecteurs (MCP-04)", () => {
  let app: TestApp;
  let owner: SignedUp;
  let orgId: string;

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
      expect(connection).toMatchObject({ userId: owner.userId, readOnly: false, lastUsedAt: null });
      expect(mcpResource()).toBe(`${process.env.BETTER_AUTH_URL}/mcp`);
    });
  });
});
