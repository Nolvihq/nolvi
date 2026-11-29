import { describe, expect, it } from "vitest";
import { FakePaAdapter, applyEvents, fakeLifecycleEvents } from "@kessel/einvoicing";

// Câblage du workspace : apps/api importe @kessel/einvoicing par l'alias. Spec pure, sans conteneur ni réseau.
describe("@kessel/einvoicing depuis apps/api", () => {
  it("un envoi scripté suivi de l'événement 200 aboutit à DEPOSITED", async () => {
    const creds = { clientId: "id", clientSecret: "secret" };
    const adapter = new FakePaAdapter({ events: fakeLifecycleEvents("fake-1", ["200"]) });

    const submitted = await adapter.submit(creds, { bytes: new Uint8Array([1, 2, 3]), externalId: "ext-1" });
    if (submitted.kind !== "ACCEPTED") throw new Error("attendu ACCEPTED");

    const listed = await adapter.listInvoiceEvents(creds, submitted.paInvoiceId);
    if (listed.kind !== "OK") throw new Error("attendu OK");

    expect(applyEvents({ status: "SUBMITTED", lifecycleCode: null }, listed.value)).toEqual({
      status: "DEPOSITED",
      lifecycleCode: "200",
    });
  });
});
