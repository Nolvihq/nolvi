import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { McpSettingsDto } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { addMember, setActive, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { createMcpApiKey, mcpCallTool, mcpPost } from "../test-helpers/mcp-client";
import { authorize, consentQuery, obtainToken, pkcePair, postConsent, registerClient } from "../test-helpers/oauth-flow";

// e2e interrupteur MCP de l'org (plan 11, D-05, U-04, U-11) : distinct du réglage IA, relu à chaque appel.
// Un seul bootTestApp pour la spec (les options de better-auth sont figées à l'import, Pitfall 11).

const TOOLS_LIST = { jsonrpc: "2.0", id: 1, method: "tools/list" };
const SETTINGS_URL = "/api/settings/mcp";

describe("e2e interrupteur MCP de l'org (D-05)", () => {
  let app: TestApp;
  let owner: SignedUp;
  let member: SignedUp;
  let orgId: string;
  let oauthToken: string;
  let apiKey: string;
  let otherKey: string;

  async function activeOrgId(cookie: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}/api/auth/get-session`, { headers: { cookie } });
    const body = (await res.json()) as { session: { activeOrganizationId: string } };
    return body.session.activeOrganizationId;
  }

  const getSettings = (cookie: string) => fetch(`${app.baseUrl}${SETTINGS_URL}`, { headers: { cookie } });
  const patchSettings = (cookie: string, body: unknown) =>
    fetch(`${app.baseUrl}${SETTINGS_URL}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });
  const patchAi = (cookie: string, enabled: boolean) =>
    fetch(`${app.baseUrl}/api/orgs/me/ai`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ enabled }),
    });

  beforeAll(async () => {
    app = await bootTestApp();
    owner = await signup(app, "switch-owner");
    orgId = await activeOrgId(owner.cookie);
    member = await signup(app, "switch-member");
    await addMember(app, owner.cookie, orgId, member.userId, "member");
    await setActive(app, member.cookie, orgId);

    oauthToken = (await obtainToken(app, owner.cookie)).token.access_token;
    apiKey = (await createMcpApiKey(app, orgId, owner.userId)).key;

    const stranger = await signup(app, "switch-stranger");
    otherKey = (await createMcpApiKey(app, await activeOrgId(stranger.cookie), stranger.userId)).key;
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("lecture et écriture du réglage", () => {
    it("un membre lit { enabled, url, publicUrlIsLocal } ; l'adresse est celle de l'API", async () => {
      const res = await getSettings(member.cookie);
      expect(res.status).toBe(200);
      expect((await res.json()) as McpSettingsDto).toEqual({
        enabled: true,
        url: "http://localhost/mcp",
        publicUrlIsLocal: true,
      });
    });

    it("un membre ne peut pas modifier : 403 et le réglage reste actif", async () => {
      const res = await patchSettings(member.cookie, { enabled: false });
      expect(res.status).toBe(403);
      expect((await app.basePrisma.organization.findUniqueOrThrow({ where: { id: orgId } })).mcpEnabled).toBe(true);
    });

    it("l'owner envoie une valeur non booléenne : 400", async () => {
      expect((await patchSettings(owner.cookie, { enabled: "non" })).status).toBe(400);
      expect((await patchSettings(owner.cookie, {})).status).toBe(400);
    });
  });

  describe("coupure par l'owner", () => {
    it("coupé : connexion OAuth et clé API de l'org refusées en 403 avec le message D-05, consentement refusé, autre org intacte", async () => {
      const client = await registerClient(app);
      const { challenge } = pkcePair();
      const query = consentQuery(await authorize(app, owner.cookie, { clientId: client.client_id, challenge }));

      const patched = await patchSettings(owner.cookie, { enabled: false });
      expect(patched.status).toBe(200);
      expect(((await patched.json()) as McpSettingsDto).enabled).toBe(false);
      try {
        // Import dynamique : @kessel/auth lit DATABASE_URL à l'import, posée par bootTestApp.
        const { MCP_DISABLED_MESSAGE } = await import("./mcp-auth.guard");
        for (const token of [oauthToken, apiKey]) {
          const res = await mcpPost(app, token, TOOLS_LIST);
          expect(res.status).toBe(403);
          expect(res.text).toContain(MCP_DISABLED_MESSAGE);
        }
        const consent = await postConsent(app, owner.cookie, { accept: true, readOnly: false, query });
        expect(consent.status).toBe(403);
        expect(consent.json).toMatchObject({ code: "MCP_DISABLED" });
        expect((await mcpPost(app, otherKey, TOOLS_LIST)).status).toBe(200);
        expect(((await (await getSettings(member.cookie)).json()) as McpSettingsDto).enabled).toBe(false);
      } finally {
        await patchSettings(owner.cookie, { enabled: true });
      }
    });

    it("réactivé : les connexions existantes fonctionnent de nouveau sans nouveau consentement", async () => {
      await patchSettings(owner.cookie, { enabled: false });
      expect((await mcpPost(app, oauthToken, TOOLS_LIST)).status).toBe(403);
      await patchSettings(owner.cookie, { enabled: true });
      expect((await mcpPost(app, oauthToken, TOOLS_LIST)).status).toBe(200);
      expect((await mcpPost(app, apiKey, TOOLS_LIST)).status).toBe(200);
    });
  });

  describe("distinct du réglage IA", () => {
    it("IA de l'org coupée, MCP actif : list_projects répond normalement", async () => {
      expect((await patchAi(owner.cookie, false)).status).toBe(200);
      try {
        const result = await mcpCallTool(app, oauthToken, "list_projects");
        expect(result.isError).toBe(false);
        expect(((await (await getSettings(owner.cookie)).json()) as McpSettingsDto).enabled).toBe(true);
      } finally {
        await patchAi(owner.cookie, true);
      }
    });
  });
});
