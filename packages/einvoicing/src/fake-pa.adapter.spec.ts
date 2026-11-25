import { describe, expect, it } from "vitest";
import { FakePaAdapter, applyEvents, fakeLifecycleEvents } from "./index";

const CREDS = { clientId: "id", clientSecret: "secret" };

describe("FakePaAdapter (tracer)", () => {
  it("accepte un envoi, rend l'événement 200 et le statut dérivé devient DEPOSITED", async () => {
    const adapter = new FakePaAdapter({ events: fakeLifecycleEvents("fake-1", ["200"]) });

    const result = await adapter.submit(CREDS, { bytes: new Uint8Array([1, 2, 3]), externalId: "ext-1" });
    expect(result).toMatchObject({ kind: "ACCEPTED", paInvoiceId: "fake-1" });

    const listed = await adapter.listInvoiceEvents(CREDS, "fake-1");
    if (listed.kind !== "OK") throw new Error("attendu OK");
    expect(listed.value).toHaveLength(1);
    expect(listed.value[0]).toMatchObject({ kind: "LIFECYCLE", lifecycleCode: "200" });

    expect(applyEvents({ status: "SUBMITTED", lifecycleCode: null }, listed.value)).toEqual({
      status: "DEPOSITED",
      lifecycleCode: "200",
    });
  });
});
