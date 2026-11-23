import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { McpConnectionDto } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { addMember, setActive, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { mcpPost } from "../test-helpers/mcp-client";
import { obtainToken, refreshToken, type RegisteredClient, type TokenResponse } from "../test-helpers/oauth-flow";

// e2e liste et révocation des connexions d'assistants (plan 11, MCP-04, D-04, U-17, U-21) : sans navigateur, sur
// Postgres réel. Un seul bootTestApp pour la spec (les options de better-auth sont figées à l'import, Pitfall 11).

const TOOLS_LIST = { jsonrpc: "2.0", id: 1, method: "tools/list" };
const LIST_URL = "/api/settings/mcp-connections";

interface Connected {
  client: RegisteredClient;
  token: TokenResponse;
}

describe("e2e connexions d'assistants : liste et révocation (MCP-04, D-04)", () => {
  let app: TestApp;
  let owner: SignedUp;
  let member: SignedUp;
  let orgId: string;

  async function activeOrgId(cookie: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}/api/auth/get-session`, { headers: { cookie } });
    const body = (await res.json()) as { session: { activeOrganizationId: string } };
    return body.session.activeOrganizationId;
  }

  const list = async (cookie: string) => {
    const res = await fetch(`${app.baseUrl}${LIST_URL}`, { headers: { cookie } });
    return { status: res.status, json: (await res.json()) as McpConnectionDto[] };
  };

  const connectionId = async (userId: string, client: RegisteredClient): Promise<string> =>
    (await app.basePrisma.mcpConnection.findFirstOrThrow({ where: { orgId, userId, clientId: client.client_id } })).id;

  const revoke = (cookie: string, id: string) =>
    fetch(`${app.baseUrl}${LIST_URL}/${id}`, { method: "DELETE", headers: { cookie } });

  const callMcp = (token: TokenResponse) => mcpPost(app, token.access_token, TOOLS_LIST);

  let ownerConn: Connected;
  let memberConn: Connected;

  beforeAll(async () => {
    app = await bootTestApp();
    owner = await signup(app, "conn-owner");
    orgId = await activeOrgId(owner.cookie);
    member = await signup(app, "conn-member");
    await addMember(app, owner.cookie, orgId, member.userId, "member");
    await setActive(app, member.cookie, orgId);

    ownerConn = await obtainToken(app, owner.cookie);
    memberConn = await obtainToken(app, member.cookie);
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("tracer", () => {
    it("liste du membre : sa seule connexion, jamais utilisée ; un appel /mcp renseigne la dernière utilisation", async () => {
      const before = await list(member.cookie);
      expect(before.status).toBe(200);
      expect(before.json).toHaveLength(1);
      expect(before.json[0]).toMatchObject({
        id: await connectionId(member.userId, memberConn.client),
        userId: member.userId,
        readOnly: false,
        lastUsedAt: null,
      });
      expect(typeof before.json[0].createdAt).toBe("string");

      expect((await callMcp(memberConn.token)).status).toBe(200);

      const after = await list(member.cookie);
      expect(after.json[0].lastUsedAt).not.toBeNull();
    });

    it("liste de l'owner : toutes les connexions de l'org avec l'utilisateur, récemment utilisées d'abord, jamais utilisées en dernier", async () => {
      const result = await list(owner.cookie);
      expect(result.status).toBe(200);
      expect(result.json).toHaveLength(2);
      // Le membre vient d'appeler /mcp, l'owner jamais.
      expect(result.json.map((c) => c.userId)).toEqual([member.userId, owner.userId]);
      expect(result.json[0].userLabel).toBe("conn-member");
      expect(result.json[1].userLabel).toBe("conn-owner");
      expect(result.json[1].lastUsedAt).toBeNull();
    });

    it("le membre révoque sa connexion : 204, l'appel /mcp suivant avec le JWT encore valide répond 401, le refresh échoue", async () => {
      const id = await connectionId(member.userId, memberConn.client);
      expect((await callMcp(memberConn.token)).status).toBe(200);

      const res = await revoke(member.cookie, id);
      expect(res.status).toBe(204);

      expect((await callMcp(memberConn.token)).status).toBe(401);
      const refreshed = await refreshToken(app, {
        clientId: memberConn.client.client_id,
        refreshToken: memberConn.token.refresh_token as string,
      });
      expect(refreshed.status).toBeGreaterThanOrEqual(400);
      expect(refreshed.json.access_token).toBeUndefined();

      expect((await list(member.cookie)).json).toHaveLength(0);
      const consents = await app.basePrisma.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM "oauthConsent" WHERE "userId" = ${member.userId} AND "clientId" = ${memberConn.client.client_id}`;
      expect(consents[0].n).toBe(0);
    });
  });

  describe("droits de révocation (T-05-37, U-21)", () => {
    it("un membre ne peut pas révoquer la connexion d'un autre : 404, la connexion reste vivante", async () => {
      const id = await connectionId(owner.userId, ownerConn.client);
      const res = await revoke(member.cookie, id);
      expect(res.status).toBe(404);
      expect((await callMcp(ownerConn.token)).status).toBe(200);
    });

    it("identifiant inconnu ou d'une autre org : 404", async () => {
      expect((await revoke(owner.cookie, "00000000-0000-0000-0000-000000000000")).status).toBe(404);

      const stranger = await signup(app, "conn-stranger");
      const strangerConn = await obtainToken(app, stranger.cookie);
      const strangerOrg = await activeOrgId(stranger.cookie);
      const foreign = await app.basePrisma.mcpConnection.findFirstOrThrow({
        where: { orgId: strangerOrg, clientId: strangerConn.client.client_id },
      });
      expect((await revoke(owner.cookie, foreign.id)).status).toBe(404);
      expect((await callMcp(strangerConn.token)).status).toBe(200);
    });

    it("l'owner révoque la connexion d'un membre : 204 et l'assistant du membre est coupé", async () => {
      const second = await obtainToken(app, member.cookie);
      expect((await callMcp(second.token)).status).toBe(200);
      const id = await connectionId(member.userId, second.client);

      expect((await revoke(owner.cookie, id)).status).toBe(204);
      expect((await callMcp(second.token)).status).toBe(401);
      expect((await list(member.cookie)).json).toHaveLength(0);
    });

    it("un second appel de révocation sur la même connexion : 404", async () => {
      const again = await obtainToken(app, member.cookie);
      const id = await connectionId(member.userId, again.client);
      expect((await revoke(member.cookie, id)).status).toBe(204);
      expect((await revoke(member.cookie, id)).status).toBe(404);
    });
  });
});
