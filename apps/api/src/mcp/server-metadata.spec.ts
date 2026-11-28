import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { KESSEL_VERSION } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { createMcpApiKey, createTestOrg, mcpRpc } from "../test-helpers/mcp-client";

// Validation Nyquist 07.1 : 05 IN-06 (version unique) et 05 IN-04 (templateId n'est plus annoncé).

interface SchemaNode {
  properties?: Record<string, unknown>;
}

describe("métadonnées du serveur MCP (07.1)", () => {
  let app: TestApp;
  let owner: SignedUp;
  let key: string;

  beforeAll(async () => {
    app = await bootTestApp({ env: { AI_PROVIDER: undefined } });
    owner = await signup(app, "meta-owner");
    const orgId = await createTestOrg(app, owner.cookie, "MetaOrg");
    key = (await createMcpApiKey(app, orgId, owner.userId)).key;
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("initialize annonce la version KESSEL_VERSION, pas un littéral périmé", async () => {
    const init = await mcpRpc(app, key, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "kessel-test", version: "0.0.0" },
    });

    const info = (init.result as { serverInfo?: { name: string; version: string } }).serverInfo;
    expect(info?.name).toBe("kessel");
    expect(info?.version).toBe(KESSEL_VERSION);
    expect(KESSEL_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("generate_proposal_draft n'annonce plus templateId dans son schéma d'entrée", async () => {
    const rpc = await mcpRpc(app, key, "tools/list");
    const tools = (rpc.result?.tools ?? []) as Array<{ name: string; inputSchema: SchemaNode }>;
    const tool = tools.find((t) => t.name === "generate_proposal_draft");

    expect(tool).toBeDefined();
    expect(Object.keys(tool?.inputSchema.properties ?? {})).not.toContain("templateId");
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toContain("dealId");
  });

  it.each(["fr", "en"])("le catalogue mcp.json (%s) ne décrit plus templateId", (locale) => {
    const raw = readFileSync(join(__dirname, "..", "i18n", locale, "mcp.json"), "utf8");

    expect(raw).not.toMatch(/templateId/i);
  });
});
