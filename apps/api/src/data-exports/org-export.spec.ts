import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import type { OrgExportDto, OrgExportListDto } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { EXPORT_MANIFEST } from "./export-manifest";
import { signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";

// e2e export RGPD de l'organisation (RGPD-01) — Postgres réel, stockage objet en mémoire (StorageStub).

const BOOT_TIMEOUT_MS = 180_000;
const EXPORTS = "/api/orgs/me/exports";
const POLL_INTERVAL_MS = 200;
const POLL_TIMEOUT_MS = 30_000;
const MS_PER_DAY = 86_400_000;
const EXPORT_TTL_DAYS = 7;
const SECRET_KEY_PATTERN = /hash|secret|token|password/i;
const SECRET_MARKER = "SECRET-MARKER";
const OTHER_ORG_MARKER = "other-org-marker";
const PAGINATION_ROWS = 1250;

describe("e2e export RGPD (RGPD-01 — real PG)", () => {
  let app: TestApp;
  let owner: SignedUp;
  let orgId: string;
  let contactEmail: string;
  let otherOwner: SignedUp;
  let emptyOwner: SignedUp;

  const listExports = async (cookie: string): Promise<OrgExportListDto> => {
    const res = await fetch(`${app.baseUrl}${EXPORTS}`, { headers: { cookie } });
    expect(res.status).toBe(200);
    return (await res.json()) as OrgExportListDto;
  };

  const waitForDone = async (cookie: string, exportId: string): Promise<OrgExportDto> => {
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    for (;;) {
      const found = (await listExports(cookie)).rgpd.find((item) => item.id === exportId);
      if (found && (found.status === "DONE" || found.status === "FAILED")) return found;
      if (Date.now() > deadline) throw new Error(`export ${exportId} non terminé en ${POLL_TIMEOUT_MS} ms`);
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  };

  const requestArchive = async (cookie: string): Promise<Record<string, Uint8Array>> => {
    const res = await fetch(`${app.baseUrl}${EXPORTS}`, { method: "POST", headers: { cookie } });
    expect(res.status).toBe(202);
    const created = (await res.json()) as OrgExportDto;
    expect((await waitForDone(cookie, created.id)).status).toBe("DONE");
    const download = await fetch(`${app.baseUrl}${EXPORTS}/${created.id}/download`, { headers: { cookie } });
    expect(download.status).toBe(200);
    return unzipSync(new Uint8Array(await download.arrayBuffer()));
  };
  const readJson = <T>(files: Record<string, Uint8Array>, name: string): T =>
    JSON.parse(strFromU8(files[name])) as T;
  const orgIdOf = async (userId: string): Promise<string> => {
    const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
      SELECT "organizationId" FROM "member" WHERE "userId" = ${userId} LIMIT 1`;
    return rows[0].organizationId;
  };
  const collectKeys = (value: unknown, found: Set<string>): void => {
    if (Array.isArray(value)) {
      for (const item of value) collectKeys(item, found);
    } else if (typeof value === "object" && value !== null) {
      for (const [key, nested] of Object.entries(value)) {
        found.add(key);
        collectKeys(nested, found);
      }
    }
  };

  // Une ligne par modèle sensible : clés d'API, secret de webhook, jeton de portail, empreintes de lien.
  const seedFullOrg = async (targetOrgId: string, contactId: string, dealId: string): Promise<void> => {
    const proposal = await app.basePrisma.proposal.create({
      data: { orgId: targetOrgId, dealId, title: "Proposition", bodyJson: {}, shareTokenHash: `${SECRET_MARKER}-share-${targetOrgId}` },
    });
    await app.basePrisma.quoteLine.create({
      data: { proposalId: proposal.id, description: "Ligne de devis", unitPrice: 100, position: 0 },
    });
    const project = await app.basePrisma.project.create({
      data: { orgId: targetOrgId, dealId, proposalId: proposal.id, title: "Projet", budgetSnapshot: {} },
    });
    await app.basePrisma.task.create({ data: { projectId: project.id, title: "Tâche", position: 0 } });
    const invoice = await app.basePrisma.invoice.create({ data: { orgId: targetOrgId, projectId: project.id } });
    await app.basePrisma.invoiceLine.create({
      data: { invoiceId: invoice.id, description: "Ligne de facture", quantity: 1, unitPrice: 50, position: 0 },
    });
    await app.basePrisma.payment.create({
      data: {
        orgId: targetOrgId,
        stripePaymentIntentId: `pi_${targetOrgId}`,
        amountCents: 1000,
        paymentTokenHash: `${SECRET_MARKER}-payment-${targetOrgId}`,
        tokenKid: `${SECRET_MARKER}-kid`,
      },
    });
    await app.basePrisma.apiKey.create({
      data: { orgId: targetOrgId, name: "Clé", keyHash: `${SECRET_MARKER}-key-${targetOrgId}`, prefix: "ksl_live_abcd1234" },
    });
    await app.basePrisma.webhookEndpoint.create({
      data: { orgId: targetOrgId, url: "https://example.com/hook", secret: `${SECRET_MARKER}-webhook`, events: ["deal.won"] },
    });
    await app.basePrisma.portalSession.create({
      data: { contactId, tokenHash: `${SECRET_MARKER}-portal-${targetOrgId}`, expiresAt: new Date(Date.now() + 3_600_000) },
    });
  };

  let exportId = "";

  beforeAll(async () => {
    app = await bootTestApp();
    owner = await signup(app, "exp-owner");
    otherOwner = await signup(app, "exp-other");
    emptyOwner = await signup(app, "exp-empty");
    orgId = await orgIdOf(owner.userId);
    contactEmail = `client+${Date.now()}@example.com`;
    const contact = await app.basePrisma.contact.create({
      data: { orgId, name: "Client Export", email: contactEmail },
    });
    const deal = await app.basePrisma.deal.create({ data: { orgId, contactId: contact.id, title: "Deal Export" } });
    await seedFullOrg(orgId, contact.id, deal.id);

    const otherOrgId = await orgIdOf(otherOwner.userId);
    const otherContact = await app.basePrisma.contact.create({
      data: { orgId: otherOrgId, name: OTHER_ORG_MARKER, email: `${OTHER_ORG_MARKER}@example.com` },
    });
    const otherDeal = await app.basePrisma.deal.create({
      data: { orgId: otherOrgId, contactId: otherContact.id, title: OTHER_ORG_MARKER },
    });
    await seedFullOrg(otherOrgId, otherContact.id, otherDeal.id);
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
  });

  it("(a) POST répond 202 PENDING, puis l'export passe DONE avec sizeBytes et expiresAt = fin + 7 jours", async () => {
    const res = await fetch(`${app.baseUrl}${EXPORTS}`, { method: "POST", headers: { cookie: owner.cookie } });

    expect(res.status).toBe(202);
    const created = (await res.json()) as OrgExportDto;
    expect(created.status).toBe("PENDING");
    exportId = created.id;

    const done = await waitForDone(owner.cookie, exportId);
    expect(done.status).toBe("DONE");
    expect(done.sizeBytes).toBeGreaterThan(0);
    expect(done.finishedAt).not.toBeNull();
    expect(new Date(done.expiresAt as string).getTime() - new Date(done.finishedAt as string).getTime()).toBe(
      EXPORT_TTL_DAYS * MS_PER_DAY,
    );
  });

  it("(b) GET download renvoie le ZIP des données et prouve le téléchargement (downloadedAt, deletionExportReady)", async () => {
    const before = await listExports(owner.cookie);
    expect(before.rgpd[0].downloadedAt).toBeNull();
    expect(before.deletionExportReady).toBe(false);

    const res = await fetch(`${app.baseUrl}${EXPORTS}/${exportId}/download`, { headers: { cookie: owner.cookie } });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/zip");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="kessel-export-\d{4}-\d{2}-\d{2}\.zip"$/);
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(Object.keys(files)).toEqual(expect.arrayContaining(["manifest.json", "members.json", "contacts.json"]));
    const members = JSON.parse(strFromU8(files["members.json"])) as { email: string; role: string }[];
    expect(members).toEqual([expect.objectContaining({ email: owner.email, role: "owner" })]);
    const contacts = JSON.parse(strFromU8(files["contacts.json"])) as { email: string }[];
    expect(contacts.map((contact) => contact.email)).toEqual([contactEmail]);

    const after = await listExports(owner.cookie);
    expect(after.rgpd[0].downloadedAt).not.toBeNull();
    expect(after.deletionExportReady).toBe(true);
  });

  it("contient un fichier JSON par modèle inclus du manifeste, avec les lignes de l'org", async () => {
    const files = await requestArchive(owner.cookie);

    for (const entry of Object.values(EXPORT_MANIFEST)) {
      if (entry.include) expect(Object.keys(files)).toContain(`${entry.file}.json`);
    }
    for (const name of ["proposals", "quote-lines", "projects", "tasks", "invoices", "invoice-lines", "api-keys"]) {
      expect(readJson<unknown[]>(files, `${name}.json`), name).toHaveLength(1);
    }
    expect(readJson<{ id: string }[]>(files, "organization.json").map((row) => row.id)).toEqual([orgId]);
  });

  it("n'exporte aucune clé hash, secret, token ou password ni aucune valeur secrète", async () => {
    const files = await requestArchive(owner.cookie);

    const keys = new Set<string>();
    for (const [name, content] of Object.entries(files)) {
      const text = strFromU8(content);
      collectKeys(JSON.parse(text), keys);
      expect(text, name).not.toContain(SECRET_MARKER);
    }
    expect([...keys].filter((key) => SECRET_KEY_PATTERN.test(key))).toEqual([]);
  });

  it("n'exporte aucune ligne d'une seconde org", async () => {
    const files = await requestArchive(owner.cookie);

    for (const [name, content] of Object.entries(files)) {
      expect(strFromU8(content), name).not.toContain(OTHER_ORG_MARKER);
    }
  });

  it("donne [] pour chaque modèle d'une org sans données", async () => {
    const files = await requestArchive(emptyOwner.cookie);

    for (const entry of Object.values(EXPORT_MANIFEST)) {
      if (!entry.include || entry.scope.kind === "self") continue;
      expect(readJson<unknown[]>(files, `${entry.file}.json`), entry.file).toEqual([]);
    }
    expect(readJson<unknown[]>(files, "members.json")).toHaveLength(1);
  });

  it("trie par createdAt puis id, sans doublon ni perte au-delà d'un lot de 500", async () => {
    const createdAt = new Date("2020-01-01T00:00:00.000Z");
    await app.basePrisma.contact.createMany({
      data: [
        { id: "zz-contact", orgId, name: "Zz", email: "zz@example.com", createdAt },
        { id: "aa-contact", orgId, name: "Aa", email: "aa@example.com", createdAt },
      ],
    });
    await app.basePrisma.pricingItem.createMany({
      data: Array.from({ length: PAGINATION_ROWS }, (_, index) => ({
        id: `item-${String(index).padStart(5, "0")}`,
        orgId,
        name: `Prestation ${index}`,
        unitPrice: 10,
        createdAt,
      })),
    });

    const files = await requestArchive(owner.cookie);

    const contacts = readJson<{ id: string }[]>(files, "contacts.json");
    expect(contacts.slice(0, 2).map((row) => row.id)).toEqual(["aa-contact", "zz-contact"]);
    const items = readJson<{ id: string }[]>(files, "pricing-items.json").map((row) => row.id);
    expect(items).toHaveLength(PAGINATION_ROWS);
    expect(items).toEqual([...items].sort());
  });

  it("donne les mêmes fichiers JSON pour deux exports successifs d'une org inchangée", async () => {
    const first = await requestArchive(owner.cookie);
    const second = await requestArchive(owner.cookie);

    expect(Object.keys(second).sort()).toEqual(Object.keys(first).sort());
    for (const name of Object.keys(first)) {
      if (name === "manifest.json") continue;
      expect(strFromU8(second[name]), name).toBe(strFromU8(first[name]));
    }
  });
});
