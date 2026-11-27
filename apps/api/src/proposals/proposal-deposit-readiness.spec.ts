import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { addMember, setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

// e2e DEP-01 (D-03) — GET /api/proposals/:id/deposit-readiness : l'éditeur de proposition prévient d'une identité
// légale incomplète avant l'envoi. Lecture seule, jamais bloquante : l'envoi reste libre. Postgres RÉEL.

const CREATE_ORG = "/api/auth/organization/create";
const DOC = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Offre." }] }] };
const UNKNOWN_UUID = "00000000-0000-4000-8000-000000000000";
const EXPLICIT_PERCENT = 30;

interface Readiness {
  depositPlanned: boolean;
  clientOrgId: string | null;
  missing: { scope: string; field: string }[];
}

interface Scenario {
  orgId: string;
  cookie: string;
  proposalId: string;
  clientOrgId: string | null;
}

interface ScenarioOptions {
  depositPercent?: number | null;
  orgDefaultPercent?: number;
  withClient?: boolean;
  sellerComplete?: boolean;
}

describe("e2e /api/proposals/:id/deposit-readiness (real Postgres)", () => {
  let app: TestApp;

  const rnd = (): string => `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  async function createOrg(cookie: string, name: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name, slug: `${name.toLowerCase()}-${rnd()}` }),
    });
    expect([200, 201]).toContain(res.status);
    const id = ((await res.json()) as { id: string }).id;
    await setActive(app, cookie, id);
    return id;
  }

  async function scenario(label: string, options: ScenarioOptions = {}): Promise<Scenario> {
    const owner = await signup(app, `${label}-owner`);
    const orgId = await createOrg(owner.cookie, label);
    if (options.sellerComplete) await seedIssuableIdentity(app, orgId);
    if (options.orgDefaultPercent !== undefined) {
      await app.basePrisma.organization.update({ where: { id: orgId }, data: { defaultDepositPercent: options.orgDefaultPercent } });
    }
    const clientOrgId = options.withClient === false ? null : await createIssuableClient(app, orgId);
    const contact = await app.basePrisma.contact.create({
      data: { orgId, name: "Client", email: `c+${rnd()}@client.test`, clientOrgId },
    });
    const deal = await app.basePrisma.deal.create({ data: { orgId, contactId: contact.id, title: "Deal", clientOrgId } });
    const proposal = await app.basePrisma.proposal.create({
      data: { orgId, dealId: deal.id, title: "Devis", bodyJson: DOC, depositPercent: options.depositPercent ?? null },
    });
    return { orgId, cookie: owner.cookie, proposalId: proposal.id, clientOrgId };
  }

  const readiness = (cookie: string, id: string): Promise<Response> =>
    fetch(`${app.baseUrl}/api/proposals/${id}/deposit-readiness`, { headers: { cookie } });

  async function readinessBody(sc: Scenario): Promise<Readiness> {
    const res = await readiness(sc.cookie, sc.proposalId);
    expect(res.status).toBe(200);
    return (await res.json()) as Readiness;
  }

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true });
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("pourcentage effectif 30 et SIRET absent : acompte prévu, manque { seller, siret }", async () => {
    const sc = await scenario("ReadySiret", { depositPercent: EXPLICIT_PERCENT });

    const body = await readinessBody(sc);

    expect(body.depositPlanned).toBe(true);
    expect(body.clientOrgId).toBe(sc.clientOrgId);
    expect(body.missing).toContainEqual({ scope: "seller", field: "siret", kind: "missing", group: "legal" });
  });

  it("depositPercent 0 sur la proposition : aucun acompte prévu, même si l'org en a un par défaut", async () => {
    const sc = await scenario("ReadyZero", { depositPercent: 0, orgDefaultPercent: EXPLICIT_PERCENT });

    expect((await readinessBody(sc)).depositPlanned).toBe(false);
  });

  it("sans override : le pourcentage par défaut de l'organisation décide", async () => {
    const planned = await scenario("ReadyDefaultOn", { orgDefaultPercent: EXPLICIT_PERCENT });
    const none = await scenario("ReadyDefaultOff", { orgDefaultPercent: 0 });

    expect((await readinessBody(planned)).depositPlanned).toBe(true);
    expect((await readinessBody(none)).depositPlanned).toBe(false);
  });

  it("deal sans client : clientOrgId null, manque { buyer, client }", async () => {
    const sc = await scenario("ReadyNoClient", { withClient: false, sellerComplete: true });

    const body = await readinessBody(sc);

    expect(body.clientOrgId).toBeNull();
    expect(body.missing).toEqual([{ scope: "buyer", field: "client", kind: "missing", group: "legal" }]);
  });

  it("client incomplet : les champs d'adresse de l'acheteur sont listés", async () => {
    const sc = await scenario("ReadyBuyerGap", { sellerComplete: true });
    await app.basePrisma.clientOrg.update({ where: { id: sc.clientOrgId! }, data: { street: null, siren: null } });

    const { missing } = await readinessBody(sc);

    expect(missing).toContainEqual({ scope: "buyer", field: "street", kind: "missing", group: "legal" });
    expect(missing).toContainEqual({ scope: "buyer", field: "siren", kind: "missing", group: "legal" });
    expect(missing.every((m) => m.scope === "buyer")).toBe(true);
  });

  it("surcharge de routage acheteur périmée : n'apparaît pas dans les manques, comme pour l'acompte automatique (WR-01)", async () => {
    const sc = await scenario("ReadyStaleRouting", { sellerComplete: true });
    // Test seulement : écriture directe d'un état hérité d'avant la validation de sauvegarde.
    await app.basePrisma.clientOrg.update({ where: { id: sc.clientOrgId! }, data: { routingAddress: "111111111_OLD" } });

    const { missing } = await readinessBody(sc);

    expect(missing).toEqual([]);
  });

  it("vendeur NORMAL sans numéro de TVA (état hérité) : manque { seller, vatNumber }, comme pour l'acompte automatique (R5, WR-01)", async () => {
    const sc = await scenario("ReadyVatNumber", { sellerComplete: true });
    // Test seulement : écriture directe, l'API refuse le régime NORMAL sans numéro de TVA.
    await app.basePrisma.organization.update({ where: { id: sc.orgId }, data: { vatRegime: "NORMAL", vatNumber: null } });

    const { missing } = await readinessBody(sc);

    expect(missing).toEqual([{ scope: "seller", field: "vatNumber", kind: "missing", group: "legal" }]);
  });

  it("vendeur en franchise sans numéro de TVA : aucun manque (R5 ne vise que le régime NORMAL)", async () => {
    const sc = await scenario("ReadyFranchise", { sellerComplete: true });
    await app.basePrisma.organization.update({ where: { id: sc.orgId }, data: { vatRegime: "FRANCHISE", vatNumber: null } });

    expect((await readinessBody(sc)).missing).toEqual([]);
  });

  it("surcharge de routage vendeur périmée : n'apparaît pas dans les manques (WR-01)", async () => {
    const sc = await scenario("ReadyStaleSellerRouting", { sellerComplete: true });
    await app.basePrisma.organization.update({ where: { id: sc.orgId }, data: { routingAddress: "999999999_OLD" } });

    expect((await readinessBody(sc)).missing).toEqual([]);
  });

  it("identité complète : aucun manque, la catégorie d'opération n'est pas demandée", async () => {
    const sc = await scenario("ReadyComplete", { sellerComplete: true });

    const body = await readinessBody(sc);

    expect(body.missing).toEqual([]);
  });

  it("proposition d'une autre organisation, inconnue ou id non UUID : 404, sans lecture de l'autre org (T-3-28)", async () => {
    const a = await scenario("ReadyOrgA");
    const b = await scenario("ReadyOrgB");

    expect((await readiness(b.cookie, a.proposalId)).status).toBe(404);
    expect((await readiness(a.cookie, UNKNOWN_UUID)).status).toBe(404);
    expect((await readiness(a.cookie, "pas-un-uuid")).status).toBe(404);
  });

  it("client rattaché au deal mais d'une autre organisation : lu par orgId, donc compté comme absent (T-3-28)", async () => {
    const a = await scenario("ReadyForeignClient", { sellerComplete: true });
    const other = await scenario("ReadyForeignOwner");
    await app.basePrisma.deal.updateMany({ where: { orgId: a.orgId }, data: { clientOrgId: other.clientOrgId } });

    const { missing } = await readinessBody(a);

    expect(missing).toEqual([{ scope: "buyer", field: "client", kind: "missing", group: "legal" }]);
  });

  it("lecture ouverte à un membre, refusée sans session", async () => {
    const sc = await scenario("ReadyMember");
    const member = await signup(app, "ready-member");
    await addMember(app, sc.cookie, sc.orgId, member.userId, "member");
    await setActive(app, member.cookie, sc.orgId);

    expect((await readiness(member.cookie, sc.proposalId)).status).toBe(200);
    expect((await fetch(`${app.baseUrl}/api/proposals/${sc.proposalId}/deposit-readiness`)).status).toBe(401);
  });

  it("POST :id/send reste accepté avec une identité incomplète (D-03, jamais bloquant)", async () => {
    const sc = await scenario("ReadySend", { withClient: false });
    expect((await readinessBody(sc)).missing.length).toBeGreaterThan(0);

    const res = await fetch(`${app.baseUrl}/api/proposals/${sc.proposalId}/send`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: sc.cookie },
    });

    expect([200, 201]).toContain(res.status);
  });
});
