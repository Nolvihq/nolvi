import { Logger } from "@nestjs/common";
import Stripe from "stripe";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bootTestApp } from "../test-app";
import { obtainToken } from "../test-helpers/oauth-flow";
import { addMember, setActive, signUpVerified, TEST_PASSWORD, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import {
  downloadFreshExport,
  NO_ROWS,
  orgIdOf,
  orgNameOf,
  postDeletion,
  rowCounts,
  seedRichOrg,
  type DepositFixture,
} from "./deletion-fixtures";

// e2e suppression d'organisation (RGPD-02, D-16, D-17, D-18) : Postgres réel, stockage objet en mémoire, SMTP simulé.
// Un seul boot (`smtp: true` impose son propre fichier : les options d'auth sont figées à l'import).

const BOOT_TIMEOUT_MS = 180_000;
const CONTACTS = "/api/contacts";
const WEBHOOK = "/api/webhooks/stripe";
const WEBHOOK_SECRET = "whsec_test_secret_kessel_org_deletion";
const NEW_TERMS_VERSION = "2027-01-01";

// Types seuls : les modules se chargent après DATABASE_URL (import dynamique, comme test-app.ts).
type ExportMaintenanceJob = import("../data-exports/export-maintenance.job").ExportMaintenanceJob;
// insertPending est privé : le spec le cible par sa forme, pas par la classe.
type InvoiceExportJobs = {
  processDue: (now: Date) => Promise<number>;
  insertPending: (orgId: string, period: string) => Promise<string | null>;
};

interface StorageStubLike {
  store: Map<string, Buffer>;
  removeObjectKeys: (bucket: "signed" | "portal", keys: string[]) => Promise<void>;
}

describe("e2e suppression d'organisation (RGPD-02 — real PG)", () => {
  let app: TestApp;
  let storage: StorageStubLike;
  let survivor: SignedUp;
  let survivorOrgId: string;
  let survivorFixture: DepositFixture;
  let savedWebhookSecret: string | undefined;
  let savedTermsVersion: string | undefined;

  const putObject = (key: string): void => {
    storage.store.set(key, Buffer.from("x"));
  };
  const createContact = (cookie: string, label: string) =>
    fetch(`${app.baseUrl}${CONTACTS}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: label, email: `${label}-${Date.now()}@example.com` }),
    });
  const confirmed = async (orgId: string) => ({
    password: TEST_PASSWORD,
    orgName: await orgNameOf(app, orgId),
    keepInvoices: true,
  });
  const readyOwner = async (label: string): Promise<{ owner: SignedUp; orgId: string }> => {
    const owner = await signUpVerified(app, label);
    const orgId = await orgIdOf(app, owner.userId);
    await downloadFreshExport(app, owner.cookie);
    // L'email « export prêt » part après le passage DONE : on l'attend, sinon il consommerait un `failNext` posé plus tard.
    await vi.waitFor(() => {
      expect(app.fakeMailer.sent.some((mail) => mail.to === owner.email && mail.meta.kind === "org-export-ready")).toBe(true);
    });
    return { owner, orgId };
  };
  const invoiceExportService = async (): Promise<InvoiceExportJobs> => {
    const { InvoiceExportService } = await import("../data-exports/invoice-export.service");
    return app._nestApp.get(InvoiceExportService) as InvoiceExportJobs;
  };
  const maintenanceJob = async (): Promise<ExportMaintenanceJob> => {
    const { ExportMaintenanceJob: Job } = await import("../data-exports/export-maintenance.job");
    return app._nestApp.get(Job) as ExportMaintenanceJob;
  };
  const keysMentioning = (fragment: string): string[] => [...storage.store.keys()].filter((key) => key.includes(fragment));
  const signInAttempt = (user: SignedUp): Promise<Response> =>
    fetch(`${app.baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: user.email, password: user.password }),
    });

  beforeAll(async () => {
    savedWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    savedTermsVersion = process.env.LEGAL_TERMS_VERSION;
    process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
    app = await bootTestApp({ smtp: true, disableThrottle: true });
    const { StorageService } = await import("@kessel/proposals");
    storage = app._nestApp.get(StorageService) as StorageStubLike;
    survivor = await signUpVerified(app, "del-survivor");
    survivorOrgId = await orgIdOf(app, survivor.userId);
    survivorFixture = await seedRichOrg(app, survivorOrgId, putObject);
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    if (savedWebhookSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = savedWebhookSecret;
    if (savedTermsVersion === undefined) delete process.env.LEGAL_TERMS_VERSION;
    else process.env.LEGAL_TERMS_VERSION = savedTermsVersion;
    vi.restoreAllMocks();
    await app?.stop();
  });

  it("(a) l'owner supprime son org et son compte après export téléchargé et double confirmation : 204, plus rien", async () => {
    const { owner, orgId } = await readyOwner("del-owner");
    expect((await createContact(owner.cookie, "client")).status).toBe(201);
    const before = await rowCounts(app, orgId, owner.userId);
    expect(before.organization).toBe(1);
    expect(before.contact).toBe(1);
    expect(before.user).toBe(1);

    const res = await postDeletion(app, owner.cookie, await confirmed(orgId));

    expect(res.status).toBe(204);
    expect(await rowCounts(app, orgId, owner.userId)).toEqual(NO_ROWS);
    expect((await fetch(`${app.baseUrl}${CONTACTS}`, { headers: { cookie: owner.cookie } })).status).toBe(401);
    expect((await signInAttempt(owner)).status).not.toBe(200);
  });

  it("(b) une org vide (sans facture ni fichier) se supprime aussi", async () => {
    const { owner, orgId } = await readyOwner("del-empty");

    const res = await postDeletion(app, owner.cookie, await confirmed(orgId));

    expect(res.status).toBe(204);
    expect(await rowCounts(app, orgId, owner.userId)).toEqual(NO_ROWS);
  });

  it("une facture finale qui reprend un acompte par les deux liens (lignes à l'envers) se supprime : aucune facture restante", async () => {
    const { owner, orgId } = await readyOwner("del-deposit");
    await seedRichOrg(app, orgId, putObject);
    const before = await rowCounts(app, orgId, owner.userId);
    expect(before.invoice).toBe(2);
    expect(before.invoiceLine).toBe(2);
    expect(before.payment).toBe(1);

    const res = await postDeletion(app, owner.cookie, await confirmed(orgId));

    expect(res.status).toBe(204);
    expect(await rowCounts(app, orgId, owner.userId)).toEqual(NO_ROWS);
  });

  it("les objets de l'org (factures, exports, portail, PDF signé) sont purgés du stockage ; ceux d'une autre org restent", async () => {
    const { owner, orgId } = await readyOwner("del-storage");
    const fixture = await seedRichOrg(app, orgId, putObject);
    expect(keysMentioning(orgId).length).toBeGreaterThan(3);

    const res = await postDeletion(app, owner.cookie, await confirmed(orgId));

    expect(res.status).toBe(204);
    expect(keysMentioning(orgId)).toEqual([]);
    expect(storage.store.has(fixture.signedPdfKey)).toBe(false);
    expect(storage.store.has(survivorFixture.signedPdfKey)).toBe(true);
    expect(storage.store.has(survivorFixture.portalKey)).toBe(true);
    expect(keysMentioning(survivorOrgId).length).toBeGreaterThan(0);
  });

  it("les autres membres gardent leur compte, perdent l'adhésion, sont repointés sur leur propre org et reçoivent un email", async () => {
    const { owner, orgId } = await readyOwner("del-members");
    const member = await signUpVerified(app, "del-member");
    const memberOrgId = await orgIdOf(app, member.userId);
    await addMember(app, owner.cookie, orgId, member.userId, "member");
    await setActive(app, member.cookie, orgId);
    app.fakeMailer.reset();
    const orgName = await orgNameOf(app, orgId);

    const res = await postDeletion(app, owner.cookie, await confirmed(orgId));

    expect(res.status).toBe(204);
    const memberRows = await rowCounts(app, orgId, member.userId);
    expect(memberRows.member).toBe(0);
    expect(memberRows.user).toBe(1);
    const sessions = await app.basePrisma.$queryRaw<{ activeOrganizationId: string | null }[]>`
      SELECT "activeOrganizationId" FROM "session" WHERE "userId" = ${member.userId}`;
    expect(sessions.length).toBeGreaterThan(0);
    expect(sessions.every((row) => row.activeOrganizationId === memberOrgId)).toBe(true);
    expect((await fetch(`${app.baseUrl}${CONTACTS}`, { headers: { cookie: member.cookie } })).status).toBe(200);
    await vi.waitFor(() => {
      const removed = app.fakeMailer.sent.filter((mail) => mail.meta.kind === "membership-removed");
      expect(removed.map((mail) => mail.to)).toEqual([member.email]);
      expect(removed[0].subject).toBe(`Votre accès à ${orgName} a été supprimé`);
    });
    expect(app.fakeMailer.sent.some((mail) => mail.to === owner.email && mail.meta.kind === "membership-removed")).toBe(false);
  });

  it("I18N-01 : l'email d'accès supprimé suit la langue de l'org supprimée (en)", async () => {
    const { owner, orgId } = await readyOwner("del-members-en");
    const member = await signUpVerified(app, "del-member-en");
    await addMember(app, owner.cookie, orgId, member.userId, "member");
    await app.basePrisma.organization.update({ where: { id: orgId }, data: { defaultLocale: "en" } });
    app.fakeMailer.reset();
    const orgName = await orgNameOf(app, orgId);

    const res = await postDeletion(app, owner.cookie, await confirmed(orgId));

    expect(res.status).toBe(204);
    await vi.waitFor(() => {
      const removed = app.fakeMailer.sent.filter((mail) => mail.meta.kind === "membership-removed");
      expect(removed.map((mail) => mail.to)).toEqual([member.email]);
      expect(removed[0].subject).toBe(`Your access to ${orgName} has been removed`);
    });
  });

  it("W9-35 : le profil membre et le chrono de l'owner dans une autre org partent avec son compte ; sa saisie de temps et les lignes des autres restent", async () => {
    const { owner, orgId } = await readyOwner("del-w9-35");
    await addMember(app, survivor.cookie, survivorOrgId, owner.userId, "member");
    const project = await app.basePrisma.project.findFirstOrThrow({ where: { orgId: survivorOrgId } });
    const profileOf = (userId: string) => app.basePrisma.memberProfile.count({ where: { orgId: survivorOrgId, userId } });
    const timerOf = (userId: string) => app.basePrisma.timerSession.count({ where: { orgId: survivorOrgId, userId } });
    const timeOf = (userId: string) => app.basePrisma.timeEntry.count({ where: { orgId: survivorOrgId, userId } });
    for (const userId of [owner.userId, survivor.userId]) {
      await app.basePrisma.memberProfile.create({ data: { orgId: survivorOrgId, userId } });
      await app.basePrisma.timerSession.create({
        data: { orgId: survivorOrgId, userId, projectId: project.id, state: "PAUSED", startedAt: new Date() },
      });
      await app.basePrisma.timeEntry.create({
        data: { orgId: survivorOrgId, userId, projectId: project.id, date: new Date(), durationMinutes: 30, hourlyRate: "50.00" },
      });
    }

    const res = await postDeletion(app, owner.cookie, await confirmed(orgId));

    expect(res.status).toBe(204);
    expect(await profileOf(owner.userId)).toBe(0);
    expect(await timerOf(owner.userId)).toBe(0);
    // Rétention liée à la facturation : la saisie de temps de l'owner reste dans l'org qui l'a facturée.
    expect(await timeOf(owner.userId)).toBe(1);
    expect(await profileOf(survivor.userId)).toBe(1);
    expect(await timerOf(survivor.userId)).toBe(1);
    expect(await timeOf(survivor.userId)).toBe(1);
  });

  it("Pitfall 10 : consentements, refresh tokens, jetons et connexions OAuth de l'org et du compte partent avec la suppression ; ceux d'un autre compte restent", async () => {
    const { owner, orgId } = await readyOwner("del-oauth");
    await addMember(app, survivor.cookie, survivorOrgId, owner.userId, "member");
    // Un jeton JWT (refresh token + consentement) et un jeton opaque (ligne oauthAccessToken) pour l'org de l'owner.
    await obtainToken(app, owner.cookie);
    await obtainToken(app, owner.cookie, { resource: null });
    // Un autre membre de l'org supprimée : son compte reste, mais son consentement porte l'org en referenceId.
    const orgMember = await signUpVerified(app, "del-oauth-member");
    await addMember(app, owner.cookie, orgId, orgMember.userId, "member");
    await setActive(app, orgMember.cookie, orgId);
    await obtainToken(app, orgMember.cookie);
    await app.basePrisma.mcpAudit.create({ data: { orgId, userId: owner.userId, tool: "list_projects", outcome: "OK" } });
    // Connexion de l'owner dans l'org d'un autre compte : sans clé étrangère vers le compte, elle doit partir aussi.
    await app.basePrisma.mcpConnection.create({
      data: { orgId: survivorOrgId, userId: owner.userId, clientId: "client-du-compte-supprime", clientName: "Assistant", readOnly: true },
    });
    const survivorToken = await obtainToken(app, survivor.cookie);

    const oauthRows = async (column: "referenceId" | "userId", value: string) => {
      const count = async (table: string): Promise<number> => {
        const rows = await app.basePrisma.$queryRawUnsafe<Array<{ n: number }>>(
          `SELECT count(*)::int AS n FROM "${table}" WHERE "${column}" = $1`,
          value,
        );
        return rows[0].n;
      };
      return { consent: await count("oauthConsent"), refresh: await count("oauthRefreshToken"), access: await count("oauthAccessToken") };
    };
    for (const [column, value] of [["referenceId", orgId], ["userId", owner.userId]] as const) {
      const before = await oauthRows(column, value);
      expect(before.consent, column).toBeGreaterThan(0);
      expect(before.refresh, column).toBeGreaterThan(0);
      expect(before.access, column).toBeGreaterThan(0);
    }
    expect((await oauthRows("userId", orgMember.userId)).consent).toBeGreaterThan(0);
    expect(await app.basePrisma.mcpConnection.count({ where: { orgId } })).toBeGreaterThan(0);

    const res = await postDeletion(app, owner.cookie, await confirmed(orgId));

    expect(res.status).toBe(204);
    for (const [column, value] of [["referenceId", orgId], ["userId", owner.userId], ["userId", orgMember.userId]] as const) {
      expect(await oauthRows(column, value), `${column} ${value}`).toEqual({ consent: 0, refresh: 0, access: 0 });
    }
    expect((await rowCounts(app, orgId, orgMember.userId)).user).toBe(1);
    expect(await app.basePrisma.mcpConnection.count({ where: { orgId } })).toBe(0);
    expect(await app.basePrisma.mcpConnection.count({ where: { userId: owner.userId } })).toBe(0);
    expect(await app.basePrisma.mcpAudit.count({ where: { orgId } })).toBe(0);
    // L'org et le compte d'à côté gardent leurs jetons.
    expect((await oauthRows("referenceId", survivorOrgId)).consent).toBeGreaterThan(0);
    expect(await app.basePrisma.mcpConnection.count({ where: { orgId: survivorOrgId, clientId: survivorToken.client.client_id } })).toBe(1);
  });

  it("05 IN-08 : la suppression du compte retire son identifiant des journaux MCP des autres orgs ; les lignes restent, celles des autres membres gardent le leur", async () => {
    const { owner, orgId } = await readyOwner("del-mcp-audit");
    await addMember(app, survivor.cookie, survivorOrgId, owner.userId, "member");
    const ownerRow = await app.basePrisma.mcpAudit.create({
      data: { orgId: survivorOrgId, userId: owner.userId, tool: "list_projects", outcome: "OK" },
    });
    const survivorRow = await app.basePrisma.mcpAudit.create({
      data: { orgId: survivorOrgId, userId: survivor.userId, tool: "list_contacts", outcome: "OK" },
    });

    const res = await postDeletion(app, owner.cookie, await confirmed(orgId));

    expect(res.status).toBe(204);
    const kept = await app.basePrisma.mcpAudit.findUniqueOrThrow({ where: { id: ownerRow.id } });
    expect(kept.userId).toBeNull();
    expect(kept.orgId).toBe(survivorOrgId);
    expect(kept.tool).toBe("list_projects");
    expect(kept.outcome).toBe("OK");
    expect(kept.createdAt).toEqual(ownerRow.createdAt);
    const untouched = await app.basePrisma.mcpAudit.findUniqueOrThrow({ where: { id: survivorRow.id } });
    expect(untouched.userId).toBe(survivor.userId);
  });

  it("un échec de purge du stockage ou d'envoi d'email répond 204 quand même et se journalise sans clé ni adresse", async () => {
    const { owner, orgId } = await readyOwner("del-failures");
    const member = await signUpVerified(app, "del-failing-member");
    await addMember(app, owner.cookie, orgId, member.userId, "member");
    const fixture = await seedRichOrg(app, orgId, putObject);
    app.fakeMailer.reset();
    app.fakeMailer.failNext = true;
    const logged: string[] = [];
    const errorSpy = vi.spyOn(Logger.prototype, "error").mockImplementation((message: unknown) => {
      logged.push(String(message));
    });
    const removeSpy = vi
      .spyOn(storage, "removeObjectKeys")
      .mockRejectedValue(Object.assign(new Error(`secret ${fixture.signedPdfKey}`), { code: "AccessDenied" }));

    const res = await postDeletion(app, owner.cookie, await confirmed(orgId));

    removeSpy.mockRestore();
    errorSpy.mockRestore();
    expect(res.status).toBe(204);
    expect(await rowCounts(app, orgId, owner.userId)).toEqual(NO_ROWS);
    await vi.waitFor(() => expect(logged.some((line) => line.includes("Email d'accès supprimé non envoyé"))).toBe(true));
    const purgeLine = logged.find((line) => line.includes("non purgé(s)"));
    expect(purgeLine).toMatch(/\d+ objet\(s\) non purgé\(s\)/);
    for (const line of logged) {
      expect(line).not.toContain(orgId);
      expect(line).not.toContain(fixture.signedPdfKey);
      expect(line).not.toContain(member.email);
    }
  });

  it("un payment_intent.succeeded reçu après la suppression répond 200 sans erreur", async () => {
    const { owner, orgId } = await readyOwner("del-stripe");
    await seedRichOrg(app, orgId, putObject);
    const payload = JSON.stringify({
      id: `evt_after_deletion_${Date.now()}`,
      type: "payment_intent.succeeded",
      data: { object: { id: `pi_${orgId}`, object: "payment_intent", status: "succeeded", metadata: { orgId } } },
    });
    const header = new Stripe("sk_test_not_for_prod").webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
    expect((await postDeletion(app, owner.cookie, await confirmed(orgId))).status).toBe(204);

    const res = await fetch(`${app.baseUrl}${WEBHOOK}`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": header },
      body: payload,
    });

    expect(res.status).toBe(200);
  });

  it("des CGU en attente ne bloquent pas la suppression : pas de 403 TERMS_PENDING", async () => {
    const { owner, orgId } = await readyOwner("del-terms");
    const body = await confirmed(orgId);
    process.env.LEGAL_TERMS_VERSION = NEW_TERMS_VERSION;
    try {
      const blocked = await fetch(`${app.baseUrl}${CONTACTS}`, { headers: { cookie: owner.cookie } });
      expect(blocked.status).toBe(403);
      expect(((await blocked.json()) as { code?: string }).code).toBe("TERMS_PENDING");

      const res = await postDeletion(app, owner.cookie, body);

      expect(res.status).toBe(204);
    } finally {
      if (savedTermsVersion === undefined) delete process.env.LEGAL_TERMS_VERSION;
      else process.env.LEGAL_TERMS_VERSION = savedTermsVersion;
    }
    expect(await rowCounts(app, orgId, owner.userId)).toEqual(NO_ROWS);
  });

  it("les jobs d'export (mensuel, nettoyage, récupération) ne recréent rien pour une org supprimée et ne plantent pas", async () => {
    const { owner, orgId } = await readyOwner("del-jobs");
    await app.basePrisma.organization.update({ where: { id: orgId }, data: { invoiceExportEnabled: true } });
    expect((await postDeletion(app, owner.cookie, await confirmed(orgId))).status).toBe(204);
    const invoiceExports = await invoiceExportService();
    const maintenance = await maintenanceJob();

    await expect(invoiceExports.processDue(new Date())).resolves.toEqual(expect.any(Number));
    await expect(invoiceExports.insertPending(orgId, "2026-10")).resolves.toBeNull();
    await expect(maintenance.cleanupExpired(new Date())).resolves.toEqual(expect.any(Number));
    await expect(maintenance.recoverInterrupted()).resolves.toEqual(expect.any(Number));

    expect(await rowCounts(app, orgId, owner.userId)).toEqual(NO_ROWS);
  });

  it("insertPending sur une org supprimée pendant l'insertion renvoie null au lieu de lever (violation de clé étrangère)", async () => {
    const { orgId } = await readyOwner("del-race");
    const invoiceExports = await invoiceExportService();
    const { default: pg } = await import("pg");
    const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await holder.connect();
    try {
      await holder.query("BEGIN");
      await holder.query(`SELECT "id" FROM "organization" WHERE "id" = $1 FOR UPDATE`, [orgId]);
      const pending = invoiceExports.insertPending(orgId, "2026-10");
      await new Promise((resolve) => setTimeout(resolve, 300));
      await holder.query(`DELETE FROM "organization" WHERE "id" = $1`, [orgId]);
      await holder.query("COMMIT");

      await expect(pending).resolves.toBeNull();
    } finally {
      await holder.end();
    }
  });

  it("l'autre org riche, son compte et sa session restent intacts après toutes ces suppressions", async () => {
    const rows = await rowCounts(app, survivorOrgId, survivor.userId);

    expect(rows.organization).toBe(1);
    expect(rows.member).toBe(1);
    expect(rows.contact).toBe(1);
    expect(rows.invoice).toBe(2);
    expect(rows.invoiceLine).toBe(2);
    expect(rows.payment).toBe(1);
    expect(rows.user).toBe(1);
    expect(rows.session).toBeGreaterThan(0);
    expect((await fetch(`${app.baseUrl}${CONTACTS}`, { headers: { cookie: survivor.cookie } })).status).toBe(200);
  });
});
