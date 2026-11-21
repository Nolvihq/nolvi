import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import {
  parisMonthRange,
  previousParisMonth,
  type MonthlyExportSettingsDto,
  type OrgExportDto,
  type OrgExportListDto,
} from "@kessel/shared";
import type { MailMessage } from "../mail/mailer.port";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { signUpVerified, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";

// e2e export mensuel des factures (RGPD-04, D-20, D-21) : activation, relance d'un mois passé, archive jointe à
// l'email. Postgres réel, Chromium réel, stockage en mémoire. Un seul boot (`smtp: true` est figé par fichier) ;
// une org par scénario : l'unicité (org, INVOICES, période) et `fakeMailer.sent` sont partagés par le boot.

const BOOT_TIMEOUT_MS = 180_000;
const TEST_TIMEOUT_MS = 120_000;
const EXPORTS = "/api/orgs/me/exports";
const SETTINGS = "/api/orgs/me/invoice-export";
const RERUN = "/api/orgs/me/invoice-exports";
const POLL_INTERVAL_MS = 100;
const POLL_TIMEOUT_MS = 60_000;
const MS_PER_DAY = 86_400_000;
const MONTHLY_MAIL = "invoices-monthly";

interface Scenario {
  owner: SignedUp;
  orgId: string;
  clientId: string;
}
interface IssuedInvoice {
  id: string;
  number: string;
}
type Archive = Record<string, Uint8Array>;

const frenchMonth = (period: string): string =>
  new Intl.DateTimeFormat("fr-FR", { timeZone: "UTC", month: "long", year: "numeric" }).format(
    new Date(`${period}-15T12:00:00Z`),
  );

describe("e2e export mensuel des factures (RGPD-04 — real PG + Chromium, SMTP configuré)", () => {
  let app: TestApp;
  const previousMonth = previousParisMonth(new Date());
  // Milieu du mois précédent de Paris, en UTC : sans ambiguïté de frontière.
  const midPreviousMonth = new Date(parisMonthRange(previousMonth).start.getTime() + 14 * MS_PER_DAY).toISOString();

  const orgIdOf = async (userId: string): Promise<string> => {
    const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
      SELECT "organizationId" FROM "member" WHERE "userId" = ${userId} LIMIT 1`;
    return rows[0].organizationId;
  };
  const newScenario = async (label: string): Promise<Scenario> => {
    const owner = await signUpVerified(app, label);
    const orgId = await orgIdOf(owner.userId);
    await seedIssuableIdentity(app, orgId);
    return { owner, orgId, clientId: await createIssuableClient(app, orgId) };
  };
  // Émet par l'API (PDF réel) puis place `issuedAt` en SQL, en chaîne littérale UTC (colonne `timestamp` sans fuseau).
  const issueInvoice = async (scenario: Scenario, issuedAtUtc?: string): Promise<IssuedInvoice> => {
    const headers = { "content-type": "application/json", cookie: scenario.owner.cookie };
    const created = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        clientOrgId: scenario.clientId,
        dueDate: "2035-01-01T00:00:00.000Z",
        freeLines: [
          { sourceType: "FREE", description: "Prestation", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
        ],
      }),
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const issued = await fetch(`${app.baseUrl}/api/invoices/${id}/issue`, { method: "POST", headers });
    expect(issued.status).toBe(201);
    const { invoiceNumber } = (await issued.json()) as { invoiceNumber: string };
    if (issuedAtUtc) {
      await app.basePrisma.$executeRaw`UPDATE "Invoice" SET "issuedAt" = ${issuedAtUtc}::timestamp WHERE "id" = ${id}`;
    }
    return { id, number: invoiceNumber };
  };
  const monthlyMails = (scenario: Scenario): MailMessage[] =>
    app.fakeMailer.sent.filter((mail) => mail.meta.kind === MONTHLY_MAIL && mail.to === scenario.owner.email);
  const patchSettings = (cookie: string, body: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${SETTINGS}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });
  const postRerun = (cookie: string, body: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${RERUN}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });
  const waitForInvoiceExport = async (cookie: string, exportId: string): Promise<OrgExportDto> => {
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    for (;;) {
      const res = await fetch(`${app.baseUrl}${EXPORTS}`, { headers: { cookie } });
      const found = ((await res.json()) as OrgExportListDto).invoices.find((item) => item.id === exportId);
      if (found && (found.status === "DONE" || found.status === "FAILED")) return found;
      if (Date.now() > deadline) throw new Error(`export ${exportId} non terminé`);
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  };
  const archiveOf = (mail: MailMessage): Archive => {
    const [attachment] = mail.attachments ?? [];
    expect(attachment).toBeDefined();
    return unzipSync(new Uint8Array(attachment.content));
  };

  beforeAll(async () => {
    app = await bootTestApp({ smtp: true });
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
  });

  describe("tracer : relance d'un mois passé jusqu'à l'email avec l'archive jointe", () => {
    it(
      "active l'export mensuel puis relance le mois précédent : email invoices-monthly avec le ZIP des factures du mois",
      async () => {
        const scenario = await newScenario("inv-tracer");
        const inPreviousMonth = await issueInvoice(scenario, midPreviousMonth);
        const inCurrentMonth = await issueInvoice(scenario);

        const enabled = await patchSettings(scenario.owner.cookie, { enabled: true });
        expect(enabled.status).toBe(200);
        expect(((await enabled.json()) as MonthlyExportSettingsDto).enabled).toBe(true);

        const rerun = await postRerun(scenario.owner.cookie, { period: previousMonth });
        expect(rerun.status).toBe(202);
        const created = (await rerun.json()) as OrgExportDto;
        expect(created.kind).toBe("INVOICES");
        expect(created.period).toBe(previousMonth);

        const done = await waitForInvoiceExport(scenario.owner.cookie, created.id);
        expect(done.status).toBe("DONE");
        expect(done.delivery).toBe("ATTACHMENT");
        expect(done.expiresAt).not.toBeNull();

        const [mail] = monthlyMails(scenario);
        expect(monthlyMails(scenario)).toHaveLength(1);
        expect(mail.subject).toBe(`Vos factures de ${frenchMonth(previousMonth)}`);
        expect(mail.attachments).toHaveLength(1);
        expect(mail.attachments?.[0]).toMatchObject({
          filename: `kessel-factures-${previousMonth}.zip`,
          contentType: "application/zip",
        });
        const files = archiveOf(mail);
        expect(Object.keys(files)).toContain(`factures/${inPreviousMonth.number}.pdf`);
        expect(Object.keys(files)).not.toContain(`factures/${inCurrentMonth.number}.pdf`);
        expect(Object.keys(files)).toContain("manifest.json");
        expect(strFromU8(files["manifest.json"])).toContain(previousMonth);
      },
      TEST_TIMEOUT_MS,
    );
  });
});
