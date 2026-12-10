import { beforeEach, describe, expect, it, vi } from "vitest";

// sendProposal : garde « lignes à vérifier » (audit 2026-12-10). Base simulée : on prouve seulement
// l'ordre des décisions (404, idempotence, refus 409, envoi).
const db = vi.hoisted(() => ({
  proposal: null as { id: string; status: string } | null,
  pendingLines: 0,
  written: 0,
  tx: {
    proposal: { updateMany: vi.fn() },
    proposalEvent: { create: vi.fn() },
    quoteLine: { count: vi.fn() },
  },
}));

vi.mock("@nolvi/db", () => ({
  basePrisma: {},
  forOrg: () => ({
    proposal: { findUnique: async () => db.proposal },
    $transaction: async (fn: (tx: typeof db.tx) => Promise<unknown>) => fn(db.tx),
  }),
}));

import { DeliveryService } from "./delivery.service";

const service = new DeliveryService({} as never, {} as never, {} as never);

describe("DeliveryService.sendProposal : lignes à vérifier", () => {
  beforeEach(() => {
    db.proposal = { id: "p1", status: "DRAFT" };
    db.pendingLines = 0;
    db.written = 1;
    db.tx.proposal.updateMany.mockReset().mockImplementation(async () => ({ count: db.written }));
    db.tx.proposalEvent.create.mockReset().mockResolvedValue({});
    db.tx.quoteLine.count.mockReset().mockImplementation(async () => db.pendingLines);
  });

  it("refuse l'envoi en 409 tant qu'une ligne est marquée à vérifier", async () => {
    db.pendingLines = 2;

    await expect(service.sendProposal("org", "p1")).rejects.toMatchObject({
      status: 409,
      response: { i18nKey: "domain.proposals.lines_need_review", i18nArgs: { count: 2 }, count: 2 },
    });
    expect(db.tx.proposal.updateMany).not.toHaveBeenCalled();
    expect(db.tx.proposalEvent.create).not.toHaveBeenCalled();
  });

  it("envoie quand aucune ligne n'est à vérifier", async () => {
    const result = await service.sendProposal("org", "p1");

    expect(result.status).toBe("SENT");
    expect(result.token).toEqual(expect.any(String));
    expect(db.tx.quoteLine.count).toHaveBeenCalledWith({ where: { proposalId: "p1", needsReview: true } });
  });

  it("ne contrôle rien sur une proposition déjà envoyée (idempotent)", async () => {
    db.proposal = { id: "p1", status: "SENT" };
    db.pendingLines = 3;

    await expect(service.sendProposal("org", "p1")).resolves.toEqual({ token: null, status: "SENT" });
    expect(db.tx.quoteLine.count).not.toHaveBeenCalled();
  });

  it("refuse aussi quand une ligne est remise à vérifier entre le comptage et l'écriture", async () => {
    db.written = 0;
    db.tx.quoteLine.count.mockReset().mockResolvedValueOnce(0).mockResolvedValueOnce(1);

    await expect(service.sendProposal("org", "p1")).rejects.toMatchObject({ status: 409, response: { count: 1 } });
    expect(db.tx.proposalEvent.create).not.toHaveBeenCalled();
  });

  it("répond 404 pour une proposition absente de l'organisation", async () => {
    db.proposal = null;

    await expect(service.sendProposal("org", "p1")).rejects.toMatchObject({ status: 404 });
  });
});
