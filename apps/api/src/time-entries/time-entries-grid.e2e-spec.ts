import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TIME_ENTRY_ERRORS, type TimeEntryViewDto } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import {
  addMember,
  setActive,
  seedProject,
  signup,
  type SignedUp,
  type TestApp,
} from "../test-helpers/time-fixtures";

// e2e API de la grille hebdomadaire (TIME-05, D-08, D-10..D-14) — Postgres RÉEL, sessions RÉELLES
// owner / member / viewer, AUCUN mock. Chaque 403 est suivi d'une relecture DB : la ligne est intacte.

const CREATE_ORG = "/api/auth/organization/create";
const ROLE_ENDPOINT = "/api/auth/organization/get-active-member-role";

const WEEK_FROM = "2026-10-12";
const WEEK_TO = "2026-10-18";
const IN_WINDOW_A = "2026-10-13";
const IN_WINDOW_B = "2026-10-15";
const OUT_OF_WINDOW = "2026-10-25";

const MINUTES = 60;

describe("e2e time-entries grille (D-08, D-10..D-14 — real Postgres, real sessions)", () => {
  let app: TestApp;
  let orgId: string;
  let projectId: string;
  let owner: SignedUp;
  let member: SignedUp;
  let viewer: SignedUp;

  const api = (path: string) => `${app.baseUrl}/api/time-entries${path}`;

  function call(cookie: string, method: string, path: string, body?: unknown): Promise<Response> {
    return fetch(api(path), {
      method,
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function create(
    cookie: string,
    date: string,
    extra: Record<string, unknown> = {},
  ): Promise<TimeEntryViewDto> {
    const res = await call(cookie, "POST", "", {
      projectId,
      date,
      durationMinutes: MINUTES,
      description: "Saisie",
      ...extra,
    });
    expect(res.status).toBe(201);
    return (await res.json()) as TimeEntryViewDto;
  }

  async function row(id: string) {
    return app.forOrg(orgId).timeEntry.findFirst({ where: { id } });
  }

  async function expectUnchanged(id: string, status: string, duration: number): Promise<void> {
    const found = await row(id);
    expect(found?.status).toBe(status);
    expect(found?.durationMinutes).toBe(duration);
  }

  beforeAll(async () => {
    app = await bootTestApp();

    owner = await signup(app, "grid-owner");
    const createRes = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ name: "GridOrg", slug: `grid-org-${Date.now()}` }),
    });
    expect([200, 201]).toContain(createRes.status);
    orgId = ((await createRes.json()) as { id: string }).id;
    await setActive(app, owner.cookie, orgId);
    projectId = await seedProject(app, owner.cookie);

    member = await signup(app, "grid-member");
    await addMember(app, owner.cookie, orgId, member.userId, "member");
    await setActive(app, member.cookie, orgId);

    viewer = await signup(app, "grid-viewer");
    await addMember(app, owner.cookie, orgId, viewer.userId, "viewer");
    await setActive(app, viewer.cookie, orgId);
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("rôle actif (base de la détection owner côté UI)", () => {
    it("get-active-member-role : owner -> {role:'owner'}, member -> {role:'member'}", async () => {
      const ownerRes = await fetch(`${app.baseUrl}${ROLE_ENDPOINT}`, { headers: { cookie: owner.cookie } });
      expect(ownerRes.status).toBe(200);
      expect(((await ownerRes.json()) as { role: string }).role).toBe("owner");

      const memberRes = await fetch(`${app.baseUrl}${ROLE_ENDPOINT}`, { headers: { cookie: member.cookie } });
      expect(memberRes.status).toBe(200);
      expect(((await memberRes.json()) as { role: string }).role).toBe("member");
    });
  });

  describe("lecture par utilisateur (D-10 / D-11)", () => {
    it("member sans userId : uniquement ses saisies, enrichies, sans costRate", async () => {
      const ownerEntry = await create(owner.cookie, IN_WINDOW_A);
      const memberEntry = await create(member.cookie, IN_WINDOW_A);

      const res = await call(member.cookie, "GET", "");
      expect(res.status).toBe(200);
      const body = (await res.json()) as TimeEntryViewDto[];
      const ids = body.map((e) => e.id);
      expect(ids).toContain(memberEntry.id);
      expect(ids).not.toContain(ownerEntry.id);
      expect(body.every((e) => e.userId === member.userId)).toBe(true);
      for (const entry of body) {
        expect(entry.projectTitle).toBeTruthy();
        expect("invoicedAt" in entry).toBe(true);
        expect("costRate" in entry).toBe(false);
        expect(entry.userEmail).toBe(member.email);
      }
    });

    it("member avec ?userId=<owner> -> 403 OWNER_ONLY_READ", async () => {
      const res = await call(member.cookie, "GET", `?userId=${owner.userId}`);
      expect(res.status).toBe(403);
      expect(((await res.json()) as { message: string }).message).toBe(TIME_ENTRY_ERRORS.OWNER_ONLY_READ);
    });

    it("owner avec ?userId=<member> -> 200 avec les saisies du member", async () => {
      const memberEntry = await create(member.cookie, IN_WINDOW_B);
      const res = await call(owner.cookie, "GET", `?userId=${member.userId}`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as TimeEntryViewDto[];
      expect(body.map((e) => e.id)).toContain(memberEntry.id);
      expect(body.every((e) => e.userId === member.userId)).toBe(true);
      expect(body.some((e) => "costRate" in e)).toBe(false);
    });

    it("fenêtre from/to : filtre les dates, inversée -> 400, status inconnu -> 400", async () => {
      const inside = await create(member.cookie, IN_WINDOW_B);
      const outside = await create(member.cookie, OUT_OF_WINDOW);

      const res = await call(member.cookie, "GET", `?from=${WEEK_FROM}&to=${WEEK_TO}`);
      expect(res.status).toBe(200);
      const ids = ((await res.json()) as TimeEntryViewDto[]).map((e) => e.id);
      expect(ids).toContain(inside.id);
      expect(ids).not.toContain(outside.id);

      expect((await call(member.cookie, "GET", `?from=${WEEK_TO}&to=${WEEK_FROM}`)).status).toBe(400);
      expect((await call(member.cookie, "GET", "?status=BOGUS")).status).toBe(400);
    });
  });

  describe("garde auteur et statut (D-11 / D-12)", () => {
    it("member PATCH / DELETE / submit sur la saisie DRAFT de l'owner -> 403, ligne intacte", async () => {
      const entry = await create(owner.cookie, IN_WINDOW_A);

      const patch = await call(member.cookie, "PATCH", `/${entry.id}`, { durationMinutes: 5 });
      expect(patch.status).toBe(403);
      await expectUnchanged(entry.id, "DRAFT", MINUTES);

      const del = await call(member.cookie, "DELETE", `/${entry.id}`);
      expect(del.status).toBe(403);
      expect(await row(entry.id)).not.toBeNull();

      const submit = await call(member.cookie, "PATCH", `/${entry.id}/submit`);
      expect(submit.status).toBe(403);
      await expectUnchanged(entry.id, "DRAFT", MINUTES);
    });

    it("owner PATCH sur la saisie DRAFT du member -> 403 (A4 : garde auteur stricte)", async () => {
      const entry = await create(member.cookie, IN_WINDOW_A);
      const res = await call(owner.cookie, "PATCH", `/${entry.id}`, { durationMinutes: 5 });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { message: string }).message).toBe(TIME_ENTRY_ERRORS.NOT_AUTHOR);
      await expectUnchanged(entry.id, "DRAFT", MINUTES);
    });

    it("member PATCH sur ses saisies SUBMITTED / APPROVED / facturée -> 403, ligne intacte", async () => {
      const submitted = await create(member.cookie, IN_WINDOW_A);
      expect((await call(member.cookie, "PATCH", `/${submitted.id}/submit`)).status).toBe(200);
      const resSubmitted = await call(member.cookie, "PATCH", `/${submitted.id}`, { durationMinutes: 5 });
      expect(resSubmitted.status).toBe(403);
      expect(((await resSubmitted.json()) as { message: string }).message).toBe(
        TIME_ENTRY_ERRORS.LOCKED_STATUS,
      );
      await expectUnchanged(submitted.id, "SUBMITTED", MINUTES);

      const approved = await create(member.cookie, IN_WINDOW_A);
      await call(member.cookie, "PATCH", `/${approved.id}/submit`);
      expect((await call(owner.cookie, "PATCH", `/${approved.id}/approve`)).status).toBe(200);
      expect((await call(member.cookie, "PATCH", `/${approved.id}`, { durationMinutes: 5 })).status).toBe(403);
      await expectUnchanged(approved.id, "APPROVED", MINUTES);

      const invoiced = await create(member.cookie, IN_WINDOW_A);
      await app.basePrisma.timeEntry.update({ where: { id: invoiced.id }, data: { invoicedAt: new Date() } });
      const resInvoiced = await call(member.cookie, "PATCH", `/${invoiced.id}`, { durationMinutes: 5 });
      expect(resInvoiced.status).toBe(403);
      expect(((await resInvoiced.json()) as { message: string }).message).toBe(TIME_ENTRY_ERRORS.INVOICED);
      await expectUnchanged(invoiced.id, "DRAFT", MINUTES);
    });

    it("member PATCH sur sa saisie REJECTED -> 200, repasse DRAFT, approvedById effacé", async () => {
      const entry = await create(member.cookie, IN_WINDOW_A);
      await call(member.cookie, "PATCH", `/${entry.id}/submit`);
      expect((await call(owner.cookie, "PATCH", `/${entry.id}/reject`)).status).toBe(200);

      const res = await call(member.cookie, "PATCH", `/${entry.id}`, { durationMinutes: 90 });
      expect(res.status).toBe(200);
      const body = (await res.json()) as TimeEntryViewDto;
      expect(body.status).toBe("DRAFT");
      expect(body.approvedById).toBeNull();
      expect(body.durationMinutes).toBe(90);
    });
  });

  describe("description facultative (D-08)", () => {
    it("POST sans description -> 201 description null ; PATCH {description:null} -> 200 null", async () => {
      const res = await call(member.cookie, "POST", "", { projectId, date: IN_WINDOW_A, durationMinutes: MINUTES });
      expect(res.status).toBe(201);
      const created = (await res.json()) as TimeEntryViewDto;
      expect(created.description).toBeNull();

      const withText = await create(member.cookie, IN_WINDOW_A, { description: "Texte" });
      const cleared = await call(member.cookie, "PATCH", `/${withText.id}`, { description: null });
      expect(cleared.status).toBe(200);
      expect(((await cleared.json()) as TimeEntryViewDto).description).toBeNull();
    });
  });

  describe("submit-week (D-13)", () => {
    it("soumet uniquement les DRAFT de l'appelant dans la fenêtre", async () => {
      // Fenêtre isolée pour compter exactement.
      const from = "2026-11-02";
      const to = "2026-11-08";
      const mine1 = await create(member.cookie, "2026-11-03");
      const mine2 = await create(member.cookie, "2026-11-05");
      const mineOutside = await create(member.cookie, "2026-11-20");
      const theirs = await create(owner.cookie, "2026-11-03");
      const rejected = await create(member.cookie, "2026-11-04");
      await call(member.cookie, "PATCH", `/${rejected.id}/submit`);
      await call(owner.cookie, "PATCH", `/${rejected.id}/reject`);

      const res = await call(member.cookie, "POST", "/submit-week", { from, to });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ submitted: 2 });

      expect((await row(mine1.id))?.status).toBe("SUBMITTED");
      expect((await row(mine2.id))?.status).toBe("SUBMITTED");
      expect((await row(mineOutside.id))?.status).toBe("DRAFT");
      expect((await row(theirs.id))?.status).toBe("DRAFT");
      expect((await row(rejected.id))?.status).toBe("REJECTED");
    });

    it("fenêtre invalide -> 400", async () => {
      const res = await call(member.cookie, "POST", "/submit-week", { from: WEEK_TO, to: WEEK_FROM });
      expect(res.status).toBe(400);
    });

    it("viewer -> 403", async () => {
      const entry = await create(owner.cookie, "2026-12-01");
      const res = await call(viewer.cookie, "POST", "/submit-week", { from: "2026-11-30", to: "2026-12-06" });
      expect(res.status).toBe(403);
      expect((await row(entry.id))?.status).toBe("DRAFT");
    });
  });

  describe("lectures owner-only (D-14)", () => {
    it("approvals : member -> 403 ; owner -> SUBMITTED de member et owner avec userName/userEmail", async () => {
      const memberEntry = await create(member.cookie, IN_WINDOW_A);
      const ownerEntry = await create(owner.cookie, IN_WINDOW_A);
      await call(member.cookie, "PATCH", `/${memberEntry.id}/submit`);
      await call(owner.cookie, "PATCH", `/${ownerEntry.id}/submit`);

      expect((await call(member.cookie, "GET", "/approvals")).status).toBe(403);

      const res = await call(owner.cookie, "GET", "/approvals");
      expect(res.status).toBe(200);
      const body = (await res.json()) as TimeEntryViewDto[];
      expect(body.every((e) => e.status === "SUBMITTED")).toBe(true);
      const byId = new Map(body.map((e) => [e.id, e]));
      expect(byId.get(memberEntry.id)?.userEmail).toBe(member.email);
      expect(byId.get(memberEntry.id)?.userName).toBe("grid-member");
      expect(byId.get(ownerEntry.id)?.userEmail).toBe(owner.email);
      expect(body.some((e) => "costRate" in e)).toBe(false);
    });

    it("members : member -> 403 ; owner -> owner + member, uniquement {userId,name,email}", async () => {
      expect((await call(member.cookie, "GET", "/members")).status).toBe(403);

      const res = await call(owner.cookie, "GET", "/members");
      expect(res.status).toBe(200);
      const body = (await res.json()) as Array<Record<string, unknown>>;
      const ids = body.map((m) => m.userId);
      expect(ids).toContain(owner.userId);
      expect(ids).toContain(member.userId);
      for (const m of body) {
        expect(Object.keys(m).sort()).toEqual(["email", "name", "userId"]);
      }
    });
  });

  describe("invoiceStatus (D-14 : statut de la facture liée, isolé par org)", () => {
    const STATUS_DATE = "2027-02-02";

    async function viewOf(id: string): Promise<TimeEntryViewDto | undefined> {
      const res = await call(owner.cookie, "GET", `?from=${STATUS_DATE}&to=${STATUS_DATE}`);
      expect(res.status).toBe(200);
      return ((await res.json()) as TimeEntryViewDto[]).find((e) => e.id === id);
    }

    async function seedInvoice(targetOrgId: string, status: "DRAFT" | "ISSUED" | "PAID"): Promise<string> {
      const invoice = await app.basePrisma.invoice.create({
        data: { orgId: targetOrgId, projectId: targetOrgId === orgId ? projectId : null, status },
      });
      return invoice.id;
    }

    it("saisie sans facture -> invoiceStatus null", async () => {
      const entry = await create(owner.cookie, STATUS_DATE);
      expect((await viewOf(entry.id))?.invoiceStatus).toBeNull();
    });

    it("facture DRAFT -> DRAFT, puis ISSUED à l'émission, puis PAID", async () => {
      const entry = await create(owner.cookie, STATUS_DATE);
      const invoiceId = await seedInvoice(orgId, "DRAFT");
      await app.basePrisma.timeEntry.update({
        where: { id: entry.id },
        data: { invoiceId, invoicedAt: new Date() },
      });
      expect((await viewOf(entry.id))?.invoiceStatus).toBe("DRAFT");

      await app.basePrisma.invoice.update({ where: { id: invoiceId }, data: { status: "ISSUED" } });
      const issued = await viewOf(entry.id);
      expect(issued?.invoiceStatus).toBe("ISSUED");
      expect(issued?.invoicedAt).not.toBeNull();

      await app.basePrisma.invoice.update({ where: { id: invoiceId }, data: { status: "PAID" } });
      expect((await viewOf(entry.id))?.invoiceStatus).toBe("PAID");
    });

    it("invoiceId pointant une facture d'une AUTRE org (seed forcé) -> null", async () => {
      const otherOrg = await app.basePrisma.organization.create({
        data: { id: `grid-other-${Date.now()}`, name: "OtherOrg", slug: `grid-other-${Date.now()}` },
      });
      const foreignInvoiceId = await seedInvoice(otherOrg.id, "ISSUED");
      const entry = await create(owner.cookie, STATUS_DATE);
      await app.basePrisma.timeEntry.update({
        where: { id: entry.id },
        data: { invoiceId: foreignInvoiceId, invoicedAt: new Date() },
      });
      expect((await viewOf(entry.id))?.invoiceStatus).toBeNull();
    });
  });
});
