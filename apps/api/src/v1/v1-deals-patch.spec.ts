import { afterAll, beforeAll, describe, expect, it } from "vitest";
import frApi from "../i18n/fr/api.json";
import { bootTestApp } from "../test-app";
import { createMcpApiKey, createTestOrg } from "../test-helpers/mcp-client";
import { addMember, signup, type SignedUp } from "../test-helpers/time-fixtures";

// e2e INT-01 — PATCH /api/v1/deals/:id par clé API (Postgres réel, aucun mock).
//
// Prouve : la clé d'un membre modifie titre, statut et montant ; LOST enregistre le ProposalOutcome comme
// le PATCH web ; la clé d'un lecteur est refusée (403) sans toucher au deal.
// Limite de débit relevée avant le boot : v1-deals.spec.ts démarre à 5 req/min et son test 429 entrerait en
// collision avec la dizaine d'appels PATCH de ce fichier.

interface Envelope<T> {
  success: boolean;
  data?: T;
  error?: { code: string; message: string };
}

interface DealBody {
  id: string;
  title: string;
  status: string;
  amount: string | null;
}

describe("e2e PATCH /api/v1/deals/:id (INT-01 — Postgres réel)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let ownerA: SignedUp;
  let orgA: string;
  let memberKey: string;
  let viewerKey: string;
  let ownerB: SignedUp;
  let orgB: string;

  function headers(key: string): Record<string, string> {
    return { Authorization: `Bearer ${key}`, "content-type": "application/json" };
  }

  async function patch(key: string, id: string, body: unknown): Promise<{ status: number; json: Envelope<DealBody> }> {
    const res = await fetch(`${app.baseUrl}/api/v1/deals/${id}`, {
      method: "PATCH",
      headers: headers(key),
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as Envelope<DealBody> };
  }

  async function ownerPost<T>(path: string, body: unknown, owner: SignedUp = ownerA): Promise<T> {
    const res = await fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify(body),
    });
    expect(res.status, path).toBe(201);
    return (await res.json()) as T;
  }

  async function createContact(owner: SignedUp = ownerA): Promise<string> {
    return (
      await ownerPost<{ id: string }>(
        "/api/contacts",
        { name: "Contact", email: `c+${Date.now()}-${Math.random().toString(36).slice(2)}@x.test` },
        owner,
      )
    ).id;
  }

  async function createDeal(title: string, owner: SignedUp = ownerA, amount?: number): Promise<string> {
    const contactId = await createContact(owner);
    return (await ownerPost<{ id: string }>("/api/deals", { title, contactId, status: "LEAD", amount }, owner)).id;
  }

  beforeAll(async () => {
    process.env.API_RATE_LIMIT_PER_MIN = "1000";
    app = await bootTestApp();

    ownerA = await signup(app, "patch-owner-a");
    orgA = await createTestOrg(app, ownerA.cookie, "PatchOrgA");

    const member = await signup(app, "patch-member-a");
    await addMember(app, ownerA.cookie, orgA, member.userId, "member");
    memberKey = (await createMcpApiKey(app, orgA, member.userId)).key;

    const viewer = await signup(app, "patch-viewer-a");
    await addMember(app, ownerA.cookie, orgA, viewer.userId, "viewer");
    viewerKey = (await createMcpApiKey(app, orgA, viewer.userId)).key;

    ownerB = await signup(app, "patch-owner-b");
    orgB = await createTestOrg(app, ownerB.cookie, "PatchOrgB");
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("la clé d'un membre passe un deal à LOST et le ProposalOutcome LOST est enregistré", async () => {
    // Arrange : un deal avec une proposition BROUILLON créée par la même clé
    const dealId = await createDeal("Deal à perdre");
    const created = await fetch(`${app.baseUrl}/api/v1/proposals`, {
      method: "POST",
      headers: headers(memberKey),
      body: JSON.stringify({ dealId, title: "Offre", bodyJson: { type: "doc", content: [] } }),
    });
    expect(created.status).toBe(201);
    const proposalId = ((await created.json()) as Envelope<{ id: string }>).data?.id as string;

    // Act
    const res = await patch(memberKey, dealId, { status: "LOST" });

    // Assert
    expect(res.status).toBe(200);
    expect(res.json.success).toBe(true);
    expect(res.json.data?.status).toBe("LOST");
    const outcome = await app.basePrisma.proposalOutcome.findFirst({ where: { proposalId } });
    expect(outcome?.outcome).toBe("LOST");
  });

  it("status LOST envoyé deux fois ne crée qu'un seul ProposalOutcome (enregistré sur la transition)", async () => {
    const dealId = await createDeal("Deal perdu deux fois");
    const created = await fetch(`${app.baseUrl}/api/v1/proposals`, {
      method: "POST",
      headers: headers(memberKey),
      body: JSON.stringify({ dealId, title: "Offre", bodyJson: { type: "doc", content: [] } }),
    });
    const proposalId = ((await created.json()) as Envelope<{ id: string }>).data?.id as string;

    const first = await patch(memberKey, dealId, { status: "LOST" });
    const second = await patch(memberKey, dealId, { status: "LOST", title: "Perdu, renommé" });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await app.basePrisma.proposalOutcome.count({ where: { proposalId } })).toBe(1);
  });

  it("titre et montant sont modifiés, le montant sort en chaîne et le GET relit les mêmes valeurs", async () => {
    // Arrange
    const dealId = await createDeal("Ancien titre");

    // Act
    const res = await patch(memberKey, dealId, { title: "Nouveau titre", amount: 1234.5 });

    // Assert
    expect(res.status).toBe(200);
    expect(res.json.data?.title).toBe("Nouveau titre");
    expect(res.json.data?.amount).toBe("1234.5");
    const read = await fetch(`${app.baseUrl}/api/v1/deals/${dealId}`, { headers: headers(memberKey) });
    const body = (await read.json()) as Envelope<DealBody>;
    expect(body.data?.title).toBe("Nouveau titre");
    expect(body.data?.amount).toBe("1234.5");
  });

  it("une modification laisse une ligne d'audit v1.patch_deal avec la clé et le créateur (MD-03)", async () => {
    const dealId = await createDeal("Deal audité");

    const res = await patch(memberKey, dealId, { title: "Deal audité 2" });

    expect(res.status).toBe(200);
    const audit = await app.basePrisma.mcpAudit.findMany({ where: { orgId: orgA, tool: "v1.patch_deal", targetId: dealId } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ outcome: "OK", connectionId: null });
    expect(audit[0]?.userId).toBeTruthy();
    expect(audit[0]?.apiKeyId).toBeTruthy();
  });

  it("la clé d'un lecteur est refusée en 403 et le deal reste inchangé", async () => {
    // Arrange
    const dealId = await createDeal("Deal protégé");

    // Act
    const res = await patch(viewerKey, dealId, { title: "Piraté", status: "LOST" });

    // Assert
    expect(res.status).toBe(403);
    expect(res.json.success).toBe(false);
    expect(res.json.error?.code).toBe("forbidden");
    const row = await app.basePrisma.deal.findFirstOrThrow({ where: { id: dealId } });
    expect(row.title).toBe("Deal protégé");
    expect(row.status).toBe("LEAD");
  });

  describe("bornes du contrat", () => {
    async function expectUnchanged(dealId: string, title: string, status = "LEAD"): Promise<void> {
      const row = await app.basePrisma.deal.findFirstOrThrow({ where: { id: dealId } });
      expect(row.title).toBe(title);
      expect(row.status).toBe(status);
    }

    it("title null et status null répondent 400 sans modifier le deal", async () => {
      const dealId = await createDeal("Titre stable");

      const titleNull = await patch(memberKey, dealId, { title: null });
      const statusNull = await patch(memberKey, dealId, { status: null });

      expect(titleNull.status).toBe(400);
      expect(titleNull.json.error?.code).toBe("bad_request");
      expect(statusNull.status).toBe(400);
      await expectUnchanged(dealId, "Titre stable");
    });

    it("amount null efface le montant", async () => {
      const dealId = await createDeal("Avec montant", ownerA, 500);

      const res = await patch(memberKey, dealId, { amount: null });

      expect(res.status).toBe(200);
      expect(res.json.data?.amount).toBeNull();
      const row = await app.basePrisma.deal.findFirstOrThrow({ where: { id: dealId } });
      expect(row.amount).toBeNull();
    });

    it.each([
      ["négatif", -1],
      ["supérieur à la colonne Decimal(12, 2)", 10_000_000_000],
      ["à plus de 2 décimales", 1.234],
    ])("un montant %s répond 400", async (_label, amount) => {
      const dealId = await createDeal("Montant borné", ownerA, 100);

      const res = await patch(memberKey, dealId, { amount });

      expect(res.status).toBe(400);
      expect(res.json.success).toBe(false);
      const row = await app.basePrisma.deal.findFirstOrThrow({ where: { id: dealId } });
      expect(String(row.amount)).toBe("100");
    });

    it("un corps vide répond 400 bad_request", async () => {
      const dealId = await createDeal("Corps vide");

      const res = await patch(memberKey, dealId, {});

      expect(res.status).toBe(400);
      expect(res.json.error?.code).toBe("bad_request");
      await expectUnchanged(dealId, "Corps vide");
    });

    it("contactId, reason, position et orgId seuls répondent 400 et ne changent rien", async () => {
      const dealId = await createDeal("Affectation de masse");
      const before = await app.basePrisma.deal.findFirstOrThrow({ where: { id: dealId } });
      const otherContact = await createContact();

      const res = await patch(memberKey, dealId, { contactId: otherContact, reason: "x", position: 3, orgId: orgB });

      expect(res.status).toBe(400);
      expect(res.json.error?.code).toBe("bad_request");
      const after = await app.basePrisma.deal.findFirstOrThrow({ where: { id: dealId } });
      expect(after.contactId).toBe(before.contactId);
      expect(after.orgId).toBe(orgA);
    });

    it("contactId joint à un champ valide est ignoré, le champ valide est appliqué", async () => {
      const dealId = await createDeal("Champ mixte");
      const before = await app.basePrisma.deal.findFirstOrThrow({ where: { id: dealId } });
      const otherContact = await createContact();

      const res = await patch(memberKey, dealId, { title: "Champ mixte 2", contactId: otherContact, orgId: orgB });

      expect(res.status).toBe(200);
      const after = await app.basePrisma.deal.findFirstOrThrow({ where: { id: dealId } });
      expect(after.title).toBe("Champ mixte 2");
      expect(after.contactId).toBe(before.contactId);
      expect(after.orgId).toBe(orgA);
    });

    it("un titre de 201 caractères et un statut inconnu répondent 400", async () => {
      const dealId = await createDeal("Bornes texte");

      const longTitle = await patch(memberKey, dealId, { title: "a".repeat(201) });
      const badStatus = await patch(memberKey, dealId, { status: "ARCHIVED" });

      expect(longTitle.status).toBe(400);
      expect(badStatus.status).toBe(400);
      await expectUnchanged(dealId, "Bornes texte");
    });

    it("un deal d'une autre organisation répond 404 et reste inchangé", async () => {
      const dealBId = await createDeal("Deal org B", ownerB);

      const res = await patch(memberKey, dealBId, { title: "Volé", status: "LOST" });

      expect(res.status).toBe(404);
      expect(res.json.error?.code).toBe("not_found");
      const row = await app.basePrisma.deal.findFirstOrThrow({ where: { id: dealBId } });
      expect(row.title).toBe("Deal org B");
      expect(row.status).toBe("LEAD");
      expect(row.orgId).toBe(orgB);
    });

    it("id mal formé et id inconnu répondent le même 404", async () => {
      const malformed = await patch(memberKey, "abc", { title: "x" });
      const unknown = await patch(memberKey, "11111111-1111-4111-8111-111111111111", { title: "x" });

      expect(malformed.status).toBe(404);
      expect(unknown.status).toBe(404);
      expect(malformed.json.error?.code).toBe("not_found");
      expect(malformed.json.error?.message).toBe(unknown.json.error?.message);
    });

    it("sans clé ou avec un cookie de session seul, la réponse est 401", async () => {
      const dealId = await createDeal("Sans clé");

      const noAuth = await fetch(`${app.baseUrl}/api/v1/deals/${dealId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "x" }),
      });
      const cookieOnly = await fetch(`${app.baseUrl}/api/v1/deals/${dealId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: ownerA.cookie },
        body: JSON.stringify({ title: "x" }),
      });

      expect(noAuth.status).toBe(401);
      expect(((await noAuth.json()) as Envelope<never>).error?.code).toBe("unauthorized");
      expect(cookieOnly.status).toBe(401);
      await expectUnchanged(dealId, "Sans clé");
    });

    it("le statut WON répond 200 et ne crée aucun ProposalOutcome", async () => {
      const dealId = await createDeal("Deal gagné");
      const created = await fetch(`${app.baseUrl}/api/v1/proposals`, {
        method: "POST",
        headers: headers(memberKey),
        body: JSON.stringify({ dealId, title: "Offre", bodyJson: { type: "doc", content: [] } }),
      });
      const proposalId = ((await created.json()) as Envelope<{ id: string }>).data?.id as string;

      const res = await patch(memberKey, dealId, { status: "WON" });

      expect(res.status).toBe(200);
      expect(res.json.data?.status).toBe("WON");
      expect(await app.basePrisma.proposalOutcome.findFirst({ where: { proposalId } })).toBeNull();
    });
  });

  describe("rôle du créateur de la clé", () => {
    it("une clé dont le créateur a quitté l'organisation répond 403 avec le message français", async () => {
      const leaver = await signup(app, "patch-leaver");
      await addMember(app, ownerA.cookie, orgA, leaver.userId, "member");
      const { key } = await createMcpApiKey(app, orgA, leaver.userId);
      const dealId = await createDeal("Créateur parti");
      await app.basePrisma
        .$executeRaw`DELETE FROM "member" WHERE "organizationId" = ${orgA} AND "userId" = ${leaver.userId}`;

      const res = await patch(key, dealId, { title: "Refusé" });

      expect(res.status).toBe(403);
      expect(res.json.error?.code).toBe("forbidden");
      expect(res.json.error?.message).toBe(frApi.v1.creator_not_member);
      const row = await app.basePrisma.deal.findFirstOrThrow({ where: { id: dealId } });
      expect(row.title).toBe("Créateur parti");
    });

    it("une clé historique sans utilisateur est refusée en 403 et le deal reste inchangé (décision du 2026-12-07)", async () => {
      const { key } = await createMcpApiKey(app, orgA, null);
      const dealId = await createDeal("Clé historique");

      const res = await patch(key, dealId, { title: "Clé historique 2", status: "LOST" });

      expect(res.status).toBe(403);
      expect(res.json.error?.code).toBe("forbidden");
      expect(res.json.error?.message).toBe(frApi.v1.legacy_key_no_user);
      const row = await app.basePrisma.deal.findFirstOrThrow({ where: { id: dealId } });
      expect(row.title).toBe("Clé historique");
      expect(row.status).toBe("LEAD");
    });

    it("la clé du propriétaire est acceptée", async () => {
      const { key } = await createMcpApiKey(app, orgA, ownerA.userId);
      const dealId = await createDeal("Clé propriétaire");

      const res = await patch(key, dealId, { amount: 42 });

      expect(res.status).toBe(200);
      expect(res.json.data?.amount).toBe("42");
    });

    it("un membre rétrogradé lecteur après la création de la clé est refusé à l'appel suivant", async () => {
      const demoted = await signup(app, "patch-demoted");
      await addMember(app, ownerA.cookie, orgA, demoted.userId, "member");
      const { key } = await createMcpApiKey(app, orgA, demoted.userId);
      const dealId = await createDeal("Rôle relu");
      const before = await patch(key, dealId, { title: "Rôle relu 2" });
      await app.basePrisma
        .$executeRaw`UPDATE "member" SET "role" = 'viewer' WHERE "organizationId" = ${orgA} AND "userId" = ${demoted.userId}`;

      const after = await patch(key, dealId, { title: "Rôle relu 3" });

      expect(before.status).toBe(200);
      expect(after.status).toBe(403);
      const row = await app.basePrisma.deal.findFirstOrThrow({ where: { id: dealId } });
      expect(row.title).toBe("Rôle relu 2");
    });
  });
});
