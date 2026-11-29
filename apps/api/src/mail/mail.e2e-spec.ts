import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";

// PROD-06 : statut SMTP + email de test (owner-only), FakeMailer injecté, Postgres réel.
// Throttle désactivé : le @Throttle 5/min du POST test fausserait la série de cas (déclaré en prod).

const SIGNUP = "/api/auth/sign-up/email";
const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";
const STATUS = "/api/settings/email/status";
const TEST = "/api/settings/email/test";

let app: Awaited<ReturnType<typeof bootTestApp>>;
let ownerCookie: string;
let memberCookie: string;
let ownerEmail: string;
let orgId: string;

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

async function signup(label: string): Promise<{ cookie: string; userId: string; email: string }> {
  const email = `${label}+${Date.now()}-${Math.random().toString(36).slice(2)}@kessel.test`;
  const res = await fetch(`${app.baseUrl}${SIGNUP}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ acceptTerms: true, email, password: "Sup3r-Secret-Pw!", name: label }),
  });
  expect([200, 201]).toContain(res.status);
  const body = (await res.json()) as { user: { id: string } };
  return { cookie: cookieFrom(res), userId: body.user.id, email };
}

function post(cookie: string, body: unknown = {}): Promise<Response> {
  return fetch(`${app.baseUrl}${TEST}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify(body),
  });
}

beforeAll(async () => {
  app = await bootTestApp({ disableThrottle: true });
  const owner = await signup("owner");
  ownerCookie = owner.cookie;
  ownerEmail = owner.email;
  const createRes = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: ownerCookie },
    body: JSON.stringify({ name: "Agence Test", slug: `agence-${Date.now()}` }),
  });
  orgId = ((await createRes.json()) as { id: string }).id;
  await fetch(`${app.baseUrl}${SET_ACTIVE}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: ownerCookie },
    body: JSON.stringify({ organizationId: orgId }),
  });

  const member = await signup("member");
  memberCookie = member.cookie;
  await app.auth.api.addMember({
    body: { userId: member.userId, organizationId: orgId, role: "member" },
    headers: new Headers({ cookie: ownerCookie }),
  });
  await fetch(`${app.baseUrl}${SET_ACTIVE}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: memberCookie },
    body: JSON.stringify({ organizationId: orgId }),
  });
}, 180_000);

afterAll(async () => {
  await app?.stop();
});

beforeEach(async () => {
  app.fakeMailer.reset();
  app.fakeMailer.configured = true;
  await app.basePrisma.organization.update({ where: { id: orgId }, data: { contactEmail: null } });
});

describe("GET /api/settings/email/status", () => {
  it("renvoie { configured: true } avec un mailer configuré, et une seule clé", async () => {
    const res = await fetch(`${app.baseUrl}${STATUS}`, { headers: { cookie: memberCookie } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({ configured: true });
    expect(Object.keys(body)).toHaveLength(1);
  });

  it("renvoie { configured: false } sans SMTP", async () => {
    app.fakeMailer.configured = false;
    const res = await fetch(`${app.baseUrl}${STATUS}`, { headers: { cookie: ownerCookie } });
    expect(await res.json()).toEqual({ configured: false });
  });

  it("401 sans session", async () => {
    const res = await fetch(`${app.baseUrl}${STATUS}`);
    expect(res.status).toBe(401);
  });
});

describe("POST /api/settings/email/test", () => {
  it("owner : envoie à son email, fromName = nom de l'org, sans Reply-To (aucun repli owner)", async () => {
    const res = await post(ownerCookie);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ sent: true, to: ownerEmail });
    expect(app.fakeMailer.sent).toHaveLength(1);
    const msg = app.fakeMailer.sent[0];
    expect(msg.meta.kind).toBe("test");
    expect(msg.fromName).toBe("Agence Test");
    expect(msg.subject).toBe("Email de test Kessel");
    expect(msg).not.toHaveProperty("replyTo");
  });

  it("Reply-To = contactEmail de l'org quand il est renseigné", async () => {
    await app.basePrisma.organization.update({ where: { id: orgId }, data: { contactEmail: "contact@agence.fr" } });
    const res = await post(ownerCookie);
    expect(res.status).toBe(201);
    expect(app.fakeMailer.sent[0].replyTo).toBe("contact@agence.fr");
  });

  it("destinataire explicite", async () => {
    const res = await post(ownerCookie, { to: "autre@exemple.fr" });
    expect(res.status).toBe(201);
    expect(app.fakeMailer.sent[0].to).toBe("autre@exemple.fr");
  });

  it("400 si le destinataire n'est pas un email", async () => {
    const res = await post(ownerCookie, { to: "x" });
    expect(res.status).toBe(400);
    expect(app.fakeMailer.sent).toHaveLength(0);
  });

  it("403 pour un non-owner", async () => {
    const res = await post(memberCookie);
    expect(res.status).toBe(403);
    expect(app.fakeMailer.sent).toHaveLength(0);
  });

  it("409 SMTP non configuré", async () => {
    app.fakeMailer.configured = false;
    const res = await post(ownerCookie);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { message: string }).message).toBe("SMTP non configuré");
  });

  it("502 si l'envoi échoue", async () => {
    app.fakeMailer.failNext = true;
    const res = await post(ownerCookie);
    expect(res.status).toBe(502);
    expect(((await res.json()) as { message: string }).message).toBe(
      "Échec de l'envoi. Vérifiez la configuration SMTP ou réessayez.",
    );
  });
});
