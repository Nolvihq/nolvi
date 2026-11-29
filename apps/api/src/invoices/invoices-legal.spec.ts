import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { ISSUABLE_SIREN, createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { defaultDueDate, parisToday } from "@kessel/shared";
import { addMember, setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

// e2e garde légale d'émission (D-05, D-08, D-09) + client même org (T-6-05) — Postgres RÉEL, aucun mock.

const CREATE_ORG = "/api/auth/organization/create";

/** SIRET valide Luhn (SIREN 732829320) pour un client public. */
const PUBLIC_SIRET = "73282932000009";

const FREE_LINES = [
  { sourceType: "FREE", description: "Conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
];

interface MissingBody {
  code?: string;
  missing?: { scope: string; field: string }[];
}

describe("e2e garde légale d'émission (D-05/D-08/D-09)", () => {
  let app: TestApp;
  let ownerCookie: string;
  let memberCookie: string;
  let viewerCookie: string;
  let orgId: string; // org seedée complète
  let bareOrgCookie: string; // org fraîche non seedée
  let otherCookie: string; // org B (cross-org)
  let otherClientId: string;

  async function createOrg(cookie: string, name: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name, slug: `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}` }),
    });
    expect([200, 201]).toContain(res.status);
    const id = ((await res.json()) as { id: string }).id;
    await setActive(app, cookie, id);
    return id;
  }

  const post = (cookie: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  async function draft(cookie: string, clientOrgId?: string): Promise<string> {
    const res = await post(cookie, "/api/invoices", {
      dueDate: "2035-01-01T00:00:00.000Z",
      freeLines: FREE_LINES,
      ...(clientOrgId ? { clientOrgId } : {}),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  const issue = (cookie: string, id: string): Promise<Response> => post(cookie, `/api/invoices/${id}/issue`);

  beforeAll(async () => {
    app = await bootTestApp();
    const owner = await signup(app, "legal-owner");
    ownerCookie = owner.cookie;
    orgId = await createOrg(ownerCookie, "LegalOrgA");
    await seedIssuableIdentity(app, orgId);

    const member = await signup(app, "legal-member");
    await addMember(app, ownerCookie, orgId, member.userId, "member");
    await setActive(app, member.cookie, orgId);
    memberCookie = member.cookie;

    const viewer = await signup(app, "legal-viewer");
    await addMember(app, ownerCookie, orgId, viewer.userId, "viewer");
    await setActive(app, viewer.cookie, orgId);
    viewerCookie = viewer.cookie;

    const bare = await signup(app, "legal-bare");
    bareOrgCookie = bare.cookie;
    await createOrg(bareOrgCookie, "LegalBare");

    const other = await signup(app, "legal-other");
    otherCookie = other.cookie;
    const otherOrgId = await createOrg(otherCookie, "LegalOrgB");
    otherClientId = await createIssuableClient(app, otherOrgId);
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("org sans identité + client complet -> 400 avec les champs vendeur vides (legalCountry a le défaut FR en base)", async () => {
    const bareOrg = await app.basePrisma.organization.findFirstOrThrow({ where: { name: "LegalBare" } });
    const clientId = await createIssuableClient(app, bareOrg.id);
    const id = await draft(bareOrgCookie, clientId);
    const res = await issue(bareOrgCookie, id);
    expect(res.status).toBe(400);
    const body = (await res.json()) as MissingBody;
    expect(body.code).toBe("LEGAL_IDENTITY_INCOMPLETE");
    // Org fraîche = régime NORMAL sans numéro de TVA : R5 s'ajoute aux champs d'adresse vides.
    expect(body.missing).toEqual(
      ["siret", "legalStreet", "legalPostalCode", "legalCity", "vatNumber"].map((field) => ({
        scope: "seller",
        field,
        kind: "missing",
        group: "legal",
      })),
    );
  });

  it("org complète + client FR sans siren -> 400 buyer.siren", async () => {
    const clientId = await createIssuableClient(app, orgId, { siren: null });
    const res = await issue(ownerCookie, await draft(ownerCookie, clientId));
    expect(res.status).toBe(400);
    const body = (await res.json()) as MissingBody;
    expect(body.missing).toEqual([{ scope: "buyer", field: "siren", kind: "missing", group: "legal" }]);
  });

  it("D-02 : org avec ancien SIREN 9 chiffres -> 400 seller.siret", async () => {
    const legacyOrg = await signup(app, "legal-legacy");
    const legacyOrgId = await createOrg(legacyOrg.cookie, "LegalLegacy");
    await seedIssuableIdentity(app, legacyOrgId);
    await app.basePrisma.organization.update({ where: { id: legacyOrgId }, data: { siret: ISSUABLE_SIREN } });
    const clientId = await createIssuableClient(app, legacyOrgId);
    const res = await issue(legacyOrg.cookie, await draft(legacyOrg.cookie, clientId));
    expect(res.status).toBe(400);
    const body = (await res.json()) as MissingBody;
    // Un SIRET présent mais pas à 14 chiffres est « invalide », plus « manquant » (R1, plan 07-01).
    expect(body.missing).toEqual([{ scope: "seller", field: "siret", kind: "invalid", group: "legal" }]);
  });

  it("D-04 : client public avec SIREN 9 chiffres -> 400 buyer.siret", async () => {
    const clientId = await createIssuableClient(app, orgId, { isPublicEntity: true, siren: ISSUABLE_SIREN });
    const res = await issue(ownerCookie, await draft(ownerCookie, clientId));
    expect(res.status).toBe(400);
    const body = (await res.json()) as MissingBody;
    expect(body.missing).toEqual([{ scope: "buyer", field: "siret", kind: "missing", group: "legal" }]);
  });

  it("D-04 : client public avec SIRET 14 chiffres -> 201", async () => {
    const clientId = await createIssuableClient(app, orgId, { isPublicEntity: true, siren: PUBLIC_SIRET });
    const res = await issue(ownerCookie, await draft(ownerCookie, clientId));
    expect(res.status).toBe(201);
  });

  it("D-11 : client BE public sans siren -> 201", async () => {
    const clientId = await createIssuableClient(app, orgId, { isPublicEntity: true, country: "BE", siren: null });
    const res = await issue(ownerCookie, await draft(ownerCookie, clientId));
    expect(res.status).toBe(201);
  });

  it("D-14 : brouillon sans catégorie d'opération -> 400 invoice.operationCategory", async () => {
    const clientId = await createIssuableClient(app, orgId);
    const id = await draft(ownerCookie, clientId);
    await app.basePrisma.invoice.update({ where: { id }, data: { operationCategory: null } });
    const res = await issue(ownerCookie, id);
    expect(res.status).toBe(400);
    const body = (await res.json()) as MissingBody;
    expect(body.missing).toEqual([{ scope: "invoice", field: "operationCategory", kind: "missing", group: "legal" }]);
  });

  it("D-16 : brouillon créé sans échéance -> jour de Paris + 30 jours, valeur saisie conservée", async () => {
    const res = await post(ownerCookie, "/api/invoices", { freeLines: FREE_LINES });
    expect(res.status).toBe(201);
    const id = ((await res.json()) as { id: string }).id;
    const row = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id } });
    const expected = new Date(`${parisToday(new Date())}T00:00:00.000Z`);
    expected.setUTCDate(expected.getUTCDate() + 30);
    expect(row.dueDate?.toISOString()).toBe(expected.toISOString());

    const explicit = await draft(ownerCookie);
    const explicitRow = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: explicit } });
    expect(explicitRow.dueDate?.toISOString()).toBe("2035-01-01T00:00:00.000Z");
  });

  it("D-16 : échéance vidée sur le brouillon -> 400 invoice.dueDate, facture toujours DRAFT sans numéro", async () => {
    const clientId = await createIssuableClient(app, orgId);
    const id = await draft(ownerCookie, clientId);
    const patch = await fetch(`${app.baseUrl}/api/invoices/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ dueDate: null }),
    });
    expect(patch.status).toBe(200);
    const res = await issue(ownerCookie, id);
    expect(res.status).toBe(400);
    const body = (await res.json()) as MissingBody;
    expect(body.code).toBe("LEGAL_IDENTITY_INCOMPLETE");
    expect(body.missing).toEqual([{ scope: "invoice", field: "dueDate", kind: "missing", group: "legal" }]);
    const row = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe("DRAFT");
    expect(row.invoiceNumber).toBeNull();
  });

  it("D-16 : brouillon d'acompte sans échéance -> pas refusé pour l'échéance", async () => {
    const clientId = await createIssuableClient(app, orgId);
    const id = await draft(ownerCookie, clientId);
    const payment = await app.basePrisma.payment.create({
      data: {
        orgId,
        stripePaymentIntentId: `pi_legal_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        kind: "DEPOSIT",
        status: "PAID",
        amountCents: 12000,
      },
    });
    await app.basePrisma.invoice.update({ where: { id }, data: { dueDate: null, depositPaymentId: payment.id } });
    const res = await issue(ownerCookie, id);
    const body = (await res.json()) as MissingBody;
    expect(body.missing ?? []).not.toContainEqual(expect.objectContaining({ field: "dueDate" }));
    expect(res.status).toBe(201);
  });

  it("D-07 : org NORMAL sans numéro de TVA -> 400 seller.vatNumber", async () => {
    const noVatOrg = await signup(app, "legal-novat");
    const noVatOrgId = await createOrg(noVatOrg.cookie, "LegalNoVat");
    await seedIssuableIdentity(app, noVatOrgId);
    await app.basePrisma.organization.update({ where: { id: noVatOrgId }, data: { vatNumber: null } });
    const clientId = await createIssuableClient(app, noVatOrgId);
    const res = await issue(noVatOrg.cookie, await draft(noVatOrg.cookie, clientId));
    expect(res.status).toBe(400);
    const body = (await res.json()) as MissingBody;
    expect(body.missing).toEqual([{ scope: "seller", field: "vatNumber", kind: "missing", group: "legal" }]);
  });

  it("D-07 : brouillon sans ligne -> 400 invoice.lines", async () => {
    const clientId = await createIssuableClient(app, orgId);
    const id = await draft(ownerCookie, clientId);
    await app.basePrisma.invoiceLine.deleteMany({ where: { invoiceId: id } });
    const res = await issue(ownerCookie, id);
    expect(res.status).toBe(400);
    const body = (await res.json()) as MissingBody;
    expect(body.missing).toEqual([{ scope: "invoice", field: "lines", kind: "missing", group: "legal" }]);
  });

  it("D-07 : surcharge de routage acheteur sans son SIREN en préfixe -> 400 buyer.routingAddress invalide", async () => {
    const clientId = await createIssuableClient(app, orgId, { routingAddress: "999999999" });
    const res = await issue(ownerCookie, await draft(ownerCookie, clientId));
    expect(res.status).toBe(400);
    const body = (await res.json()) as MissingBody;
    expect(body.missing).toEqual([{ scope: "buyer", field: "routingAddress", kind: "invalid", group: "legal" }]);
  });

  it("org complète + client BE sans siren -> 201", async () => {
    const clientId = await createIssuableClient(app, orgId, { country: "BE", siren: null });
    const res = await issue(ownerCookie, await draft(ownerCookie, clientId));
    expect(res.status).toBe(201);
  });

  it("brouillon sans client -> 400 buyer.client", async () => {
    const res = await issue(ownerCookie, await draft(ownerCookie));
    expect(res.status).toBe(400);
    const body = (await res.json()) as MissingBody;
    expect(body.missing).toEqual([{ scope: "buyer", field: "client", kind: "missing", group: "legal" }]);
  });

  it("org complète + client complet -> 201 FA-YYYY-NNNN", async () => {
    const clientId = await createIssuableClient(app, orgId);
    const res = await issue(ownerCookie, await draft(ownerCookie, clientId));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { invoiceNumber: string };
    expect(body.invoiceNumber).toMatch(/^FA-\d{4}-\d{4}$/);
  });

  it("member -> 403 sur issue", async () => {
    const clientId = await createIssuableClient(app, orgId);
    const id = await draft(ownerCookie, clientId);
    expect((await issue(memberCookie, id)).status).toBe(403);
  });

  it("viewer -> 403 sur issue", async () => {
    const clientId = await createIssuableClient(app, orgId);
    const id = await draft(ownerCookie, clientId);
    expect((await issue(viewerCookie, id)).status).toBe(403);
  });

  it("member -> 403 sur credit-note d'une facture émise", async () => {
    const clientId = await createIssuableClient(app, orgId);
    const id = await draft(ownerCookie, clientId);
    expect((await issue(ownerCookie, id)).status).toBe(201);
    expect((await post(memberCookie, `/api/invoices/${id}/credit-note`)).status).toBe(403);
  });

  it("POST /api/invoices avec clientOrgId d'une autre org -> 404", async () => {
    const res = await post(ownerCookie, "/api/invoices", {
      dueDate: "2035-01-01T00:00:00.000Z",
      freeLines: FREE_LINES,
      clientOrgId: otherClientId,
    });
    expect(res.status).toBe(404);
  });

  it("PATCH :id avec clientOrgId d'une autre org -> 404, brouillon inchangé", async () => {
    const id = await draft(ownerCookie);
    const res = await fetch(`${app.baseUrl}/api/invoices/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ clientOrgId: otherClientId }),
    });
    expect(res.status).toBe(404);
    const row = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id } });
    expect(row.clientOrgId).toBeNull();
  });

  it("issue d'un id inconnu -> 404", async () => {
    expect((await issue(ownerCookie, "00000000-0000-4000-8000-000000000000")).status).toBe(404);
  });

  it("issue d'une facture déjà ISSUED -> 403 (domaine inchangé)", async () => {
    const clientId = await createIssuableClient(app, orgId);
    const id = await draft(ownerCookie, clientId);
    expect((await issue(ownerCookie, id)).status).toBe(201);
    expect((await issue(ownerCookie, id)).status).toBe(403);
  });

  // D-08 : le groupe transmission ne bloque l'émission qu'avec une connexion PA active et testée. Une org dédiée par
  // cas : la connexion est unique par org et ne doit pas gagner les autres cas du fichier.
  describe("groupe transmission (D-08)", () => {
    const PAST_DUE_DATE = new Date("2020-01-01T00:00:00.000Z");
    const BAD_CHECKSUM_SIREN = "552100555";

    async function orgWithConnection(label: string, connected: boolean): Promise<{ cookie: string; orgId: string }> {
      const user = await signup(app, label);
      const id = await createOrg(user.cookie, label);
      await seedIssuableIdentity(app, id);
      if (connected) {
        await app.basePrisma.eInvoiceConnection.create({ data: { orgId: id, status: "ACTIVE", activatedAt: new Date() } });
      }
      return { cookie: user.cookie, orgId: id };
    }

    async function pastDueDraft(org: { cookie: string; orgId: string }): Promise<string> {
      const id = await draft(org.cookie, await createIssuableClient(app, org.orgId));
      await app.basePrisma.invoice.update({ where: { id }, data: { dueDate: PAST_DUE_DATE } });
      return id;
    }

    async function badSirenDraft(org: { cookie: string; orgId: string }): Promise<string> {
      return draft(org.cookie, await createIssuableClient(app, org.orgId, { siren: BAD_CHECKSUM_SIREN }));
    }

    it("connexion active + échéance passée -> 400 invoice.dueDate invalide, groupe transmission", async () => {
      const org = await orgWithConnection("tx-due-on", true);
      const res = await issue(org.cookie, await pastDueDraft(org));
      expect(res.status).toBe(400);
      const body = (await res.json()) as MissingBody;
      expect(body.missing).toEqual([{ scope: "invoice", field: "dueDate", kind: "invalid", group: "transmission" }]);
    });

    it("connexion active + SIREN acheteur au contrôle invalide -> 400 buyer.siren invalide, groupe transmission", async () => {
      const org = await orgWithConnection("tx-siren-on", true);
      const res = await issue(org.cookie, await badSirenDraft(org));
      expect(res.status).toBe(400);
      const body = (await res.json()) as MissingBody;
      expect(body.missing).toEqual([{ scope: "buyer", field: "siren", kind: "invalid", group: "transmission" }]);
    });

    it("sans connexion, la même échéance passée s'émet", async () => {
      const org = await orgWithConnection("tx-due-off", false);
      expect((await issue(org.cookie, await pastDueDraft(org))).status).toBe(201);
    });

    it("WR-01 : connexion active + préremplissage D-16 intact et périmé -> s'émet, échéance recalculée sur l'émission", async () => {
      const org = await orgWithConnection("tx-due-prefill", true);
      const id = await draft(org.cookie, await createIssuableClient(app, org.orgId));
      // Créé le 10 janvier 2026 avec son préremplissage (+30 jours) : jamais touché depuis.
      await app.basePrisma.invoice.update({
        where: { id },
        data: { createdAt: new Date("2026-01-10T09:00:00.000Z"), dueDate: new Date("2026-02-09T00:00:00.000Z") },
      });

      const res = await issue(org.cookie, id);

      expect(res.status).toBe(201);
      const row = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id } });
      expect(row.dueDate?.getTime()).toBeGreaterThan(Date.now());
    });

    it("WR-01 : préremplissage D-16 intact émis 25 jours après la création -> échéance = jour d'émission + 30 jours", async () => {
      const org = await orgWithConnection("tx-due-prefill-25", true);
      const id = await draft(org.cookie, await createIssuableClient(app, org.orgId));
      const created = new Date(Date.now() - 25 * 24 * 3600 * 1000);
      await app.basePrisma.invoice.update({
        where: { id },
        data: { createdAt: created, dueDate: defaultDueDate(created) },
      });

      const res = await issue(org.cookie, id);

      expect(res.status).toBe(201);
      const row = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id } });
      expect(row.dueDate?.toISOString()).toBe(defaultDueDate(new Date()).toISOString());
    });

    it("sans connexion, le même SIREN au contrôle invalide s'émet", async () => {
      const org = await orgWithConnection("tx-siren-off", false);
      expect((await issue(org.cookie, await badSirenDraft(org))).status).toBe(201);
    });
  });
});
