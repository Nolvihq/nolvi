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
// transmettre à une plateforme agréée restent dans Nolvi (D-11). Vérifiés dans les deux langues (I18N-01, D-24) :
// les mots anglais comme mots entiers avec leurs formes (issued, sending, deleted...), les verbes français en sous-chaîne.
// Phase 2 : le remboursement reste une action owner de l'interface (D-01, D-21). « refund » couvre refunds, refunded,
// refunding ; « rembours » (sous-chaîne) couvre rembourser, remboursement, remboursé.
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
  "refund",
  "rembours",
];
const FRENCH_FORBIDDEN = ["émettre", "envoyer", "signer", "supprimer", "transmettre", "rembours"];
const ENGLISH_FORBIDDEN = FORBIDDEN_WORDS.filter((word) => !FRENCH_FORBIDDEN.includes(word));

// « issue » reconnaît issue, issues, issued, issuing ; « cancel » reconnaît canceled, cancelling, etc.
function englishForm(word: string): RegExp {
  const stem = word.replace(/e$/, "");
  return new RegExp(`\\b${stem}(?:e|es|d|ed|s|ing|led|ling|ted|ting)?\\b`, "i");
}

// Texte français : tous les mots en sous-chaîne, comme avant l'anglais. Texte anglais : mots entiers (« designed » ne
// contient pas « sign »), plus les verbes français en sous-chaîne.
function forbiddenIn(text: string, locale: "fr" | "en"): string[] {
  const lower = text.toLowerCase();
  if (locale === "fr") return FORBIDDEN_WORDS.filter((word) => lower.includes(word));
  return [
    ...FRENCH_FORBIDDEN.filter((word) => lower.includes(word)),
    ...ENGLISH_FORBIDDEN.filter((word) => englishForm(word).test(text)),
  ];
}
const READ_ONLY_MESSAGE =
  "Cette connexion est en lecture seule. Reconnectez l'assistant sans cocher « Lecture seule » pour créer des brouillons.";

interface SchemaNode {
  description?: string;
  properties?: Record<string, SchemaNode>;
  items?: SchemaNode;
}
interface ToolListing {
  name: string;
  title?: string;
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

// Toutes les descriptions d'entrée, y compris imbriquées, pour vérifier qu'aucune clé de catalogue n'est servie telle quelle.
function describedTexts(node: SchemaNode): string[] {
  const own = Object.values(node.properties ?? {}).flatMap((child) => [
    ...(child.description ? [child.description] : []),
    ...describedTexts(child),
  ]);
  return [...own, ...(node.items ? describedTexts(node.items) : [])];
}

describe("surface d'outils MCP figée (MCP-03, D-11)", () => {
  let app: TestApp;
  let owner: SignedUp;
  let orgId: string;
  let fullKey: string;
  let englishKey: string;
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

    // Organisation anglophone : le serveur est construit avec la langue de l'organisation (I18N-01, D-24).
    const ownerEn = await signup(app, "ts-owner-en");
    const orgEn = await createTestOrg(app, ownerEn.cookie, "TsOrgEn");
    await app.basePrisma.organization.update({ where: { id: orgEn }, data: { defaultLocale: "en" } });
    englishKey = (await createMcpApiKey(app, orgEn, ownerEn.userId)).key;
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("tools/list d'une connexion complète égale exactement la liste revue de 17 outils", async () => {
    const names = (await listTools(fullKey)).map((tool) => tool.name).sort();
    expect(REVIEWED_TOOLS).toHaveLength(17);
    expect(names).toEqual([...REVIEWED_TOOLS]);
  });

  it.each([
    ["fr", () => fullKey],
    ["en", () => englishKey],
  ] as const)(
    "aucun nom ni description (%s) ne propose d'émettre, envoyer, signer, supprimer, annuler ou transmettre",
    async (locale, key) => {
      const tools = await listTools(key());
      expect(tools).toHaveLength(17);
      for (const tool of tools) {
        const found = forbiddenIn(`${tool.name} ${tool.title ?? ""} ${tool.description ?? ""}`, locale);
        expect(found, `${tool.name} (${locale}) contient un mot d'action interdit`).toEqual([]);
      }
    },
  );

  it("le garde-fou détecte bien les mots d'action dans les deux langues, formes comprises", () => {
    expect(forbiddenIn("Lists drafts. It can send an invoice.", "en")).toEqual(["send"]);
    expect(forbiddenIn("Issued invoices, sending and deleting are refused.", "en")).toEqual(["issue", "send", "delete"]);
    expect(forbiddenIn("Cancelled and transmitted documents.", "en")).toEqual(["cancel", "transmit"]);
    expect(forbiddenIn("A signed project and a designed grid.", "en")).toEqual(["sign"]);
    expect(forbiddenIn("Peut envoyer et signer.", "en")).toEqual(["envoyer", "signer"]);
    expect(forbiddenIn("Peut envoyer et émettre.", "fr")).toEqual(["émettre", "envoyer"]);
  });

  it("organisation anglophone : tous les textes sont en anglais, aucune clé de catalogue ne fuit, les noms ne changent pas", async () => {
    const english = await listTools(englishKey);
    const french = await listTools(fullKey);
    expect(english.map((tool) => tool.name).sort()).toEqual([...REVIEWED_TOOLS]);
    for (const tool of english) {
      const sibling = french.find((candidate) => candidate.name === tool.name);
      expect(tool.description, tool.name).not.toBe(sibling?.description);
      expect(tool.description, tool.name).not.toMatch(/^mcp./);
      // Titre lisible (répertoire Claude) : présent, traduit, sans clé de catalogue.
      expect(tool.title, tool.name).toBeTruthy();
      expect(tool.title, tool.name).not.toBe(sibling?.title);
      expect(tool.title, tool.name).not.toMatch(/^(tools|mcp)\./);
      expect(undescribedProperties(tool.inputSchema, tool.name)).toEqual([]);
      for (const text of describedTexts(tool.inputSchema)) expect(text, tool.name).not.toMatch(/^mcp.|^[a-z_]+(.[a-z_]+)+$/);
    }
  });

  it("annotations exactes : écritures destructiveHint vrai, lectures readOnlyHint vrai, seule la génération IA ouverte sur le monde", async () => {
    for (const tool of await listTools(fullKey)) {
      if (WRITE_TOOLS.has(tool.name)) {
        expect(tool.annotations, tool.name).toEqual({
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          // Seul outil qui appelle le fournisseur IA de l'organisation.
          openWorldHint: tool.name === "generate_proposal_draft",
        });
      } else {
        expect(tool.annotations, tool.name).toEqual({ readOnlyHint: true, openWorldHint: false });
      }
    }
  });

  it("organisation francophone : chaque outil a un titre lisible, sans clé de catalogue", async () => {
    for (const tool of await listTools(fullKey)) {
      expect(typeof tool.title, tool.name).toBe("string");
      expect(tool.title?.trim(), tool.name).toBeTruthy();
      expect(tool.title, tool.name).not.toMatch(/^(tools|mcp)\./);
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
