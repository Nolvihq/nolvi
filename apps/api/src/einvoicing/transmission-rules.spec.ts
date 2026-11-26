import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakePaAdapter } from "@kessel/einvoicing";
import { bootTestApp } from "../test-app";
import { ISSUABLE_SIREN, createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { addMember, setActive, signup, type TestApp } from "../test-helpers/time-fixtures";
import type { TransmissionRulesService } from "./transmission-rules.service";

// Drapeaux serveur de pré-validation et de routage public (07-06, D-08, D-14). Postgres réel, faux adaptateur :
// aucun appel réseau. Les connexions sont posées par basePrisma (l'activation réelle est couverte ailleurs).

const CREATE_ORG = "/api/auth/organization/create";
const FREE_LINES = [
  { sourceType: "FREE", description: "Conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
];

interface TestOrg {
  orgId: string;
  cookie: string;
}

interface DetailFlags {
  transmissionRulesApply: boolean;
  dueDateRequired: boolean;
  publicRoutingMode: "manual" | "via_pa" | null;
}

describe("drapeaux de règles de transmission (real Postgres, faux adaptateur)", () => {
  let app: TestApp;
  let rules: TransmissionRulesService;
  let org: TestOrg;
  const fake = new FakePaAdapter({ connection: { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN } });

  const post = (cookie: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  async function newOrg(label: string): Promise<TestOrg> {
    const owner = await signup(app, label);
    const res = await post(owner.cookie, CREATE_ORG, {
      name: label,
      slug: `${label.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    });
    expect([200, 201]).toContain(res.status);
    const orgId = ((await res.json()) as { id: string }).id;
    await setActive(app, owner.cookie, orgId);
    await seedIssuableIdentity(app, orgId);
    return { orgId, cookie: owner.cookie };
  }

  const connect = (orgId: string, status: "ACTIVE" | "BLOCKED" | "DISCONNECTED", activatedAt: Date | null) =>
    app.basePrisma.eInvoiceConnection.upsert({
      where: { orgId },
      create: { orgId, status, activatedAt },
      update: { status, activatedAt },
    });

  const disconnect = (orgId: string) => app.basePrisma.eInvoiceConnection.deleteMany({ where: { orgId } });

  async function draftFor(clientOrgId: string | null, extra: Record<string, unknown> = {}): Promise<string> {
    const res = await post(org.cookie, "/api/invoices", {
      dueDate: "2035-01-01T00:00:00.000Z",
      freeLines: FREE_LINES,
      ...(clientOrgId ? { clientOrgId } : {}),
      ...extra,
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  async function detail(cookie: string, invoiceId: string): Promise<DetailFlags> {
    const res = await fetch(`${app.baseUrl}/api/invoices/${invoiceId}`, { headers: { cookie } });
    expect(res.status).toBe(200);
    return (await res.json()) as DetailFlags;
  }

  beforeAll(async () => {
    app = await bootTestApp({ paPort: fake, disableThrottle: true });
    // Import différé : le service charge @kessel/db, qui exige DATABASE_URL posé par bootTestApp (conteneur).
    const { TransmissionRulesService: RulesService } = await import("./transmission-rules.service");
    rules = app._nestApp.get(RulesService);
    org = await newOrg("RulesA");
  });

  afterAll(async () => {
    fake.setCapabilities({ b2g: false });
    await app?.stop();
  });

  describe("flagsFor", () => {
    const privateFr = { country: "FR", isPublicEntity: false };

    it("sans connexion : les règles ne s'appliquent pas", async () => {
      await disconnect(org.orgId);
      expect(await rules.flagsFor(org.orgId, privateFr)).toEqual({ transmissionRulesApply: false, publicRoutingMode: null });
    });

    it("connexion ACTIVE activée et client français privé : les règles s'appliquent", async () => {
      await connect(org.orgId, "ACTIVE", new Date());
      expect(await rules.flagsFor(org.orgId, privateFr)).toEqual({ transmissionRulesApply: true, publicRoutingMode: null });
    });

    it("connexion BLOCKED activée : file encore alimentée, les règles s'appliquent", async () => {
      await connect(org.orgId, "BLOCKED", new Date());
      expect((await rules.flagsFor(org.orgId, privateFr)).transmissionRulesApply).toBe(true);
    });

    it("connexion DISCONNECTED ou sans activatedAt : les règles ne s'appliquent pas", async () => {
      await connect(org.orgId, "DISCONNECTED", new Date());
      expect((await rules.flagsFor(org.orgId, privateFr)).transmissionRulesApply).toBe(false);
      await connect(org.orgId, "ACTIVE", null);
      expect((await rules.flagsFor(org.orgId, privateFr)).transmissionRulesApply).toBe(false);
    });

    it("pays vide : traité comme la France", async () => {
      await connect(org.orgId, "ACTIVE", new Date());
      expect((await rules.flagsFor(org.orgId, { country: null, isPublicEntity: false })).transmissionRulesApply).toBe(true);
    });

    it("client étranger : faux", async () => {
      await connect(org.orgId, "ACTIVE", new Date());
      expect(await rules.flagsFor(org.orgId, { country: "BE", isPublicEntity: false })).toEqual({
        transmissionRulesApply: false,
        publicRoutingMode: null,
      });
    });

    it("sans client : faux et routage nul", async () => {
      await connect(org.orgId, "ACTIVE", new Date());
      expect(await rules.flagsFor(org.orgId, null)).toEqual({ transmissionRulesApply: false, publicRoutingMode: null });
    });

    it("client public, B2G inactif : règles fausses, routage manual", async () => {
      await connect(org.orgId, "ACTIVE", new Date());
      fake.setCapabilities({ b2g: false });
      expect(await rules.flagsFor(org.orgId, { country: "FR", isPublicEntity: true })).toEqual({
        transmissionRulesApply: false,
        publicRoutingMode: "manual",
      });
    });

    it("client public, B2G actif : règles vraies, routage via_pa", async () => {
      await connect(org.orgId, "ACTIVE", new Date());
      fake.setCapabilities({ b2g: true });
      try {
        expect(await rules.flagsFor(org.orgId, { country: "FR", isPublicEntity: true })).toEqual({
          transmissionRulesApply: true,
          publicRoutingMode: "via_pa",
        });
      } finally {
        fake.setCapabilities({ b2g: false });
      }
    });

    it("la connexion d'une autre org n'est jamais lue (T-07-17)", async () => {
      const other = await newOrg("RulesOther");
      await connect(other.orgId, "ACTIVE", new Date());
      await disconnect(org.orgId);
      expect((await rules.flagsFor(org.orgId, privateFr)).transmissionRulesApply).toBe(false);
      expect((await rules.flagsFor(other.orgId, privateFr)).transmissionRulesApply).toBe(true);
    });
  });

  describe("GET /api/invoices/:id", () => {
    it("renvoie les trois drapeaux calculés par le serveur", async () => {
      await connect(org.orgId, "ACTIVE", new Date());
      const clientId = await createIssuableClient(app, org.orgId);

      const flags = await detail(org.cookie, await draftFor(clientId));

      expect(flags).toMatchObject({ transmissionRulesApply: true, dueDateRequired: true, publicRoutingMode: null });
    });

    it("client public sans B2G : routage manual, règles fausses", async () => {
      await connect(org.orgId, "ACTIVE", new Date());
      fake.setCapabilities({ b2g: false });
      const clientId = await createIssuableClient(app, org.orgId, { isPublicEntity: true, siren: "73282932000009" });

      const flags = await detail(org.cookie, await draftFor(clientId));

      expect(flags).toMatchObject({ transmissionRulesApply: false, publicRoutingMode: "manual" });
    });

    it("sans connexion : règles fausses", async () => {
      await disconnect(org.orgId);
      const clientId = await createIssuableClient(app, org.orgId);

      expect((await detail(org.cookie, await draftFor(clientId))).transmissionRulesApply).toBe(false);
    });

    it("un membre reçoit les mêmes drapeaux sans lire la connexion", async () => {
      await connect(org.orgId, "ACTIVE", new Date());
      const member = await signup(app, "RulesMember");
      await addMember(app, org.cookie, org.orgId, member.userId, "member");
      await setActive(app, member.cookie, org.orgId);
      const clientId = await createIssuableClient(app, org.orgId);
      const invoiceId = await draftFor(clientId);

      const res = await fetch(`${app.baseUrl}/api/invoices/${invoiceId}`, { headers: { cookie: member.cookie } });
      const body = (await res.json()) as DetailFlags & Record<string, unknown>;

      expect(res.status).toBe(200);
      expect(body.transmissionRulesApply).toBe(true);
      expect(JSON.stringify(body)).not.toContain("activatedAt");
    });

    it("dueDateRequired : faux pour une facture émise", async () => {
      await connect(org.orgId, "ACTIVE", new Date());
      const clientId = await createIssuableClient(app, org.orgId);
      const invoiceId = await draftFor(clientId);
      expect((await post(org.cookie, `/api/invoices/${invoiceId}/issue`)).status).toBe(201);

      expect((await detail(org.cookie, invoiceId)).dueDateRequired).toBe(false);
    });
  });
});
