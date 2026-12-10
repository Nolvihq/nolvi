import { describe, expect, it, vi } from "vitest";

// MD-03 : les écritures par clé API (POST /time-entries, PATCH /deals/:id) laissent une ligne d'audit, comme l'outil MCP
// log_time. Test unitaire sans Docker : faux services, faux journal d'audit.

vi.mock("../rbac/member-role", () => ({ getMemberRole: vi.fn(async () => "member") }));
// Better Auth ouvre un pool Postgres et lit l'environnement à l'import : inutile ici.
vi.mock("@nolvi/auth", () => ({ auth: {} }));
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
});

import { V1DealsController } from "./v1-deals.controller";
import { V1TimeEntriesController } from "./v1-time-entries.controller";

const ORG = "org-1";
const USER = "user-1";
const KEY_ID = "key-1";
const DEAL_ID = "11111111-1111-4111-8111-111111111111";
const ENTRY = { projectId: DEAL_ID, date: "2026-01-02", durationMinutes: 30, description: "d" };

function fakeAudit(fail = false) {
  return { record: vi.fn(async () => { if (fail) throw new Error("audit en panne"); }) };
}

function timeController(audit: ReturnType<typeof fakeAudit>) {
  const timetrack = { createTimeEntry: vi.fn(async () => ({ id: "entry-1", hourlyRate: "50.00", status: "DRAFT" })) };
  return new (V1TimeEntriesController as unknown as new (...a: unknown[]) => Record<string, (...a: unknown[]) => Promise<unknown>>)(
    {},
    timetrack,
    audit,
  );
}

function dealsController(audit: ReturnType<typeof fakeAudit>) {
  const crm = {
    getDeal: vi.fn(async () => ({ id: DEAL_ID, status: "LEAD" })),
    updateDeal: vi.fn(async () => ({ id: DEAL_ID, status: "LOST" })),
  };
  const outcome = { recordLostForDeal: vi.fn(async () => undefined) };
  const controller = new (V1DealsController as unknown as new (...a: unknown[]) => Record<string, (...a: unknown[]) => Promise<unknown>>)(
    crm,
    outcome,
    audit,
  );
  return { controller, crm, outcome };
}

describe("audit des écritures v1 (MD-03)", () => {
  it("POST /time-entries : une ligne v1.log_time avec la clé, le créateur et la saisie", async () => {
    const audit = fakeAudit();

    await timeController(audit).create(ORG, USER, ENTRY, KEY_ID);

    expect(audit.record).toHaveBeenCalledWith({
      orgId: ORG,
      userId: USER,
      connectionId: null,
      apiKeyId: KEY_ID,
      tool: "v1.log_time",
      outcome: "OK",
      targetId: "entry-1",
    });
  });

  it("PATCH /deals/:id : une ligne v1.patch_deal avec la clé, le créateur et le deal", async () => {
    const audit = fakeAudit();
    const { controller } = dealsController(audit);

    await controller.update(ORG, USER, DEAL_ID, { title: "T" }, KEY_ID);

    expect(audit.record).toHaveBeenCalledWith({
      orgId: ORG,
      userId: USER,
      connectionId: null,
      apiKeyId: KEY_ID,
      tool: "v1.patch_deal",
      outcome: "OK",
      targetId: DEAL_ID,
    });
  });

  it("un journal d'audit en échec ne change pas la réponse de l'écriture déjà faite", async () => {
    const audit = fakeAudit(true);
    const { controller } = dealsController(audit);

    const deal = await controller.update(ORG, USER, DEAL_ID, { title: "T" }, KEY_ID);
    const entry = await timeController(audit).create(ORG, USER, ENTRY, KEY_ID);

    expect(deal).toMatchObject({ success: true });
    expect(entry).toMatchObject({ success: true });
  });

  it("aucune ligne d'audit quand l'écriture est refusée par le rôle", async () => {
    const audit = fakeAudit();

    await expect(timeController(audit).create(ORG, null, ENTRY, KEY_ID)).rejects.toThrow();

    expect(audit.record).not.toHaveBeenCalled();
  });
});
