import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";

// e2e API-03 — webhook endpoint CRUD (RED specs — plan 05-03 implements).
//
// Prouve :
//  - POST /api/v1/webhooks -> 201, row créé en DB, secret column CHIFFRÉ (format iv:tag:ct hex),
//    response retourne le signing secret en clair UNE seule fois.
//  - URL invalide (non-URL) -> 400.
//  - DELETE /api/v1/webhooks/:id supprime l'endpoint.
//  - Cross-org : org-A key ne peut pas DELETE l'endpoint de org-B -> 404 (pas de fuite).
//  - POST /api/v1/webhooks/deliveries/:id/replay re-POST et incrémente attemptCount.

const SIGNUP = "/api/auth/sign-up/email";
const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

describe("e2e /api/v1/webhooks CRUD (API-03 : create + secret chiffré + delete + replay — RED)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let cookieA: string;
  let keyA: string;
  let keyB: string;

  async function signup(label: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}${SIGNUP}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        acceptTerms: true,
        email: `${label}+${Date.now()}-${Math.random().toString(36).slice(2)}@nolvi.test`,
        password: "Sup3r-Secret-Pw!",
        name: label,
      }),
    });
    expect([200, 201]).toContain(res.status);
    return cookieFrom(res);
  }

  async function setupOrg(cookie: string, name: string): Promise<string> {
    const createRes = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        name,
        slug: `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      }),
    });
    expect([200, 201]).toContain(createRes.status);
    const org = (await createRes.json()) as { id: string };
    await fetch(`${app.baseUrl}${SET_ACTIVE}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ organizationId: org.id }),
    });
    return org.id;
  }

  async function generateApiKey(cookie: string, name = "crud-test-key"): Promise<string> {
    const res = await fetch(`${app.baseUrl}/api/settings/api-keys`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name }),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { key: string }).key;
  }

  beforeAll(async () => {
    app = await bootTestApp();

    cookieA = await signup("crud-A");
    await setupOrg(cookieA, "OrgCrudA");
    keyA = await generateApiKey(cookieA);

    const cookieB = await signup("crud-B");
    await setupOrg(cookieB, "OrgCrudB");
    keyB = await generateApiKey(cookieB, "crud-b-key");
  });

  // INT-03 : preuve qu'un connecteur gère ses abonnements webhook avec une clé API seule.
  // Mutations qui feraient virer chaque cas au rouge :
  //  - liste sans secret : ajouter `secret: true` au select de WebhookService.listEndpoints ;
  //  - PATCH : retirer la mise à jour de `active` dans WebhookService.setActive ;
  //  - sans clé / cookie seul : retirer ApiKeyGuard de WebhookController ;
  //  - isolation : lister sans forOrg(orgId) dans WebhookService.listEndpoints.
  describe("INT-03 : abonnements webhook par clé API seule", () => {
    const WEBHOOKS = "/api/v1/webhooks";

    async function createEndpointByKey(key: string, url: string): Promise<string> {
      const res = await fetch(`${app.baseUrl}${WEBHOOKS}`, {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({ url, events: ["deal.created"] }),
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { id: string }).id;
    }

    async function listByKey(key: string): Promise<Array<Record<string, unknown>>> {
      const res = await fetch(`${app.baseUrl}${WEBHOOKS}`, { headers: { Authorization: `Bearer ${key}` } });
      expect(res.status).toBe(200);
      return (await res.json()) as Array<Record<string, unknown>>;
    }

    it("GET liste les endpoints de l'org en tableau nu, sans secret, sans cookie", async () => {
      const id = await createEndpointByKey(keyA, "https://example.com/int03-list");

      const list = await listByKey(keyA);

      const found = list.find((e) => e.id === id);
      expect(found).toBeDefined();
      expect(found).toMatchObject({ id, url: "https://example.com/int03-list", active: true });
      expect(found?.events).toEqual(["deal.created"]);
      for (const endpoint of list) {
        expect(endpoint).not.toHaveProperty("secret");
      }
    });

    it("PATCH { active: false } désactive l'endpoint, visible au GET suivant", async () => {
      const id = await createEndpointByKey(keyA, "https://example.com/int03-toggle");

      const patchRes = await fetch(`${app.baseUrl}${WEBHOOKS}/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", Authorization: `Bearer ${keyA}` },
        body: JSON.stringify({ active: false }),
      });

      expect(patchRes.status).toBe(200);
      const after = (await listByKey(keyA)).find((e) => e.id === id);
      expect(after?.active).toBe(false);
    });

    it("sans Authorization : GET, POST, PATCH et DELETE répondent 401 avec l'enveloppe", async () => {
      const calls: Array<[string, string]> = [
        ["GET", WEBHOOKS],
        ["POST", WEBHOOKS],
        ["PATCH", `${WEBHOOKS}/inconnu`],
        ["DELETE", `${WEBHOOKS}/inconnu`],
      ];

      for (const [method, path] of calls) {
        const res = await fetch(`${app.baseUrl}${path}`, {
          method,
          headers: { "content-type": "application/json" },
          body: method === "GET" || method === "DELETE" ? undefined : JSON.stringify({}),
        });
        expect(res.status, `${method} ${path}`).toBe(401);
        const body = (await res.json()) as { success: boolean; error: { code: string } };
        expect(body.success).toBe(false);
        expect(body.error.code).toBe("unauthorized");
      }
    });

    it("le cookie de session du propriétaire seul est refusé en 401 (GET, POST, PATCH, DELETE)", async () => {
      const calls: Array<[string, string]> = [
        ["GET", WEBHOOKS],
        ["POST", WEBHOOKS],
        ["PATCH", `${WEBHOOKS}/inconnu`],
        ["DELETE", `${WEBHOOKS}/inconnu`],
      ];

      for (const [method, path] of calls) {
        const res = await fetch(`${app.baseUrl}${path}`, {
          method,
          headers: { "content-type": "application/json", cookie: cookieA },
          body:
            method === "POST"
              ? JSON.stringify({ url: "https://example.com/cookie-only", events: ["deal.created"] })
              : method === "PATCH"
                ? JSON.stringify({ active: false })
                : undefined,
        });
        expect(res.status, `${method} ${path}`).toBe(401);
      }
    });

    it("la liste de la clé de l'org B ne contient pas les endpoints de l'org A", async () => {
      const idA = await createEndpointByKey(keyA, "https://example.com/int03-isolation");
      await createEndpointByKey(keyB, "https://example.com/int03-b-own");

      const listB = await listByKey(keyB);

      expect(listB.map((e) => e.id)).not.toContain(idA);
      expect(listB.length).toBeGreaterThan(0);
    });
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("POST /api/v1/webhooks -> 201; DB secret is ENCRYPTED (iv:tag:ct hex, not plaintext); response returns plaintext secret once", async () => {
    const res = await fetch(`${app.baseUrl}/api/v1/webhooks`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${keyA}` },
      body: JSON.stringify({ url: "https://example.com/webhook", events: ["deal.created"] }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; secret: string };
    expect(body.id).toBeTruthy();
    // Response must include the plaintext secret once
    expect(body.secret).toBeTruthy();
    expect(typeof body.secret).toBe("string");

    // DB column must be ENCRYPTED (format: hex:hex:hex — not the raw plaintext)
    const row = await app.basePrisma.webhookEndpoint.findUnique({ where: { id: body.id } });
    expect(row).not.toBeNull();
    // Secret in DB must NOT be the plaintext value
    expect(row?.secret).not.toBe(body.secret);
    // Must match encrypted format: 3 colon-separated hex segments
    expect(row?.secret).toMatch(/^[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/);
  });

  it("POST /api/v1/webhooks with invalid URL -> 400", async () => {
    const res = await fetch(`${app.baseUrl}/api/v1/webhooks`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${keyA}` },
      body: JSON.stringify({ url: "not-a-url", events: ["deal.created"] }),
    });
    expect(res.status).toBe(400);
  });

  // MD-04 : sans WEBHOOK_ALLOW_PRIVATE_TARGETS, une clé ne peut pas pointer un webhook vers l'instance ou le réseau privé.
  it.each([
    ["http://example.com/hook", "Webhook URLs must use https."],
    ["https://127.0.0.1/hook", "This webhook URL points to a private or local network address."],
    ["https://169.254.169.254/latest/meta-data", "This webhook URL points to a private or local network address."],
    ["https://localhost/hook", "This webhook URL points to a private or local network address."],
  ])("POST /api/v1/webhooks %s -> 400 traduit, rien n'est enregistré", async (url, message) => {
    const res = await fetch(`${app.baseUrl}/api/v1/webhooks`, {
      method: "POST",
      headers: { "content-type": "application/json", "accept-language": "en", Authorization: `Bearer ${keyA}` },
      body: JSON.stringify({ url, events: ["deal.created"] }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { message: string }).message).toBe(message);
    const stored = await app.basePrisma.webhookEndpoint.findFirst({ where: { url } });
    expect(stored).toBeNull();
  });

  it("DELETE /api/v1/webhooks/:id removes the endpoint", async () => {
    // Create one
    const createRes = await fetch(`${app.baseUrl}/api/v1/webhooks`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${keyA}` },
      body: JSON.stringify({ url: "https://example.com/delete-test", events: ["deal.created"] }),
    });
    expect(createRes.status).toBe(201);
    const { id } = (await createRes.json()) as { id: string };

    // Delete
    const delRes = await fetch(`${app.baseUrl}/api/v1/webhooks/${id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${keyA}` },
    });
    expect([200, 204]).toContain(delRes.status);

    // Must be gone from DB
    const row = await app.basePrisma.webhookEndpoint.findUnique({ where: { id } });
    expect(row).toBeNull();
  });

  it("cross-org: org-A key cannot DELETE org-B endpoint -> 404 (no leak)", async () => {
    // Create endpoint under org-B
    const createRes = await fetch(`${app.baseUrl}/api/v1/webhooks`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${keyB}` },
      body: JSON.stringify({ url: "https://example.com/orgb-endpoint", events: ["deal.created"] }),
    });
    expect(createRes.status).toBe(201);
    const { id: endpointBId } = (await createRes.json()) as { id: string };

    // Attempt delete from org-A key
    const delRes = await fetch(`${app.baseUrl}/api/v1/webhooks/${endpointBId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${keyA}` },
    });
    // Must be 404 — not 403 (anti-enumeration: unknown id looks the same as wrong org)
    expect(delRes.status).toBe(404);

    // Endpoint must still exist in DB
    const row = await app.basePrisma.webhookEndpoint.findUnique({ where: { id: endpointBId } });
    expect(row).not.toBeNull();
  });

  it("POST /api/v1/webhooks/deliveries/:id/replay re-POSTs and increments attemptCount", async () => {
    // Create endpoint + seed a WebhookDelivery row manually (plan 04 will create it via dispatch)
    const createRes = await fetch(`${app.baseUrl}/api/v1/webhooks`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${keyA}` },
      body: JSON.stringify({ url: "https://example.com/replay-test", events: ["deal.created"] }),
    });
    expect(createRes.status).toBe(201);
    const { id: endpointId } = (await createRes.json()) as { id: string };

    // Seed a delivery row (status FAILED, attemptCount 1)
    const delivery = await app.basePrisma.webhookDelivery.create({
      data: {
        webhookEndpointId: endpointId,
        event: "deal.created",
        payload: { dealId: "test-id", orgId: "org-test", title: "Test", status: "LEAD", createdAt: new Date().toISOString() },
        status: "FAILED",
        attemptCount: 1,
      },
    });

    // Replay
    const replayRes = await fetch(`${app.baseUrl}/api/v1/webhooks/deliveries/${delivery.id}/replay`, {
      method: "POST",
      headers: { Authorization: `Bearer ${keyA}` },
    });
    expect([200, 202]).toContain(replayRes.status);

    // Wait a moment for the async dispatch
    await new Promise((r) => setTimeout(r, 500));

    // attemptCount must be incremented
    const updated = await app.basePrisma.webhookDelivery.findUnique({ where: { id: delivery.id } });
    expect(updated?.attemptCount).toBeGreaterThan(1);
  });
});
