import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { addMember, seedProject, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import {
  createMcpApiKey,
  createTestOrg,
  mcpCallTool,
  mcpPost,
  mcpRpc,
  mcpRpcRaw,
} from "../test-helpers/mcp-client";

// e2e du serveur MCP (plan 05) : montage sans état du SDK v2 sur Nest, clé API, isolation par org.
// Un seul bootTestApp pour la spec (règle du harnais).

const NOT_FOUND = "Élément introuvable.";
const ZERO_WIDTH_SPACE = String.fromCharCode(0x200b);
const MCP_DISABLED_MESSAGE =
  "Les connexions d'assistants sont désactivées pour cette organisation. Demandez au propriétaire de les réactiver dans Kessel, page Assistants connectés.";

interface ProjectItem {
  id: string;
  title: string;
  hourlyRate?: string;
}
interface Page<T> {
  items: T[];
  page: number;
  total: number;
  hasMore: boolean;
}
interface ProposalItem {
  id: string;
  title: string;
}

describe("e2e /mcp (MCP-01, D-01)", () => {
  let app: TestApp;
  let ownerA: SignedUp;
  let ownerB: SignedUp;
  let orgA: string;
  let orgB: string;
  let projectA: string;
  let projectB: string;
  let proposalA: string;
  let proposalB: string;
  let keyA: string;
  let keyB: string;
  let memberKey: string;

  beforeAll(async () => {
    app = await bootTestApp();
    ownerA = await signup(app, "mcp-owner-a");
    orgA = await createTestOrg(app, ownerA.cookie, "McpOrgA");
    projectA = await seedProject(app, ownerA.cookie);
    keyA = (await createMcpApiKey(app, orgA, ownerA.userId)).key;

    ownerB = await signup(app, "mcp-owner-b");
    orgB = await createTestOrg(app, ownerB.cookie, "McpOrgB");
    projectB = await seedProject(app, ownerB.cookie);
    keyB = (await createMcpApiKey(app, orgB, ownerB.userId)).key;

    proposalA = (await app.basePrisma.proposal.findFirstOrThrow({ where: { orgId: orgA } })).id;
    proposalB = (await app.basePrisma.proposal.findFirstOrThrow({ where: { orgId: orgB } })).id;

    const member = await signup(app, "mcp-member-a");
    await addMember(app, ownerA.cookie, orgA, member.userId, "member");
    memberKey = (await createMcpApiKey(app, orgA, member.userId)).key;
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("tracer", () => {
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
      expect((result.data as Page<ProjectItem>).items.map((p) => p.id)).toEqual([projectA]);
    });
  });

  describe("authentification (D-01, T-05-14)", () => {
    it("sans en-tête : 401 avec WWW-Authenticate resource_metadata exact", async () => {
      const res = await mcpPost(app, null, { jsonrpc: "2.0", id: 1, method: "tools/list" });
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toBe(
        `Bearer resource_metadata="${process.env.BETTER_AUTH_URL}/.well-known/oauth-protected-resource/mcp"`,
      );
    });

    it("clé inconnue, clé révoquée et jeton mal formé : mêmes corps et en-tête (anti-énumération)", async () => {
      const revoked = (await createMcpApiKey(app, orgA, ownerA.userId, { revoked: true })).key;
      const body = { jsonrpc: "2.0", id: 1, method: "tools/list" };
      const results = await Promise.all([
        mcpPost(app, null, body),
        mcpPost(app, "ksl_live_inconnue", body),
        mcpPost(app, revoked, body),
        mcpPost(app, "abc", body),
      ]);
      for (const res of results) {
        expect(res.status).toBe(401);
        expect(res.text).toBe(results[0].text);
        expect(res.headers.get("www-authenticate")).toBe(results[0].headers.get("www-authenticate"));
      }
    });

    it("cookie de session web valide sans Bearer : 401", async () => {
      const res = await fetch(`${app.baseUrl}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          cookie: ownerA.cookie,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(res.status).toBe(401);
    });

    it("mcpEnabled faux : 403 avec le message D-05 dans error.message ; réactivé : l'appel repasse", async () => {
      await app.basePrisma.organization.update({ where: { id: orgA }, data: { mcpEnabled: false } });
      try {
        const res = await mcpRpcRaw(app, keyA, "tools/list");
        expect(res.status).toBe(403);
        const body = res.json as { jsonrpc: string; error: { code: number; message: string }; id: unknown };
        expect(body.jsonrpc).toBe("2.0");
        expect(body.error.message).toBe(MCP_DISABLED_MESSAGE);
        expect(body.id).toBeNull();
      } finally {
        await app.basePrisma.organization.update({ where: { id: orgA }, data: { mcpEnabled: true } });
      }
      const again = await mcpRpcRaw(app, keyA, "tools/list");
      expect(again.status).toBe(200);
    });

    it("mcpEnabled faux, organisation en anglais : le refus est en anglais", async () => {
      await app.basePrisma.organization.update({ where: { id: orgA }, data: { mcpEnabled: false, defaultLocale: "en" } });
      try {
        const res = await mcpRpcRaw(app, keyA, "tools/list");
        expect(res.status).toBe(403);
        const body = res.json as { error: { message: string } };
        expect(body.error.message).toBe(
          "Assistant connections are switched off for this organisation. Ask the owner to switch them back on in Kessel, on the Connected assistants page.",
        );
      } finally {
        await app.basePrisma.organization.update({ where: { id: orgA }, data: { mcpEnabled: true, defaultLocale: "fr" } });
      }
    });

    it("créateur retiré de l'org : 403 à l'appel suivant (rôle relu en base)", async () => {
      const leaver = await signup(app, "mcp-leaver");
      await addMember(app, ownerA.cookie, orgA, leaver.userId, "member");
      const { key } = await createMcpApiKey(app, orgA, leaver.userId);
      expect((await mcpRpcRaw(app, key, "tools/list")).status).toBe(200);

      await app.basePrisma.$executeRaw`DELETE FROM "member" WHERE "organizationId" = ${orgA} AND "userId" = ${leaver.userId}`;
      expect((await mcpRpcRaw(app, key, "tools/list")).status).toBe(403);
    });

    it("clé sans utilisateur rattaché : lecture seule, la lecture fonctionne", async () => {
      const { key } = await createMcpApiKey(app, orgA, null);
      const result = await mcpCallTool(app, key, "list_projects");
      expect(result.isError).toBe(false);
      const page = result.data as Page<ProjectItem>;
      expect(page.items.map((p) => p.id)).toEqual([projectA]);
      // Rôle viewer : pas de taux horaire.
      expect(page.items[0].hourlyRate).toBeUndefined();
    });
  });

  describe("projets (D-03)", () => {
    it("la clé de l'org B ne voit aucun projet de A", async () => {
      const result = await mcpCallTool(app, keyB, "list_projects");
      const ids = (result.data as Page<ProjectItem>).items.map((p) => p.id);
      expect(ids).toEqual([projectB]);
      expect(ids).not.toContain(projectA);
    });

    it("get_project : id d'une autre org et id mal formé donnent le même message", async () => {
      const cross = await mcpCallTool(app, keyB, "get_project", { projectId: projectA });
      const malformed = await mcpCallTool(app, keyB, "get_project", { projectId: "pas-un-uuid" });
      const unknown = await mcpCallTool(app, keyB, "get_project", { projectId: randomUUID() });
      for (const result of [cross, malformed, unknown]) {
        expect(result.isError).toBe(true);
        expect(result.text).toBe(NOT_FOUND);
      }
    });

    it("get_project : le membre ne voit pas hourlyRate, l'owner le voit", async () => {
      const asMember = await mcpCallTool(app, memberKey, "get_project", { projectId: projectA });
      expect(asMember.isError).toBe(false);
      expect((asMember.data as ProjectItem).id).toBe(projectA);
      expect(asMember.data).not.toHaveProperty("hourlyRate");

      const asOwner = await mcpCallTool(app, keyA, "get_project", { projectId: projectA });
      expect(asOwner.data).toHaveProperty("hourlyRate");
    });

    it("list_projects : le membre ne voit pas hourlyRate non plus", async () => {
      const result = await mcpCallTool(app, memberKey, "list_projects");
      for (const item of (result.data as Page<ProjectItem>).items) expect(item).not.toHaveProperty("hourlyRate");
    });
  });

  describe("propositions (D-03)", () => {
    it("list_proposals et get_proposal servent l'org de la clé", async () => {
      const list = await mcpCallTool(app, keyA, "list_proposals");
      expect((list.data as Page<ProposalItem>).items.map((p) => p.id)).toEqual([proposalA]);

      const detail = await mcpCallTool(app, keyA, "get_proposal", { proposalId: proposalA });
      expect(detail.isError).toBe(false);
      expect((detail.data as ProposalItem).id).toBe(proposalA);
    });

    it("une proposition de l'org B ressort « Élément introuvable. » avec la clé de A", async () => {
      const result = await mcpCallTool(app, keyA, "get_proposal", { proposalId: proposalB });
      expect(result.isError).toBe(true);
      expect(result.text).toBe(NOT_FOUND);

      const list = await mcpCallTool(app, keyA, "list_proposals");
      expect((list.data as Page<ProposalItem>).items.map((p) => p.id)).not.toContain(proposalB);
    });

    it("get_proposal : id d'une autre org, id mal formé et id inconnu donnent le même message", async () => {
      const cross = await mcpCallTool(app, keyA, "get_proposal", { proposalId: proposalB });
      const malformed = await mcpCallTool(app, keyA, "get_proposal", { proposalId: "pas-un-uuid" });
      const unknown = await mcpCallTool(app, keyA, "get_proposal", { proposalId: randomUUID() });
      for (const result of [cross, malformed, unknown]) {
        expect(result.isError).toBe(true);
        expect(result.text).toBe(NOT_FOUND);
      }
    });
  });

  describe("assainissement et bornes (T-05-17)", () => {
    it("un titre avec U+200B et 3000 caractères ressort sans le caractère invisible, tronqué à 2000", async () => {
      const deal = await app.basePrisma.deal.findFirstOrThrow({ where: { orgId: orgA } });
      const created = await app.basePrisma.proposal.create({
        data: { orgId: orgA, dealId: deal.id, title: `Ti${ZERO_WIDTH_SPACE}tre${"x".repeat(3000)}`, bodyJson: { type: "doc" } },
      });
      try {
        const result = await mcpCallTool(app, keyA, "get_proposal", { proposalId: created.id });
        const title = (result.data as ProposalItem).title;
        expect(title).not.toContain(ZERO_WIDTH_SPACE);
        expect(title.startsWith("Titre")).toBe(true);
        expect(Array.from(title).length).toBe(2000);
      } finally {
        await app.basePrisma.proposal.delete({ where: { id: created.id } });
      }
    });

    it("60 projets : page 1 = 50 éléments et hasMore, page 2 = 10", async () => {
      const owner = await signup(app, "mcp-owner-bulk");
      const orgC = await createTestOrg(app, owner.cookie, "McpOrgBulk");
      const contact = await app.basePrisma.contact.create({
        data: { orgId: orgC, name: "Client", email: `bulk+${Date.now()}@x.test` },
      });
      const deal = await app.basePrisma.deal.create({ data: { orgId: orgC, contactId: contact.id, title: "Deal bulk" } });
      const ids = Array.from({ length: 60 }, () => randomUUID());
      await app.basePrisma.proposal.createMany({
        data: ids.map((id, index) => ({
          id,
          orgId: orgC,
          dealId: deal.id,
          title: `Proposition ${index}`,
          bodyJson: { type: "doc" },
        })),
      });
      await app.basePrisma.project.createMany({
        data: ids.map((id, index) => ({
          orgId: orgC,
          dealId: deal.id,
          proposalId: id,
          title: `Projet ${index}`,
          budgetSnapshot: { total: "0.00", currency: "EUR", signedAt: new Date().toISOString(), lines: [] },
        })),
      });
      const { key } = await createMcpApiKey(app, orgC, owner.userId);

      const first = (await mcpCallTool(app, key, "list_projects")).data as Page<ProjectItem>;
      expect(first.items).toHaveLength(50);
      expect(first.hasMore).toBe(true);
      expect(first.total).toBe(60);

      const second = (await mcpCallTool(app, key, "list_projects", { page: 2 })).data as Page<ProjectItem>;
      expect(second.items).toHaveLength(10);
      expect(second.hasMore).toBe(false);
      expect(new Set([...first.items, ...second.items].map((p) => p.id)).size).toBe(60);
    });
  });

  describe("concurrence (MCP-01)", () => {
    it("deux tools/call simultanés avec la même clé renvoient chacun leur résultat complet", async () => {
      const [projects, proposals] = await Promise.all([
        mcpCallTool(app, keyA, "list_projects"),
        mcpCallTool(app, keyA, "list_proposals"),
      ]);
      expect((projects.data as Page<ProjectItem>).items.map((p) => p.id)).toEqual([projectA]);
      expect((proposals.data as Page<ProposalItem>).items.map((p) => p.id)).toEqual([proposalA]);
    });
  });
});
