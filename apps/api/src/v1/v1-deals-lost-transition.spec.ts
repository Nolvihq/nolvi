import { describe, expect, it, vi } from "vitest";

// SECURITY-REVIEW L4 : PATCH status LOST ne crée le ProposalOutcome que sur la TRANSITION vers LOST. Un deal déjà LOST
// qui reçoit encore status LOST n'appelle pas recordLostForDeal une seconde fois. Test unitaire sans Docker.

vi.mock("../rbac/member-role", () => ({ getMemberRole: vi.fn(async () => "member") }));
// Better Auth ouvre un pool Postgres et lit l'environnement à l'import : inutile ici.
vi.mock("@nolvi/auth", () => ({ auth: {} }));
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
});

import { V1DealsController } from "./v1-deals.controller";

const ORG = "org-1";
const USER = "user-1";
const ID = "11111111-1111-4111-8111-111111111111";

function build(currentStatus: string) {
  const crm = {
    getDeal: vi.fn(async () => ({ id: ID, status: currentStatus })),
    updateDeal: vi.fn(async (_org: string, _id: string, patch: { status?: string }) => ({ id: ID, status: patch.status ?? currentStatus })),
  };
  const outcome = { recordLostForDeal: vi.fn(async () => undefined) };
  const audit = { record: vi.fn(async () => undefined) };
  const Controller = V1DealsController as unknown as new (...a: unknown[]) => {
    update(...a: unknown[]): Promise<unknown>;
  };
  return { controller: new Controller(crm, outcome, audit), crm, outcome };
}

describe("PATCH /api/v1/deals/:id : le résultat LOST n'est enregistré que sur la transition", () => {
  it.each(["LEAD", "WON"])("un deal %s qui passe à LOST enregistre le résultat une fois", async (current) => {
    const { controller, outcome } = build(current);

    await controller.update(ORG, USER, ID, { status: "LOST" }, "key-1");

    expect(outcome.recordLostForDeal).toHaveBeenCalledTimes(1);
    expect(outcome.recordLostForDeal).toHaveBeenCalledWith(ORG, ID, undefined);
  });

  it("un deal déjà LOST qui reçoit encore status LOST n'enregistre rien de plus", async () => {
    const { controller, crm, outcome } = build("LOST");

    await controller.update(ORG, USER, ID, { status: "LOST", title: "Renommé" }, "key-1");

    expect(crm.updateDeal).toHaveBeenCalledTimes(1);
    expect(outcome.recordLostForDeal).not.toHaveBeenCalled();
  });

  it("un autre statut n'enregistre pas de perte", async () => {
    const { controller, outcome } = build("LEAD");

    await controller.update(ORG, USER, ID, { status: "WON" }, "key-1");

    expect(outcome.recordLostForDeal).not.toHaveBeenCalled();
  });
});
