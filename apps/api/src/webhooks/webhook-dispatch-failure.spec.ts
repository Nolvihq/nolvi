import { beforeEach, describe, expect, it, vi } from "vitest";

// LO-04 : un secret illisible (WEBHOOK_ENCRYPTION_KEY changée, valeur corrompue) ne laisse jamais une livraison PENDING
// et n'interrompt pas la livraison aux autres endpoints. Test unitaire sans Docker : base et chiffrement sont des faux.

const { create, update, execute, postWebhook } = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  execute: vi.fn(),
  postWebhook: vi.fn(),
}));

vi.mock("@nolvi/db", () => {
  const query = { where: () => query, selectAll: () => query, execute };
  return {
    basePrisma: { webhookDelivery: { create, update } },
    db: { selectFrom: () => query },
  };
});
vi.mock("./webhook-crypto", () => ({
  decryptWebhookSecret: (stored: string) => {
    if (stored === "corrompu") throw new Error("Unsupported state or unable to authenticate data");
    return "secret-clair";
  },
}));

// L'envoi HTTP passe par postWebhook (garde MD-04) : faux ici, aucun réseau.
vi.mock("./webhook-target", () => ({ postWebhook }));

import { WebhookDispatchListener } from "./webhook-dispatch.listener";

const ENDPOINT = { id: "ep", url: "https://hook.test/in", secret: "ok", events: ["deal.created"], active: true, orgId: "org-1" };

describe("WebhookDispatchListener : secret illisible (LO-04)", () => {
  beforeEach(() => {
    postWebhook.mockReset().mockResolvedValue(200);
    create.mockReset().mockImplementation(async ({ data }: { data: { webhookEndpointId: string } }) => ({ id: `d-${data.webhookEndpointId}` }));
    update.mockReset().mockResolvedValue({});
    execute.mockReset();
  });

  it("deliverOne : marque la livraison FAILED, n'envoie rien et ne lève pas", async () => {
    const listener = new WebhookDispatchListener();

    await expect(listener.deliverOne({ ...ENDPOINT, secret: "corrompu" }, "deal.created", { id: "d1" })).resolves.toBeUndefined();

    expect(postWebhook).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "d-ep" }, data: expect.objectContaining({ status: "FAILED" }) }));
  });

  it("l'événement : un secret illisible n'empêche pas la livraison aux endpoints suivants", async () => {
    execute.mockResolvedValue([
      { ...ENDPOINT, id: "ep-casse", secret: "corrompu" },
      { ...ENDPOINT, id: "ep-sain" },
    ]);
    const listener = new WebhookDispatchListener();

    await listener.handleDealCreated({ orgId: "org-1", dealId: "d1" } as never);

    expect(create).toHaveBeenCalledTimes(2);
    expect(postWebhook).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "d-ep-casse" }, data: expect.objectContaining({ status: "FAILED" }) }));
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "d-ep-sain" }, data: expect.objectContaining({ status: "DELIVERED" }) }));
  });
});
