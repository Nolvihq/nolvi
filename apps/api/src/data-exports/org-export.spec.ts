import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import type { OrgExportDto, OrgExportListDto } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";

// e2e export RGPD de l'organisation (RGPD-01) — Postgres réel, stockage objet en mémoire (StorageStub).

const BOOT_TIMEOUT_MS = 180_000;
const EXPORTS = "/api/orgs/me/exports";
const POLL_INTERVAL_MS = 200;
const POLL_TIMEOUT_MS = 30_000;
const MS_PER_DAY = 86_400_000;
const EXPORT_TTL_DAYS = 7;

describe("e2e export RGPD (RGPD-01 — real PG)", () => {
  let app: TestApp;
  let owner: SignedUp;
  let orgId: string;
  let contactEmail: string;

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

  let exportId = "";

  beforeAll(async () => {
    app = await bootTestApp();
    owner = await signup(app, "exp-owner");
    const membership = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
      SELECT "organizationId" FROM "member" WHERE "userId" = ${owner.userId} LIMIT 1`;
    orgId = membership[0].organizationId;
    contactEmail = `client+${Date.now()}@example.com`;
    const contact = await app.basePrisma.contact.create({
      data: { orgId, name: "Client Export", email: contactEmail },
    });
    await app.basePrisma.deal.create({ data: { orgId, contactId: contact.id, title: "Deal Export" } });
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
});
