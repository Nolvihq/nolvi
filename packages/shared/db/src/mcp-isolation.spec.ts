import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startPostgres } from "../../../../tests/setup/testcontainers";
import { applyMigrations } from "../../../../tests/setup/migrations";

// Test d'ISOLATION CROSS-TENANT de McpConnection et McpAudit (v1.3 Phase 5, T-05-01) — real Postgres, AUCUN mock.
// Org B ne lit, ne modifie et ne supprime jamais une connexion d'assistant ni une ligne du journal MCP d'Org A.

const ORG_A = "org-mcp-iso-A";
const ORG_B = "org-mcp-iso-B";

type ForOrg = typeof import("./tenant-client").forOrg;
type BasePrisma = typeof import("./client").basePrisma;
type CloseDb = typeof import("./client").closeDb;

describe("mcp-isolation: Org B cannot read/write Org A McpConnection / McpAudit (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let forOrg: ForOrg;
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let connectionAId: string;
  let auditAId: string;

  beforeAll(async () => {
    pg = await startPostgres();
    applyMigrations(pg.uri);

    process.env.DATABASE_URL = pg.uri;
    ({ forOrg } = await import("./tenant-client"));
    ({ basePrisma, closeDb } = await import("./client"));

    await basePrisma.organization.create({ data: { id: ORG_A, name: "Org A", slug: "org-mcp-a" } });
    await basePrisma.organization.create({ data: { id: ORG_B, name: "Org B", slug: "org-mcp-b" } });

    const connectionA = await forOrg(ORG_A).mcpConnection.create({
      data: { userId: "user-a", clientId: "client-1", clientName: "Assistant A", readOnly: true } as never,
    });
    connectionAId = (connectionA as { id: string }).id;
    await forOrg(ORG_B).mcpConnection.create({
      data: { userId: "user-b", clientId: "client-1", clientName: "Assistant B", readOnly: false } as never,
    });

    const auditA = await forOrg(ORG_A).mcpAudit.create({
      data: { userId: "user-a", connectionId: connectionAId, tool: "list_clients", outcome: "OK" } as never,
    });
    auditAId = (auditA as { id: string }).id;
    await forOrg(ORG_B).mcpAudit.create({
      data: { userId: "user-b", tool: "list_clients", outcome: "REFUSED_SCOPE" } as never,
    });
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  it("garde-fou anti faux-vert : Org A lit sa propre connexion et son propre journal", async () => {
    const connections = await forOrg(ORG_A).mcpConnection.findMany();
    const audits = await forOrg(ORG_A).mcpAudit.findMany();
    expect(connections.map((c: { clientName: string }) => c.clientName)).toEqual(["Assistant A"]);
    expect(audits).toHaveLength(1);
  });

  it("Org B ne lit aucune connexion d'Org A (findMany, findFirst, count)", async () => {
    const list = await forOrg(ORG_B).mcpConnection.findMany();
    expect(list.map((c: { clientName: string }) => c.clientName)).toEqual(["Assistant B"]);
    expect(await forOrg(ORG_B).mcpConnection.findFirst({ where: { id: connectionAId } })).toBeNull();
    expect(await forOrg(ORG_B).mcpConnection.count({ where: { id: connectionAId } })).toBe(0);
  });

  it("Org B ne lit aucune ligne du journal MCP d'Org A", async () => {
    const list = await forOrg(ORG_B).mcpAudit.findMany();
    expect(list).toHaveLength(1);
    expect(await forOrg(ORG_B).mcpAudit.findFirst({ where: { id: auditAId } })).toBeNull();
  });

  it("Org B ne modifie ni ne supprime la connexion d'Org A", async () => {
    const updated = await forOrg(ORG_B).mcpConnection.updateMany({
      where: { id: connectionAId },
      data: { readOnly: false },
    });
    const deleted = await forOrg(ORG_B).mcpConnection.deleteMany({ where: { id: connectionAId } });
    expect(updated.count).toBe(0);
    expect(deleted.count).toBe(0);

    const row = await basePrisma.mcpConnection.findUniqueOrThrow({ where: { id: connectionAId } });
    expect(row.readOnly).toBe(true);
  });

  it("une écriture forOrg(B) force l'orgId de B, même si l'appelant en fournit un autre", async () => {
    const created = await forOrg(ORG_B).mcpConnection.create({
      data: { orgId: ORG_A, userId: "user-b", clientId: "client-2", clientName: "Forcée", readOnly: true } as never,
    });
    expect((created as { orgId: string }).orgId).toBe(ORG_B);
  });
});
