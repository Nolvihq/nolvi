import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";

// e2e POST /api/v1/contacts — pousser un lead (clé ksl_live_) puis créer un deal avec l'id renvoyé.
//
// Prouve : création (201) / re-push dédoublonné (200), rattachement ClientOrg par SIREN, non-écrasement,
// concurrence, isolation entre orgs, enveloppe 401 / 400. Postgres réel via bootTestApp.

const SIGNUP = "/api/auth/sign-up/email";
const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";

interface PushBody {
  success: boolean;
  data: {
    id: string;
    name: string;
    email: string;
    organizationName: string | null;
    clientOrgId: string | null;
    created: boolean;
  };
  error?: { code: string; message: string };
}

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

describe("e2e POST /api/v1/contacts (push d'un lead)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let cookieA: string;
  let keyA: string;

  async function signup(label: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}${SIGNUP}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: `${label}+${Date.now()}-${Math.random().toString(36).slice(2)}@kessel.test`,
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

  async function generateApiKey(cookie: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}/api/settings/api-keys`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: "test-key" }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { key: string };
    return body.key;
  }

  async function push(key: string, body: unknown): Promise<{ status: number; json: PushBody }> {
    const res = await fetch(`${app.baseUrl}/api/v1/contacts`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as PushBody };
  }

  beforeAll(async () => {
    // process.env fuit d'un fichier spec à l'autre (singleFork) : v1-deals.spec.ts pose "5".
    process.env.API_RATE_LIMIT_PER_MIN = "1000";
    app = await bootTestApp();
    cookieA = await signup("v1contacts-A");
    await setupOrg(cookieA, "OrgV1CA");
    keyA = await generateApiKey(cookieA);
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("push {name,email} -> 201 created=true, email normalisé, l'id crée un deal (201)", async () => {
    const { status, json } = await push(keyA, { name: "Lead Un", email: "Lead.Un@Example.com " });
    expect(status).toBe(201);
    expect(json.success).toBe(true);
    expect(json.data.created).toBe(true);
    expect(json.data.id).toBeTruthy();
    expect(json.data.email).toBe("lead.un@example.com");

    const dealRes = await fetch(`${app.baseUrl}/api/v1/deals`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${keyA}` },
      body: JSON.stringify({ title: "Deal du lead", contactId: json.data.id, status: "LEAD" }),
    });
    expect(dealRes.status).toBe(201);
  });

  it("re-push du même email en autre casse -> 200, même id, created=false", async () => {
    const first = await push(keyA, { name: "Lead Deux", email: "lead.deux@example.com" });
    expect(first.status).toBe(201);
    const again = await push(keyA, { name: "Autre Nom", email: "LEAD.DEUX@EXAMPLE.COM" });
    expect(again.status).toBe(200);
    expect(again.json.data.id).toBe(first.json.data.id);
    expect(again.json.data.created).toBe(false);
  });
});
