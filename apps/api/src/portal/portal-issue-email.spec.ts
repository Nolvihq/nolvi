import { Logger } from "@nestjs/common";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { bootTestApp } from "../test-app";
import { setActive, signup } from "../test-helpers/time-fixtures";

// PROD-06 / D-06.4 — magic link portail envoyé par email (sendEmail), lien toujours renvoyé. Postgres réel.

const CREATE_ORG = "/api/auth/organization/create";
const ORG_NAME = "PortalMailOrg";
const CONTACT_EMAIL = "contact@agence.fr";

interface IssueBody {
  link: string;
  emailSent: boolean;
}

describe("e2e portal/issue sendEmail (real Postgres)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let cookie: string;
  let outsiderCookie: string;
  let orgId: string;
  let contactId: string;
  let contactNoEmailId: string;

  async function createOrgFor(c: string, name: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: c },
      body: JSON.stringify({
        name,
        slug: `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      }),
    });
    expect([200, 201]).toContain(res.status);
    const id = ((await res.json()) as { id: string }).id;
    await setActive(app, c, id);
    return id;
  }

  async function createContact(name: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}/api/contacts`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name, email: `contact+${Date.now()}-${Math.random().toString(36).slice(2)}@kessel.test` }),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  function issue(id: string, body?: unknown, c: string = cookie): Promise<Response> {
    return fetch(`${app.baseUrl}/api/portal/issue/${id}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: c },
      body: JSON.stringify(body ?? {}),
    });
  }

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true });
    cookie = (await signup(app, "pi-owner")).cookie;
    orgId = await createOrgFor(cookie, ORG_NAME);
    await app.basePrisma.organization.update({ where: { id: orgId }, data: { contactEmail: CONTACT_EMAIL } });
    contactId = await createContact("Contact Portail");
    contactNoEmailId = await createContact("Contact Sans Email");
    await app.basePrisma.contact.update({ where: { id: contactNoEmailId }, data: { email: "" } }); // colonne non nulle : chaîne vide = pas d'email
    outsiderCookie = (await signup(app, "pi-outsider")).cookie;
    await createOrgFor(outsiderCookie, "PortalMailOutsider");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    app.fakeMailer.reset();
    app.fakeMailer.configured = true;
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("corps vide -> { link, emailSent: false } et aucun message", async () => {
    const res = await issue(contactId);
    expect(res.status).toBe(201);
    const body = (await res.json()) as IssueBody;
    expect(body.link).toContain("token=");
    expect(body.emailSent).toBe(false);
    expect(app.fakeMailer.sent).toHaveLength(0);
  });

  it("sendEmail -> email au contact avec le lien, Reply-To agence", async () => {
    const contact = await app.basePrisma.contact.findFirstOrThrow({ where: { id: contactId } });
    const res = await issue(contactId, { sendEmail: true });
    expect(res.status).toBe(201);
    const body = (await res.json()) as IssueBody;
    expect(body.emailSent).toBe(true);
    const [mail] = app.fakeMailer.sent;
    expect(mail.to).toBe(contact.email);
    expect(mail.meta).toEqual({ kind: "portal-access", resourceId: contactId });
    expect(mail.subject).toBe(`Votre accès au portail de ${ORG_NAME}`);
    expect(mail.text).toContain(body.link);
    expect(mail.fromName).toBe(ORG_NAME);
    expect(mail.replyTo).toBe(CONTACT_EMAIL);
  });

  it("SMTP non configuré -> lien renvoyé, emailSent false", async () => {
    app.fakeMailer.configured = false;
    const res = await issue(contactId, { sendEmail: true });
    expect(res.status).toBe(201);
    const body = (await res.json()) as IssueBody;
    expect(body.link).toContain("token=");
    expect(body.emailSent).toBe(false);
    expect(app.fakeMailer.sent).toHaveLength(0);
  });

  it("contact sans email -> emailSent false", async () => {
    const res = await issue(contactNoEmailId, { sendEmail: true });
    expect(res.status).toBe(201);
    expect(((await res.json()) as IssueBody).emailSent).toBe(false);
    expect(app.fakeMailer.sent).toHaveLength(0);
  });

  it("échec d'envoi -> 201, lien renvoyé, log sans lien ni token", async () => {
    const spies = (["log", "warn", "error", "debug", "verbose"] as const).map((m) => vi.spyOn(Logger.prototype, m));
    app.fakeMailer.failNext = true;
    const res = await issue(contactId, { sendEmail: true });
    expect(res.status).toBe(201);
    const body = (await res.json()) as IssueBody;
    expect(body.emailSent).toBe(false);
    expect(body.link).toContain("token=");
    const token = new URL(body.link).searchParams.get("token") as string;
    const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
    expect(logged).toContain(`contact ${contactId}`);
    expect(logged).not.toContain(token);
  });

  it("contact d'une autre org -> 404", async () => {
    const res = await issue(contactId, { sendEmail: true }, outsiderCookie);
    expect(res.status).toBe(404);
    expect(app.fakeMailer.sent).toHaveLength(0);
  });
});
