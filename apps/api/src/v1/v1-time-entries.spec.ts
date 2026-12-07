import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { addMember, seedProject, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { createMcpApiKey, createTestOrg, mcpCallTool } from "../test-helpers/mcp-client";

// e2e INT-02 (côté temps) : GET /api/v1/time-entries par clé API, Postgres réel, aucun mock.
//
// Prouve : la lecture REST suit les règles de l'outil MCP list_time_entries (un membre ne lit que ses saisies, lire
// celles d'un autre est réservé à l'owner avec un 404, clé historique = page vide, fenêtre validée par validateWindow),
// sans le taux horaire interne (hourlyRate), et sans jamais lire une autre organisation.
// Limite de débit relevée avant le boot : la spec enchaîne bien plus de 100 appels par minute.

interface Envelope<T> {
  success: boolean;
  data?: T;
  error?: { code: string; message: string };
  meta?: { total: number; page: number; limit: number };
}

interface TimeRow {
  id: string;
  userId: string;
  projectId: string;
  status: string;
  [key: string]: unknown;
}

interface McpPage {
  items: Array<Record<string, unknown>>;
}

describe("e2e /api/v1/time-entries (INT-02 — Postgres réel)", () => {
  let app: TestApp;
  let ownerA: SignedUp;
  let ownerB: SignedUp;
  let member: SignedUp;
  let viewer: SignedUp;
  let orgA: string;
  let orgB: string;
  let projectOne: string;
  let projectTwo: string;
  let projectB: string;
  let memberKey: string;
  let ownerKey: string;
  let viewerKey: string;
  let legacyKey: string;
  let ownerEntry: string;
  let memberApproved: string;
  let memberApril: string;
  let memberJanuary: string;
  let viewerEntry: string;
  let entryB: string;

  function headers(key: string): Record<string, string> {
    return { Authorization: `Bearer ${key}`, "content-type": "application/json" };
  }

  async function getJson<T>(key: string, path: string): Promise<{ status: number; json: Envelope<T> }> {
    const res = await fetch(`${app.baseUrl}${path}`, { headers: headers(key) });
    return { status: res.status, json: (await res.json()) as Envelope<T> };
  }

  async function seedEntry(
    orgId: string,
    projectId: string,
    userId: string,
    date: string,
    status: "DRAFT" | "APPROVED",
    description: string,
  ): Promise<string> {
    const project = await app.basePrisma.project.findFirstOrThrow({ where: { id: projectId } });
    const entry = await app.basePrisma.timeEntry.create({
      data: {
        orgId,
        projectId,
        userId,
        date: new Date(`${date}T00:00:00.000Z`),
        durationMinutes: 30,
        hourlyRate: project.hourlyRate ?? "80",
        status,
        description,
      },
    });
    return entry.id;
  }

  beforeAll(async () => {
    process.env.API_RATE_LIMIT_PER_MIN = "1000";
    app = await bootTestApp();

    ownerA = await signup(app, "te-owner-a");
    orgA = await createTestOrg(app, ownerA.cookie, "TeOrgA");
    projectOne = await seedProject(app, ownerA.cookie);
    projectTwo = await seedProject(app, ownerA.cookie);

    ownerB = await signup(app, "te-owner-b");
    orgB = await createTestOrg(app, ownerB.cookie, "TeOrgB");
    projectB = await seedProject(app, ownerB.cookie);

    member = await signup(app, "te-member-a");
    await addMember(app, ownerA.cookie, orgA, member.userId, "member");
    viewer = await signup(app, "te-viewer-a");
    await addMember(app, ownerA.cookie, orgA, viewer.userId, "viewer");

    ownerKey = (await createMcpApiKey(app, orgA, ownerA.userId)).key;
    memberKey = (await createMcpApiKey(app, orgA, member.userId)).key;
    viewerKey = (await createMcpApiKey(app, orgA, viewer.userId)).key;
    legacyKey = (await createMcpApiKey(app, orgA, null)).key;

    ownerEntry = await seedEntry(orgA, projectOne, ownerA.userId, "2026-04-06", "DRAFT", "saisie owner");
    memberJanuary = await seedEntry(orgA, projectOne, member.userId, "2026-01-10", "DRAFT", "saisie janvier");
    memberApril = await seedEntry(orgA, projectOne, member.userId, "2026-04-06", "DRAFT", "saisie avril");
    memberApproved = await seedEntry(orgA, projectTwo, member.userId, "2026-04-20", "APPROVED", "saisie validée");
    viewerEntry = await seedEntry(orgA, projectOne, viewer.userId, "2026-04-08", "DRAFT", "saisie lecteur");
    entryB = await seedEntry(orgB, projectB, ownerB.userId, "2026-04-06", "DRAFT", "saisie org B");
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("tracer : lecture de ses propres saisies", () => {
    it("la clé d'un membre liste ses seules saisies, les plus récentes d'abord", async () => {
      // Act
      const res = await getJson<TimeRow[]>(memberKey, "/api/v1/time-entries");

      // Assert
      expect(res.status).toBe(200);
      expect(res.json.success).toBe(true);
      expect(res.json.data?.map((entry) => entry.id)).toEqual([memberApproved, memberApril, memberJanuary]);
      expect(res.json.meta).toEqual({ total: 3, page: 1, limit: 20 });
    });

    it("aucun élément ne porte hourlyRate et les clés sont celles de list_time_entries du MCP moins hourlyRate", async () => {
      // Arrange
      const rest = await getJson<Array<Record<string, unknown>>>(memberKey, "/api/v1/time-entries");
      const mcp = await mcpCallTool(app, memberKey, "list_time_entries");

      // Assert
      expect(mcp.isError).toBe(false);
      const mcpItems = (mcp.data as McpPage).items;
      expect(rest.json.data).toHaveLength(mcpItems.length);
      for (const item of rest.json.data ?? []) {
        expect(item).not.toHaveProperty("hourlyRate");
        const twin = mcpItems.find((candidate) => candidate.id === item.id);
        expect(twin).toHaveProperty("hourlyRate");
        expect(Object.keys(item).sort()).toEqual(Object.keys(twin ?? {}).filter((key) => key !== "hourlyRate").sort());
      }
    });

    it("sans en-tête Authorization : 401 avec l'enveloppe d'erreur", async () => {
      const res = await fetch(`${app.baseUrl}/api/v1/time-entries`);

      expect(res.status).toBe(401);
      expect(((await res.json()) as Envelope<unknown>).success).toBe(false);
    });
  });

  describe("lire le temps d'un autre membre", () => {
    it("un membre qui demande les saisies de l'owner reçoit 404 not_found", async () => {
      const res = await getJson<TimeRow[]>(memberKey, `/api/v1/time-entries?userId=${ownerA.userId}`);

      expect(res.status).toBe(404);
      expect(res.json.error?.code).toBe("not_found");
    });

    it("l'owner lit les saisies d'un membre en le filtrant, et les siennes sans filtre", async () => {
      // Act
      const ofMember = await getJson<TimeRow[]>(ownerKey, `/api/v1/time-entries?userId=${member.userId}`);
      const own = await getJson<TimeRow[]>(ownerKey, "/api/v1/time-entries");

      // Assert
      expect(ofMember.status).toBe(200);
      expect(ofMember.json.data?.map((entry) => entry.id)).toEqual([memberApproved, memberApril, memberJanuary]);
      expect(own.json.data?.map((entry) => entry.id)).toEqual([ownerEntry]);
    });

    it("un membre peut passer son propre userId", async () => {
      const res = await getJson<TimeRow[]>(memberKey, `/api/v1/time-entries?userId=${member.userId}`);

      expect(res.status).toBe(200);
      expect(res.json.meta?.total).toBe(3);
    });
  });

  describe("clé historique", () => {
    it("une clé sans utilisateur reçoit une page vide", async () => {
      const res = await getJson<TimeRow[]>(legacyKey, "/api/v1/time-entries");

      expect(res.status).toBe(200);
      expect(res.json.data).toEqual([]);
      expect(res.json.meta?.total).toBe(0);
    });

    it("une clé sans utilisateur qui demande un userId reçoit 404", async () => {
      const res = await getJson<TimeRow[]>(legacyKey, `/api/v1/time-entries?userId=${member.userId}`);

      expect(res.status).toBe(404);
    });
  });

  describe("fenêtre et filtres", () => {
    it.each([
      ["une seule borne (from)", "from=2026-04-01"],
      ["une seule borne (to)", "to=2026-04-30"],
      ["une fenêtre inversée", "from=2026-05-01&to=2026-04-01"],
      ["une fenêtre de 13 mois", "from=2025-01-01&to=2026-02-01"],
      ["une date impossible", "from=2026-13-45&to=2026-13-46"],
    ])("%s répond 400 avec le message de période invalide", async (_name, query) => {
      const res = await getJson<TimeRow[]>(memberKey, `/api/v1/time-entries?${query}`);

      expect(res.status).toBe(400);
      expect(res.json.error?.code).toBe("bad_request");
      expect(res.json.error?.message).toBe("Période invalide.");
    });

    it("une fenêtre valide ne renvoie que les saisies à l'intérieur", async () => {
      const res = await getJson<TimeRow[]>(memberKey, "/api/v1/time-entries?from=2026-04-01&to=2026-04-30");

      expect(res.status).toBe(200);
      expect(res.json.data?.map((entry) => entry.id)).toEqual([memberApproved, memberApril]);
    });

    it("status=APPROVED ne renvoie que la saisie validée", async () => {
      const res = await getJson<TimeRow[]>(memberKey, "/api/v1/time-entries?status=APPROVED");

      expect(res.json.data?.map((entry) => entry.id)).toEqual([memberApproved]);
    });

    it("projectId filtre sur le projet", async () => {
      const res = await getJson<TimeRow[]>(memberKey, `/api/v1/time-entries?projectId=${projectTwo}`);

      expect(res.json.data?.map((entry) => entry.id)).toEqual([memberApproved]);
    });

    it.each(["projectId=abc", "status=NOPE", "from=2026-4-1&to=2026-04-30", "limit=500", "page=0"])(
      "le paramètre invalide %s répond 400",
      async (query) => {
        const res = await getJson<TimeRow[]>(memberKey, `/api/v1/time-entries?${query}`);

        expect(res.status).toBe(400);
      },
    );

    it("page=2&limit=1 renvoie la deuxième saisie et garde le même total", async () => {
      const res = await getJson<TimeRow[]>(memberKey, "/api/v1/time-entries?page=2&limit=1");

      expect(res.status).toBe(200);
      expect(res.json.data?.map((entry) => entry.id)).toEqual([memberApril]);
      expect(res.json.meta).toEqual({ total: 3, page: 2, limit: 1 });
    });
  });

  describe("rôle du créateur de la clé (mêmes règles que le MCP)", () => {
    it("la clé d'un lecteur lit ses propres saisies et pas celles des autres", async () => {
      const res = await getJson<TimeRow[]>(viewerKey, "/api/v1/time-entries");

      expect(res.status).toBe(200);
      expect(res.json.data?.map((entry) => entry.id)).toEqual([viewerEntry]);
    });

    it("un lecteur qui demande les saisies d'un membre reçoit 404", async () => {
      const res = await getJson<TimeRow[]>(viewerKey, `/api/v1/time-entries?userId=${member.userId}`);

      expect(res.status).toBe(404);
    });

    it("une clé dont le créateur a quitté l'organisation répond 403", async () => {
      // Arrange
      const leaver = await signup(app, "te-leaver");
      await addMember(app, ownerA.cookie, orgA, leaver.userId, "member");
      const { key } = await createMcpApiKey(app, orgA, leaver.userId);
      await app.basePrisma
        .$executeRaw`DELETE FROM "member" WHERE "organizationId" = ${orgA} AND "userId" = ${leaver.userId}`;

      // Act
      const res = await getJson<TimeRow[]>(key, "/api/v1/time-entries");

      // Assert
      expect(res.status).toBe(403);
      expect(res.json.error?.code).toBe("forbidden");
    });
  });

  describe("isolation entre organisations", () => {
    it("la liste de l'organisation B ne contient que sa saisie, jamais celles de l'organisation A", async () => {
      const { key } = await createMcpApiKey(app, orgB, ownerB.userId);

      const res = await getJson<TimeRow[]>(key, "/api/v1/time-entries");

      expect(res.json.data?.map((entry) => entry.id)).toEqual([entryB]);
    });

    it("l'owner de l'organisation A qui demande l'utilisateur de l'organisation B ne lit rien", async () => {
      const res = await getJson<TimeRow[]>(ownerKey, `/api/v1/time-entries?userId=${ownerB.userId}`);

      expect(res.status).toBe(200);
      expect(res.json.data).toEqual([]);
    });
  });
});
