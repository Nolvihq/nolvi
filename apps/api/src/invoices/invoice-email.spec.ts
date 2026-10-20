import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { addMember, setActive, signup } from "../test-helpers/time-fixtures";

// PROD-06 / D-06.2 / D-06.3 — envoi de facture et relance par email via FakeMailer, Postgres réel.

const CREATE_ORG = "/api/auth/organization/create";
const CLIENT_EMAIL = "client@exemple.fr";
const CONTACT_EMAIL = "contact@agence.fr";
const ORG_NAME = "EmailOrg";
const PAST_DUE = new Date("2020-01-01T00:00:00.000Z");

const DRAFT_BODY = {
  dueDate: "2030-01-01T00:00:00.000Z",
  freeLines: [
    {
      sourceType: "FREE",
      description: "Prestation de conseil",
      quantity: "2",
      unitPrice: "50",
      vatRate: 0.2,
      position: 0,
    },
  ],
};

interface InvoiceBody {
  id: string;
  invoiceNumber: string;
  reminderCount: number;
  lastReminderAt: string | null;
}

describe("e2e envoi facture / relance par email (real Postgres)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let ownerCookie: string;
  let viewerCookie: string;
  let outsiderCookie: string;
  let orgId: string;
  let clientId: string;

  function json(cookie: string, body: unknown): RequestInit {
    return {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    };
  }

  function post(path: string, body: unknown = { to: CLIENT_EMAIL }, cookie: string = ownerCookie): Promise<Response> {
    return fetch(`${app.baseUrl}/api/invoices/${path}`, json(cookie, body));
  }

  async function createOrgFor(cookie: string, name: string): Promise<string> {
    const res = await fetch(
      `${app.baseUrl}${CREATE_ORG}`,
      json(cookie, { name, slug: `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}` }),
    );
    expect([200, 201]).toContain(res.status);
    const id = ((await res.json()) as { id: string }).id;
    await setActive(app, cookie, id);
    return id;
  }

  async function draftInvoice(): Promise<string> {
    const draft = await fetch(`${app.baseUrl}/api/invoices`, json(ownerCookie, { ...DRAFT_BODY, clientOrgId: clientId }));
    expect(draft.status).toBe(201);
    return ((await draft.json()) as { id: string }).id;
  }

  async function issuedInvoice(): Promise<string> {
    const id = await draftInvoice();
    const issue = await fetch(`${app.baseUrl}/api/invoices/${id}/issue`, {
      method: "POST",
      headers: { cookie: ownerCookie },
    });
    expect(issue.status).toBe(201);
    return id;
  }

  async function overdueInvoice(): Promise<string> {
    const id = await issuedInvoice();
    await app.basePrisma.invoice.update({ where: { id }, data: { dueDate: PAST_DUE } });
    return id;
  }

  async function getInvoice(id: string): Promise<InvoiceBody> {
    const res = await fetch(`${app.baseUrl}/api/invoices/${id}`, { headers: { cookie: ownerCookie } });
    expect(res.status).toBe(200);
    return (await res.json()) as InvoiceBody;
  }

  async function messageOf(res: Response): Promise<string> {
    return ((await res.json()) as { message: string }).message;
  }

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true });
    ownerCookie = (await signup(app, "em-owner")).cookie;
    orgId = await createOrgFor(ownerCookie, ORG_NAME);
    await seedIssuableIdentity(app, orgId);
    clientId = await createIssuableClient(app, orgId);
    await app.basePrisma.organization.update({ where: { id: orgId }, data: { contactEmail: CONTACT_EMAIL } });

    const viewer = await signup(app, "em-viewer");
    await addMember(app, ownerCookie, orgId, viewer.userId, "viewer");
    await setActive(app, viewer.cookie, orgId);
    viewerCookie = viewer.cookie;

    const outsider = await signup(app, "em-outsider");
    await createOrgFor(outsider.cookie, "EmailOutsider");
    outsiderCookie = outsider.cookie;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    app.fakeMailer.reset();
    app.fakeMailer.configured = true;
    await app.basePrisma.organization.update({ where: { id: orgId }, data: { contactEmail: CONTACT_EMAIL } });
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("D-06.3 envoi de facture", () => {
    it("envoie PDF + lien de paiement actif avec Reply-To de l'agence", async () => {
      const id = await issuedInvoice();
      const invoice = await getInvoice(id);
      const res = await post(`${id}/send`, { to: CLIENT_EMAIL, locale: "fr" });
      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({ sent: true, to: CLIENT_EMAIL });

      expect(app.fakeMailer.sent).toHaveLength(1);
      const [mail] = app.fakeMailer.sent;
      expect(mail.to).toBe(CLIENT_EMAIL);
      expect(mail.meta).toEqual({ kind: "invoice", resourceId: id });
      expect(mail.subject).toBe(`Facture ${invoice.invoiceNumber} de ${ORG_NAME}`);
      expect(mail.fromName).toBe(ORG_NAME);
      expect(mail.replyTo).toBe(CONTACT_EMAIL);
      expect(mail.attachments).toHaveLength(1);
      expect(mail.attachments?.[0].contentType).toBe("application/pdf");
      expect(mail.attachments?.[0].filename).toBe(`${invoice.invoiceNumber.replace(/[^A-Za-z0-9_-]/g, "-")}.pdf`);
      expect(mail.text).toContain("/pay/");
      expect(mail.text).toContain("valable jusqu'au");
    });

    it("sans contactEmail : aucun Reply-To", async () => {
      await app.basePrisma.organization.update({ where: { id: orgId }, data: { contactEmail: null } });
      const id = await issuedInvoice();
      expect((await post(`${id}/send`)).status).toBe(201);
      expect(app.fakeMailer.sent[0]).not.toHaveProperty("replyTo");
    });

    it("deux envois réutilisent le même lien ; un lien expiré est recréé", async () => {
      const id = await issuedInvoice();
      const urlOf = (text: string): string => /https?:\/\/\S*\/pay\/[^\s"<>]+/.exec(text)?.[0] ?? "";
      await post(`${id}/send`);
      await post(`${id}/send`);
      const [first, second] = app.fakeMailer.sent;
      expect(urlOf(first.text)).not.toBe("");
      expect(urlOf(second.text)).toBe(urlOf(first.text));

      await app.basePrisma.payment.updateMany({
        where: { invoiceId: id },
        data: { tokenExpiresAt: new Date(Date.now() - 86_400_000) },
      });
      await post(`${id}/send`);
      expect(urlOf(app.fakeMailer.sent[2].text)).not.toBe(urlOf(first.text));
    });

    it("locale en : objet anglais", async () => {
      const id = await issuedInvoice();
      const invoice = await getInvoice(id);
      expect((await post(`${id}/send`, { to: CLIENT_EMAIL, locale: "en" })).status).toBe(201);
      expect(app.fakeMailer.sent[0].subject).toBe(`Invoice ${invoice.invoiceNumber} from ${ORG_NAME}`);
    });

    it("facture PAID : envoyée sans lien de paiement", async () => {
      const id = await issuedInvoice();
      const paid = await fetch(
        `${app.baseUrl}/api/invoices/${id}/mark-paid`,
        json(ownerCookie, { method: "TRANSFER" }),
      );
      expect([200, 201, 204]).toContain(paid.status);
      expect((await post(`${id}/send`)).status).toBe(201);
      expect(app.fakeMailer.sent[0].text).not.toContain("/pay/");
    });

    it("DRAFT -> 400, avoir -> 400", async () => {
      expect((await post(`${await draftInvoice()}/send`)).status).toBe(400);
      const id = await issuedInvoice();
      const cn = await fetch(`${app.baseUrl}/api/invoices/${id}/credit-note`, {
        method: "POST",
        headers: { cookie: ownerCookie },
      });
      expect(cn.status).toBe(201);
      const creditNoteId = ((await cn.json()) as { id: string }).id;
      expect((await post(`${creditNoteId}/send`)).status).toBe(400);
      expect(app.fakeMailer.sent).toHaveLength(0);
    });

    it("autre org -> 404, viewer -> 403, destinataire invalide -> 400", async () => {
      const id = await issuedInvoice();
      expect((await post(`${id}/send`, { to: CLIENT_EMAIL }, outsiderCookie)).status).toBe(404);
      expect((await post(`${id}/send`, { to: CLIENT_EMAIL }, viewerCookie)).status).toBe(403);
      expect((await post(`${id}/send`, { to: "pas-un-email" })).status).toBe(400);
      expect(app.fakeMailer.sent).toHaveLength(0);
    });

    it("SMTP non configuré -> 409 sans message", async () => {
      const id = await issuedInvoice();
      app.fakeMailer.configured = false;
      const res = await post(`${id}/send`);
      expect(res.status).toBe(409);
      expect(await messageOf(res)).toBe("SMTP non configuré");
      expect(app.fakeMailer.sent).toHaveLength(0);
    });

    it("échec d'envoi -> 502", async () => {
      const id = await issuedInvoice();
      app.fakeMailer.failNext = true;
      const res = await post(`${id}/send`);
      expect(res.status).toBe(502);
      expect(await messageOf(res)).toBe("Échec de l'envoi. Vérifiez la configuration SMTP ou réessayez.");
    });

    it("PDF > plafond -> 413 sans message", async () => {
      const id = await issuedInvoice();
      // Imports dynamiques : ces modules lisent DATABASE_URL à l'import (fixée par bootTestApp).
      const { InvoicePdfService } = await import("@kessel/invoicing");
      const { MAX_ATTACHMENT_BYTES } = await import("./invoice-email.service");
      const pdf = app._nestApp.get(InvoicePdfService) as InstanceType<typeof InvoicePdfService>;
      vi.spyOn(pdf, "getOrRender").mockResolvedValue(Buffer.alloc(MAX_ATTACHMENT_BYTES + 1));
      await app.basePrisma.invoice.update({ where: { id }, data: { facturxStatus: "FAILED" } });
      expect((await post(`${id}/send`)).status).toBe(413);
      expect(app.fakeMailer.sent).toHaveLength(0);
    });
  });

  describe("D-06.2 relance par email", () => {
    it("envoie la relance avec lien puis incrémente les compteurs", async () => {
      const id = await overdueInvoice();
      const res = await post(`${id}/reminder/send`, { to: CLIENT_EMAIL });
      expect(res.status).toBe(201);
      const [mail] = app.fakeMailer.sent;
      expect(mail.meta).toEqual({ kind: "reminder", resourceId: id });
      expect(mail.text).toContain("/pay/");
      const after = await getInvoice(id);
      expect(after.reminderCount).toBe(1);
      expect(after.lastReminderAt).not.toBeNull();
    });

    it("échec d'envoi -> 502 et compteurs inchangés", async () => {
      const id = await overdueInvoice();
      app.fakeMailer.failNext = true;
      const res = await post(`${id}/reminder/send`);
      expect(res.status).toBe(502);
      expect(await messageOf(res)).toBe("Impossible d'envoyer la relance. Réessayez.");
      const after = await getInvoice(id);
      expect(after.reminderCount).toBe(0);
      expect(after.lastReminderAt).toBeNull();
    });

    it("facture non échue -> 400 avec le message de garde", async () => {
      const id = await issuedInvoice();
      const res = await post(`${id}/reminder/send`);
      expect(res.status).toBe(400);
      expect(await messageOf(res)).toBe("Relance possible uniquement sur une facture émise en retard.");
      expect(app.fakeMailer.sent).toHaveLength(0);
    });

    it("la relance record-only reste inchangée : pas d'email, compteur +1", async () => {
      const id = await overdueInvoice();
      const res = await fetch(`${app.baseUrl}/api/invoices/${id}/reminder`, {
        method: "POST",
        headers: { cookie: ownerCookie },
      });
      expect(res.status).toBe(201);
      expect(app.fakeMailer.sent).toHaveLength(0);
      expect((await getInvoice(id)).reminderCount).toBe(1);
    });
  });
});
