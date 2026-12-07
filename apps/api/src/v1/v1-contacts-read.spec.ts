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
  let keyC: string;
  let idB: string;
  // Contacts de l'org A, du plus ancien au plus récent.
  const idsA: Record<string, string> = {};
  let baseTime: number;
  let seeded = 0;

  async function list(key: string, query = ""): Promise<{ status: number; json: Envelope<ContactBody[]> }> {
    const res = await fetch(`${app.baseUrl}/api/v1/contacts${query}`, { headers: { Authorization: `Bearer ${key}` } });
    return { status: res.status, json: (await res.json()) as Envelope<ContactBody[]> };
  }

  async function detail(key: string | null, id: string): Promise<{ status: number; json: Envelope<ContactBody> }> {
    const res = await fetch(`${app.baseUrl}/api/v1/contacts/${id}`, {
      headers: key ? { Authorization: `Bearer ${key}` } : {},
    });
    return { status: res.status, json: (await res.json()) as Envelope<ContactBody> };
  }

  const names = (json: Envelope<ContactBody[]>): string[] | undefined => json.data?.map((c) => c.name);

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
    idB = await seed(orgB, "Alice Autre", "alice@b.test");

    // Org C : jokers LIKE, séparée de l'org A pour ne pas changer les totaux des cas ci-dessus.
    const ownerC = await signup(app, "read-owner-c");
    const orgC = await createTestOrg(app, ownerC.cookie, "ReadOrgC");
    keyC = (await createMcpApiKey(app, orgC, ownerC.userId)).key;
    await seed(orgC, "Taux 100% net", "taux@x.test");
    await seed(orgC, "jean_dupont", "jean_dupont@x.test");
    await seed(orgC, "jeanXdupont", "jeanxdupont@x.test");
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

  it("GET /:id d'un contact de l'org A répond ok avec exactement les sept clés du ContactDto", async () => {
    const { status, json } = await detail(keyA, idsA.alice);

    expect(status).toBe(200);
    expect(json.success).toBe(true);
    expect(Object.keys(json.data ?? {}).sort()).toEqual(
      ["clientOrgId", "createdAt", "email", "id", "name", "organizationName", "updatedAt"].sort(),
    );
    expect(json.data?.id).toBe(idsA.alice);
  });

  it("GET /:id inconnu, d'une autre org ou mal formé répond le même 404 not_found", async () => {
    const foreign = await detail(keyA, idB);
    const malformed = await detail(keyA, "abc");
    const unknown = await detail(keyA, "6f1f3a52-1b0e-4c6e-9d8e-0a5b2c3d4e5f");

    for (const res of [foreign, malformed, unknown]) {
      expect(res.status).toBe(404);
      expect(res.json.error?.code).toBe("not_found");
      expect(res.json.error?.message).toBe(foreign.json.error?.message);
    }
  });

  it("q=% ne trouve que le contact qui contient un vrai pourcentage", async () => {
    const { status, json } = await list(keyC, `?q=${encodeURIComponent("%")}`);

    expect(status).toBe(200);
    expect(names(json)).toEqual(["Taux 100% net"]);
    expect(json.meta?.total).toBe(1);
  });

  it("q=_ ne trouve que le contact qui contient un vrai tiret bas", async () => {
    const { json } = await list(keyC, `?q=${encodeURIComponent("_")}`);

    expect(names(json)).toEqual(["jean_dupont"]);
  });

  it("q=jean_d trouve jean_dupont et pas jeanXdupont", async () => {
    const { json } = await list(keyC, "?q=jean_d");

    expect(names(json)).toEqual(["jean_dupont"]);
  });

  it("q de 201 caractères répond 400 bad_request, q de 200 caractères répond 200", async () => {
    const tooLong = await list(keyA, `?q=${"a".repeat(201)}`);
    const maxLength = await list(keyA, `?q=${"a".repeat(200)}`);

    expect(tooLong.status).toBe(400);
    expect(tooLong.json.error?.code).toBe("bad_request");
    expect(maxLength.status).toBe(200);
  });

  it("q fait d'espaces donne le même résultat qu'une absence de q", async () => {
    const blank = await list(keyA, `?q=${encodeURIComponent("   ")}`);
    const none = await list(keyA);

    expect(blank.status).toBe(200);
    expect(blank.json.data).toEqual(none.json.data);
    expect(blank.json.meta).toEqual(none.json.meta);
  });

  it.each([
    ["limit=500", "?limit=500", 400],
    ["limit=100", "?limit=100", 200],
    ["page=0", "?page=0", 400],
  ])("%s répond %i", async (_label, query, expected) => {
    const { status } = await list(keyA, query);

    expect(status).toBe(expected);
  });

  it("une page au-delà de la dernière répond 200 avec data vide et le vrai total", async () => {
    const { status, json } = await list(keyA, "?page=50&limit=2");

    expect(status).toBe(200);
    expect(json.data).toEqual([]);
    expect(json.meta).toEqual({ total: 3, page: 50, limit: 2 });
  });

  it("sans en-tête Authorization, les deux routes GET répondent 401", async () => {
    const listRes = await fetch(`${app.baseUrl}/api/v1/contacts`);
    const detailRes = await detail(null, idsA.alice);

    expect(listRes.status).toBe(401);
    expect(((await listRes.json()) as Envelope<unknown>).error?.code).toBe("unauthorized");
    expect(detailRes.status).toBe(401);
    expect(detailRes.json.error?.code).toBe("unauthorized");
  });
});
