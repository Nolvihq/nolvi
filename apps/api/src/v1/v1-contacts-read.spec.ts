import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { createMcpApiKey, createTestOrg } from "../test-helpers/mcp-client";
import { signup } from "../test-helpers/time-fixtures";

// e2e INT-01 — GET /api/v1/contacts (liste, recherche, pagination) par clé API (Postgres réel, aucun mock).
//
// Prouve : la recherche q (nom ou email, insensible à la casse) et la pagination tournent en base, newest first,
// et la clé de l'org A ne voit jamais un contact de l'org B.
// Orgs et données propres à ce fichier : les résultats de recherche ne sont pas pollués par v1-contacts.spec.ts.

interface Envelope<T> {
  success: boolean;
  data?: T;
  meta?: { total: number; page: number; limit: number };
  error?: { code: string; message: string };
}

interface ContactBody {
  id: string;
  name: string;
  email: string;
}

const MINUTE_MS = 60_000;

describe("e2e GET /api/v1/contacts (INT-01 — Postgres réel)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let orgA: string;
  let orgB: string;
  let keyA: string;
  // Contacts de l'org A, du plus ancien au plus récent.
  const idsA: Record<string, string> = {};
  let baseTime: number;
  let seeded = 0;

  async function list(key: string, query = ""): Promise<{ status: number; json: Envelope<ContactBody[]> }> {
    const res = await fetch(`${app.baseUrl}/api/v1/contacts${query}`, { headers: { Authorization: `Bearer ${key}` } });
    return { status: res.status, json: (await res.json()) as Envelope<ContactBody[]> };
  }

  // createdAt distincts et croissants : l'ordre « plus récent d'abord » est déterministe.
  async function seed(orgId: string, name: string, email: string): Promise<string> {
    const row = await app.basePrisma.contact.create({
      data: { orgId, name, email, createdAt: new Date(baseTime + seeded++ * MINUTE_MS) },
    });
    return row.id;
  }

  beforeAll(async () => {
    // process.env fuit d'un fichier spec à l'autre (singleFork) : v1-deals.spec.ts pose "5".
    process.env.API_RATE_LIMIT_PER_MIN = "1000";
    app = await bootTestApp();
    baseTime = Date.now() - 60 * MINUTE_MS;

    const ownerA = await signup(app, "read-owner-a");
    orgA = await createTestOrg(app, ownerA.cookie, "ReadOrgA");
    keyA = (await createMcpApiKey(app, orgA, ownerA.userId)).key;
    const ownerB = await signup(app, "read-owner-b");
    orgB = await createTestOrg(app, ownerB.cookie, "ReadOrgB");

    idsA.alice = await seed(orgA, "Alice Martin", "alice@acme.test");
    idsA.bob = await seed(orgA, "Bob Durand", "bob@globex.test");
    idsA.claire = await seed(orgA, "Claire Acme", "claire@x.test");
    await seed(orgB, "Alice Autre", "alice@b.test");
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("q=ALICE trouve Alice Martin sans tenir compte de la casse, et pas le contact de l'org B", async () => {
    // Act
    const { status, json } = await list(keyA, "?q=ALICE");

    // Assert
    expect(status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.data?.map((c) => c.name)).toEqual(["Alice Martin"]);
    expect(json.meta).toEqual({ total: 1, page: 1, limit: 20 });
  });

  it("q=acme cherche aussi dans l'email : Claire Acme (nom) puis Alice Martin (email), plus récent d'abord", async () => {
    const { status, json } = await list(keyA, "?q=acme");

    expect(status).toBe(200);
    expect(json.data?.map((c) => c.name)).toEqual(["Claire Acme", "Alice Martin"]);
    expect(json.meta?.total).toBe(2);
  });

  it("page=2&limit=2 sans q renvoie le troisième contact seulement, total 3, sans recouvrement", async () => {
    // Act
    const first = await list(keyA, "?page=1&limit=2");
    const second = await list(keyA, "?page=2&limit=2");

    // Assert
    expect(first.json.data?.map((c) => c.id)).toEqual([idsA.claire, idsA.bob]);
    expect(second.json.data?.map((c) => c.id)).toEqual([idsA.alice]);
    expect(second.json.meta).toEqual({ total: 3, page: 2, limit: 2 });
  });

  it("la clé de l'org A ne voit jamais un contact de l'org B", async () => {
    const { json } = await list(keyA);

    expect(json.data?.map((c) => c.email)).not.toContain("alice@b.test");
    expect(json.meta?.total).toBe(3);
    expect(orgB).not.toBe(orgA);
  });
});
