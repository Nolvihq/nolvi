import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { seedProject, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { createMcpApiKey, createTestOrg, mcpCallTool, mcpRpc } from "../test-helpers/mcp-client";

// e2e du serveur MCP (plan 05) : montage sans état du SDK v2 sur Nest, clé API, isolation par org.
// Un seul bootTestApp pour la spec (règle du harnais).

interface ProjectPage {
  items: Array<{ id: string; title: string; hourlyRate?: string }>;
  page: number;
  total: number;
  hasMore: boolean;
}

describe("e2e /mcp (MCP-01, D-01)", () => {
  let app: TestApp;
  let ownerA: SignedUp;
  let orgA: string;
  let projectA: string;
  let keyA: string;

  beforeAll(async () => {
    app = await bootTestApp();
    ownerA = await signup(app, "mcp-owner-a");
    orgA = await createTestOrg(app, ownerA.cookie, "McpOrgA");
    projectA = await seedProject(app, ownerA.cookie);
    keyA = (await createMcpApiKey(app, orgA, ownerA.userId)).key;
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("tools/list (ère legacy, sans session) contient list_projects", async () => {
    const init = await mcpRpc(app, keyA, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "kessel-test", version: "0.0.0" },
    });
    expect(init.error).toBeUndefined();

    const list = await mcpRpc(app, keyA, "tools/list");
    const names = ((list.result?.tools ?? []) as Array<{ name: string }>).map((tool) => tool.name);
    expect(names).toContain("list_projects");
  });

  it("tools/call list_projects renvoie le projet de l'org de la clé", async () => {
    const result = await mcpCallTool(app, keyA, "list_projects");
    expect(result.isError).toBe(false);
    const page = result.data as ProjectPage;
    expect(page.items.map((p) => p.id)).toEqual([projectA]);
  });
});
