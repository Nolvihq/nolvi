import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { addMember, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { createMcpApiKey, createTestOrg, mcpCallTool, mcpRpc } from "../test-helpers/mcp-client";

// Instantané revu de la surface d'outils MCP (MCP-03, D-11). Un nouvel outil fait échouer cette spec tant qu'il
// n'est pas ajouté à REVIEWED_TOOLS après revue : rien n'est exposé à l'assistant par accident.

const REVIEWED_TOOLS = [
  "create_invoice_draft",
  "create_proposal_draft",
  "generate_proposal_draft",
  "get_invoice",
  "get_profitability",
  "get_project",
  "get_proposal",
  "list_billable_time",
  "list_deals",
  "list_invoices",
  "list_pricing_items",
  "list_projects",
  "list_proposals",
  "list_time_entries",
  "log_time",
  "update_invoice_draft",
  "update_proposal_draft",
] as const;
const WRITE_TOOLS = new Set<string>([
  "create_invoice_draft",
  "create_proposal_draft",
  "generate_proposal_draft",
  "log_time",
  "update_invoice_draft",
  "update_proposal_draft",
]);
const READ_TOOLS = REVIEWED_TOOLS.filter((name) => !WRITE_TOOLS.has(name));
// Mots d'action interdits dans un nom ou une description d'outil : émettre, envoyer, signer, supprimer, annuler,
// transmettre à une plateforme agréée restent dans Kessel (D-11).
const FORBIDDEN_WORDS = [
  "issue",
  "send",
  "sign",
  "delete",
  "cancel",
  "transmit",
  "émettre",
  "envoyer",
  "signer",
  "supprimer",
  "transmettre",
];
const READ_ONLY_MESSAGE =
  "Cette connexion est en lecture seule. Reconnectez l'assistant sans cocher « Lecture seule » pour créer des brouillons.";

interface SchemaNode {
  description?: string;
  properties?: Record<string, SchemaNode>;
  items?: SchemaNode;
}
interface ToolListing {
  name: string;
  description?: string;
  annotations?: Record<string, unknown>;
  inputSchema: SchemaNode;
}

// Chaque propriété d'entrée, y compris imbriquée, doit se décrire : le modèle ne lit rien d'autre.
function undescribedProperties(node: SchemaNode, path: string): string[] {
  const own = Object.entries(node.properties ?? {}).flatMap(([name, child]) => [
    ...(child.description?.trim() ? [] : [`${path}.${name}`]),
    ...undescribedProperties(child, `${path}.${name}`),
  ]);
  const items = node.items ? undescribedProperties(node.items, `${path}[]`) : [];
  return [...own, ...items];
}

describe("surface d'outils MCP figée (MCP-03, D-11)", () => {
  let app: TestApp;
  let owner: SignedUp;
  let orgId: string;
  let fullKey: string;
  let viewerKey: string;

  async function listTools(key: string): Promise<ToolListing[]> {
    const rpc = await mcpRpc(app, key, "tools/list");
    return (rpc.result?.tools ?? []) as ToolListing[];
  }

  beforeAll(async () => {
    app = await bootTestApp({ env: { AI_PROVIDER: undefined } });
    owner = await signup(app, "ts-owner");
    orgId = await createTestOrg(app, owner.cookie, "TsOrg");
    fullKey = (await createMcpApiKey(app, orgId, owner.userId)).key;
    const viewer = await signup(app, "ts-viewer");
    await addMember(app, owner.cookie, orgId, viewer.userId, "viewer");
    viewerKey = (await createMcpApiKey(app, orgId, viewer.userId)).key;
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("tools/list d'une connexion complète égale exactement la liste revue de 17 outils", async () => {
    const names = (await listTools(fullKey)).map((tool) => tool.name).sort();
    expect(REVIEWED_TOOLS).toHaveLength(17);
    expect(names).toEqual([...REVIEWED_TOOLS]);
  });

  it("aucun nom ni description ne propose d'émettre, envoyer, signer, supprimer, annuler ou transmettre", async () => {
    for (const tool of await listTools(fullKey)) {
      const text = `${tool.name} ${tool.description ?? ""}`.toLowerCase();
      for (const word of FORBIDDEN_WORDS) expect(text, `${tool.name} contient « ${word} »`).not.toContain(word);
    }
  });

  it("annotations exactes : écritures destructiveHint vrai, lectures readOnlyHint vrai, rien d'ouvert sur le monde", async () => {
    for (const tool of await listTools(fullKey)) {
      if (WRITE_TOOLS.has(tool.name)) {
        expect(tool.annotations, tool.name).toEqual({
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        });
      } else {
        expect(tool.annotations, tool.name).toEqual({ readOnlyHint: true, openWorldHint: false });
      }
    }
  });

  it("chaque outil a une description et chaque propriété d'entrée aussi", async () => {
    for (const tool of await listTools(fullKey)) {
      expect(tool.description?.trim(), `${tool.name} description`).toBeTruthy();
      expect(undescribedProperties(tool.inputSchema, tool.name)).toEqual([]);
    }
  });

  it("lecteur : les 11 outils de lecture seulement ; appel direct d'un outil d'écriture refusé et audité REFUSED_ROLE", async () => {
    const names = (await listTools(viewerKey)).map((tool) => tool.name).sort();
    expect(names).toEqual([...READ_TOOLS]);
    expect(READ_TOOLS).toHaveLength(11);

    const before = await app.basePrisma.timeEntry.count({ where: { orgId } });
    const result = await mcpCallTool(app, viewerKey, "log_time", {
      projectId: "00000000-0000-4000-8000-000000000000",
      date: "2026-03-02",
      durationMinutes: 30,
      description: "Lecteur",
    });

    expect(result.isError).toBe(true);
    expect(result.text).toBe(READ_ONLY_MESSAGE);
    expect(await app.basePrisma.timeEntry.count({ where: { orgId } })).toBe(before);
    const audit = await app.basePrisma.mcpAudit.findMany({ where: { orgId, tool: "log_time" } });
    expect(audit).toHaveLength(1);
    expect(audit[0].outcome).toBe("REFUSED_ROLE");
  });
});
