import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

  async function ownerPost<T>(path: string, body: unknown): Promise<T> {
    const res = await fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerA.cookie },
      body: JSON.stringify(body),
    });
    expect(res.status, path).toBe(201);
    return (await res.json()) as T;
  }

  async function createDeal(title: string): Promise<string> {
    const contact = await ownerPost<{ id: string }>("/api/contacts", {
      name: "Contact",
      email: `c+${Date.now()}-${Math.random().toString(36).slice(2)}@x.test`,
    });
    return (await ownerPost<{ id: string }>("/api/deals", { title, contactId: contact.id, status: "LEAD" })).id;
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
});
