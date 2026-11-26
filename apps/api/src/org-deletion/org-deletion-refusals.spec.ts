import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACCOUNT_ERROR_CODE } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { addMember, setActive, signup, TEST_PASSWORD, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { codeOf, downloadFreshExport, orgIdOf, postDeletion, rowCounts, type DeletionBody } from "./deletion-fixtures";

// Refus de la suppression d'organisation (RGPD-02, D-16, D-17, T-04-71, T-04-72) : Postgres réel, un seul boot.
// Chaque refus laisse l'org, ses données et le compte en place. Les cas qui changent l'état de l'org
// remettent l'état de départ (export prêt, un seul owner) avant de rendre la main.

const BOOT_TIMEOUT_MS = 180_000;
const AGENCY = "agence";
const MS_PER_HOUR = 3_600_000;
const MS_PER_MINUTE = 60_000;
const STALE_AGE_MS = 20 * MS_PER_MINUTE;
const FRESH_AGE_MS = MS_PER_MINUTE;
// Génération (15 min) + grâce (5 s) + email (30 s) + 1 s : encore dans la marge de péremption partagée.
const MAIL_PHASE_AGE_MS = 15 * MS_PER_MINUTE + 36_000;
const EXPORT_TTL_MS = 7 * 24 * MS_PER_HOUR;

describe("e2e refus de suppression d'organisation (RGPD-02 — real PG)", () => {
  let app: TestApp;
  let owner: SignedUp;
  let orgId: string;

  const valid = (): DeletionBody => ({ password: TEST_PASSWORD, orgName: AGENCY, keepInvoices: true });
  const expectIntact = async (members = 1): Promise<void> => {
    const rows = await rowCounts(app, orgId, owner.userId);
    expect(rows.organization).toBe(1);
    expect(rows.member).toBe(members);
    expect(rows.contact).toBe(1);
    expect(rows.user).toBe(1);
    expect(rows.session).toBeGreaterThan(0);
  };
  const refuse = async (body: unknown, status: number, code?: string, members = 1): Promise<void> => {
    const res = await postDeletion(app, owner.cookie, body);
    expect(res.status).toBe(status);
    if (code !== undefined) expect(await codeOf(res)).toBe(code);
    await expectIntact(members);
  };
  const exportRow = (data: {
    status?: "PENDING" | "RUNNING" | "DONE" | "FAILED";
    kind?: "RGPD" | "INVOICES";
    period?: string;
    createdAt?: Date;
    startedAt?: Date;
    expiresAt?: Date | null;
    downloadedAt?: Date | null;
  }) =>
    app.basePrisma.orgExport.create({
      data: { orgId, kind: data.kind ?? "RGPD", status: data.status ?? "DONE", ...data },
    });
  const clearExports = async (): Promise<void> => {
    await app.basePrisma.orgExport.deleteMany({ where: { orgId } });
  };
  const readyExport = (createdAt: Date = new Date()) =>
    exportRow({ createdAt, expiresAt: new Date(Date.now() + EXPORT_TTL_MS), downloadedAt: new Date() });

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true });
    owner = await signup(app, "refusal-owner");
    orgId = await orgIdOf(app, owner.userId);
    await app.basePrisma.organization.update({ where: { id: orgId }, data: { name: AGENCY } });
    await app.basePrisma.contact.create({ data: { orgId, name: "Client", email: "client@example.com" } });
    await downloadFreshExport(app, owner.cookie);
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
  });

  it("un mot de passe faux répond 403 INVALID_PASSWORD", async () => {
    await refuse({ ...valid(), password: "Wr0ng-Password!" }, 403, ACCOUNT_ERROR_CODE.INVALID_PASSWORD);
  });

  it("un nom d'une autre casse, ou avec une espace finale, répond 400 ORG_NAME_MISMATCH", async () => {
    await refuse({ ...valid(), orgName: "Agence" }, 400, ACCOUNT_ERROR_CODE.ORG_NAME_MISMATCH);
    await refuse({ ...valid(), orgName: `${AGENCY} ` }, 400, ACCOUNT_ERROR_CODE.ORG_NAME_MISMATCH);
    await refuse({ ...valid(), orgName: "" }, 400, ACCOUNT_ERROR_CODE.ORG_NAME_MISMATCH);
  });

  it("keepInvoices faux ou absent répond 400 KEEP_INVOICES_REQUIRED", async () => {
    await refuse({ ...valid(), keepInvoices: false }, 400, ACCOUNT_ERROR_CODE.KEEP_INVOICES_REQUIRED);
    await refuse({ password: TEST_PASSWORD, orgName: AGENCY }, 400, ACCOUNT_ERROR_CODE.KEEP_INVOICES_REQUIRED);
  });

  it("I18N-01 : le même refus répond en anglais avec Accept-Language en, même statut et même code, en français sans langue", async () => {
    const refusalWith = async (body: unknown, headers: Record<string, string>) => {
      const res = await fetch(`${app.baseUrl}/api/orgs/me/deletion`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: owner.cookie, ...headers },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as { code?: string; message?: string; i18nKey?: string } };
    };

    const wrongName = { ...valid(), orgName: "Agence" };
    const english = await refusalWith(wrongName, { "accept-language": "en" });
    expect(english.status).toBe(400);
    expect(english.body.code).toBe(ACCOUNT_ERROR_CODE.ORG_NAME_MISMATCH);
    expect(english.body.message).toBe("The name you entered does not match the name of the organisation.");
    expect(english.body).not.toHaveProperty("i18nKey");

    const french = await refusalWith(wrongName, {});
    expect(french.status).toBe(400);
    expect(french.body.code).toBe(ACCOUNT_ERROR_CODE.ORG_NAME_MISMATCH);
    expect(french.body.message).toBe("Le nom saisi ne correspond pas au nom de l'organisation.");

    const password = await refusalWith({ ...valid(), password: "Wr0ng-Password!" }, { "accept-language": "en-GB" });
    expect(password.status).toBe(403);
    expect(password.body.code).toBe(ACCOUNT_ERROR_CODE.INVALID_PASSWORD);
    expect(password.body.message).toBe("Incorrect password.");
    await expectIntact();
  });

  it("un corps vide, sans corps ou de mauvais type répond 400", async () => {
    await refuse({}, 400);
    await refuse(undefined, 400);
    await refuse({ ...valid(), password: 12345 }, 400);
    await refuse({ ...valid(), keepInvoices: "yes" }, 400);
    await refuse({ ...valid(), orgName: 42 }, 400);
  });

  it("sans export, avec un export non téléchargé, expiré ou créé il y a 25 h : 409 EXPORT_NOT_DOWNLOADED", async () => {
    const expired = new Date(Date.now() - MS_PER_MINUTE);
    const variants: (() => Promise<unknown>)[] = [
      async () => undefined,
      () => exportRow({ expiresAt: new Date(Date.now() + EXPORT_TTL_MS), downloadedAt: null }),
      () => exportRow({ expiresAt: expired, downloadedAt: new Date() }),
      () => readyExport(new Date(Date.now() - 25 * MS_PER_HOUR)),
      () => exportRow({ status: "FAILED", expiresAt: new Date(Date.now() + EXPORT_TTL_MS), downloadedAt: new Date() }),
    ];
    try {
      for (const seed of variants) {
        await clearExports();
        await seed();
        await refuse(valid(), 409, ACCOUNT_ERROR_CODE.EXPORT_NOT_DOWNLOADED);
      }
    } finally {
      await clearExports();
      await readyExport();
    }
  });

  it("un export RGPD ou mensuel PENDING ou RUNNING, récent, répond 409 EXPORT_IN_PROGRESS", async () => {
    const recent = new Date(Date.now() - FRESH_AGE_MS);
    const active: Parameters<typeof exportRow>[0][] = [
      { status: "PENDING", createdAt: recent },
      { status: "RUNNING", createdAt: recent, startedAt: recent },
      { status: "RUNNING", kind: "INVOICES", period: "2026-10", startedAt: recent },
      { status: "PENDING", kind: "INVOICES", period: "2026-09", createdAt: recent },
    ];
    try {
      for (const variant of active) {
        await clearExports();
        await readyExport();
        await exportRow(variant);
        await refuse(valid(), 409, ACCOUNT_ERROR_CODE.EXPORT_IN_PROGRESS);
      }
    } finally {
      await clearExports();
      await readyExport();
    }
  });

  it("un second owner ajouté en SQL répond 409 ORG_HAS_OTHER_OWNERS", async () => {
    const other = await signup(app, "refusal-co-owner");
    const memberId = randomUUID();
    await app.basePrisma.$executeRaw`
      INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt")
      VALUES (${memberId}, ${orgId}, ${other.userId}, 'owner', now())`;
    try {
      await refuse(valid(), 409, ACCOUNT_ERROR_CODE.ORG_HAS_OTHER_OWNERS, 2);
    } finally {
      await app.basePrisma.$executeRaw`DELETE FROM "member" WHERE "id" = ${memberId}`;
    }
  });

  it("un owner qui possède aussi une autre org répond 409 USER_OWNS_OTHER_ORG", async () => {
    const created = await fetch(`${app.baseUrl}/api/auth/organization/create`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ name: "Seconde agence", slug: `seconde-${Date.now()}`, keepCurrentActiveOrganization: true }),
    });
    expect(created.status).toBe(200);
    const secondOrgId = ((await created.json()) as { id: string }).id;
    try {
      await refuse(valid(), 409, ACCOUNT_ERROR_CODE.USER_OWNS_OTHER_ORG);
    } finally {
      await app.basePrisma.$executeRaw`DELETE FROM "organization" WHERE "id" = ${secondOrgId}`;
    }
  });

  it("un membre non owner répond 403 et rien n'est supprimé", async () => {
    const member = await signup(app, "refusal-member");
    await addMember(app, owner.cookie, orgId, member.userId, "member");
    await setActive(app, member.cookie, orgId);

    const res = await postDeletion(app, member.cookie, valid());

    try {
      expect(res.status).toBe(403);
      await expectIntact(2);
      expect((await rowCounts(app, orgId, member.userId)).user).toBe(1);
    } finally {
      await app.basePrisma.$executeRaw`DELETE FROM "member" WHERE "userId" = ${member.userId} AND "organizationId" = ${orgId}`;
    }
  });

  it("sans session, la route répond 401", async () => {
    const res = await fetch(`${app.baseUrl}/api/orgs/me/deletion`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(valid()),
    });

    expect(res.status).toBe(401);
    await expectIntact();
  });

  it("W9-30 : un export actif depuis timeout + grâce + envoi d'email répond encore 409 EXPORT_IN_PROGRESS", async () => {
    const startedAt = new Date(Date.now() - MAIL_PHASE_AGE_MS);
    try {
      await clearExports();
      await readyExport();
      await exportRow({ status: "RUNNING", kind: "INVOICES", period: "2026-08", createdAt: startedAt, startedAt });
      await refuse(valid(), 409, ACCOUNT_ERROR_CODE.EXPORT_IN_PROGRESS);
    } finally {
      await clearExports();
      await readyExport();
    }
  });

  it("un export actif périmé (plus vieux que le timeout de génération) ne bloque plus la suppression", async () => {
    await clearExports();
    await readyExport();
    await exportRow({ status: "RUNNING", startedAt: new Date(Date.now() - STALE_AGE_MS), createdAt: new Date(Date.now() - STALE_AGE_MS) });
    await exportRow({
      status: "PENDING",
      kind: "INVOICES",
      period: "2026-09",
      createdAt: new Date(Date.now() - STALE_AGE_MS),
    });

    const res = await postDeletion(app, owner.cookie, valid());

    expect(res.status).toBe(204);
    const rows = await rowCounts(app, orgId, owner.userId);
    expect(rows.organization).toBe(0);
    expect(rows.user).toBe(0);
  });
});
