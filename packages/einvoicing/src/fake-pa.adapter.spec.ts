import { describe, expect, it } from "vitest";
import { FAKE_LOST_RESPONSE, FakePaAdapter, applyEvents, fakeLifecycleEvents } from "./index";

const CREDS = { clientId: "id", clientSecret: "secret" };
const INPUT = { bytes: new Uint8Array([1]), externalId: "ext-1" };
const NOT_BEFORE = new Date("2026-11-26T00:00:00Z");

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

describe("FakePaAdapter (scripts)", () => {
  it("consomme submitResults dans l'ordre puis accepte par défaut, et enregistre chaque appel", async () => {
    const adapter = new FakePaAdapter({
      submitResults: [{ kind: "RETRYABLE", code: "503" }, { kind: "REFUSED", code: "400" }],
    });

    expect(await adapter.submit(CREDS, INPUT)).toEqual({ kind: "RETRYABLE", code: "503" });
    expect(await adapter.submit(CREDS, INPUT)).toEqual({ kind: "REFUSED", code: "400" });
    expect(await adapter.submit(CREDS, INPUT)).toMatchObject({ kind: "ACCEPTED" });
    expect(adapter.calls.submit).toHaveLength(3);
    expect(adapter.calls.submit[0]).toBe(INPUT);
  });

  it("setSubmitResults remplace la file de résultats", async () => {
    const adapter = new FakePaAdapter();
    adapter.setSubmitResults([{ kind: "AUTH_FAILED" }]);

    expect(await adapter.submit(CREDS, INPUT)).toEqual({ kind: "AUTH_FAILED" });
  });

  it("rejet 213 : le statut dérivé devient REJECTED", async () => {
    const adapter = new FakePaAdapter({ events: fakeLifecycleEvents("fake-1", ["200", "213"]) });
    await adapter.submit(CREDS, INPUT);

    const listed = await adapter.listInvoiceEvents(CREDS, "fake-1");
    if (listed.kind !== "OK") throw new Error("attendu OK");

    expect(applyEvents({ status: "SUBMITTED", lifecycleCode: null }, listed.value).status).toBe("REJECTED");
  });

  it("refus 210 : le statut dérivé devient REFUSED", async () => {
    const adapter = new FakePaAdapter({ events: fakeLifecycleEvents("fake-1", ["200", "210"]) });
    const listed = await adapter.listInvoiceEvents(CREDS, "fake-1");
    if (listed.kind !== "OK") throw new Error("attendu OK");

    expect(applyEvents({ status: "SUBMITTED", lifecycleCode: null }, listed.value).status).toBe("REFUSED");
  });

  it("réponse perdue : submit lève, puis findSubmitted retrouve l'envoi par external_id", async () => {
    const adapter = new FakePaAdapter({ submitResults: [FAKE_LOST_RESPONSE] });

    await expect(adapter.submit(CREDS, INPUT)).rejects.toThrow();

    expect(await adapter.findSubmitted(CREDS, { externalId: "ext-1", notBefore: NOT_BEFORE })).toEqual({
      kind: "OK",
      value: { paInvoiceId: "fake-1" },
    });
    expect(adapter.calls.findSubmitted).toEqual(["ext-1"]);
  });

  it("findSubmitted renvoie null pour un external_id inconnu et lit acceptedExternalIds du script", async () => {
    const adapter = new FakePaAdapter({ acceptedExternalIds: { "ext-known": "pa-42" } });

    expect(await adapter.findSubmitted(CREDS, { externalId: "ext-unknown", notBefore: NOT_BEFORE })).toEqual({
      kind: "OK",
      value: null,
    });
    expect(await adapter.findSubmitted(CREDS, { externalId: "ext-known", notBefore: NOT_BEFORE })).toEqual({
      kind: "OK",
      value: { paInvoiceId: "pa-42" },
    });
  });

  it("identifiants refusés : AUTH_FAILED pour submit, listEvents, findSubmitted et listInvoiceEvents", async () => {
    const adapter = new FakePaAdapter({ connection: { ok: false, code: "INVALID_CREDENTIALS" } });

    expect(await adapter.testConnection(CREDS)).toEqual({ ok: false, code: "INVALID_CREDENTIALS" });
    expect(await adapter.submit(CREDS, INPUT)).toEqual({ kind: "AUTH_FAILED" });
    expect(await adapter.listEvents(CREDS, { afterCursor: null, limit: 10 })).toEqual({ kind: "AUTH_FAILED" });
    expect(await adapter.findSubmitted(CREDS, { externalId: "e", notBefore: NOT_BEFORE })).toEqual({
      kind: "AUTH_FAILED",
    });
    expect(await adapter.listInvoiceEvents(CREDS, "fake-1")).toEqual({ kind: "AUTH_FAILED" });
  });

  it("testConnection renvoie la connexion par défaut du bac à sable sans script", async () => {
    expect(await new FakePaAdapter().testConnection(CREDS)).toEqual({
      ok: true,
      env: "sandbox",
      companySiren: "123456789",
    });
  });

  it("listEvents pagine après le curseur avec limit et hasMore", async () => {
    const adapter = new FakePaAdapter({ events: fakeLifecycleEvents("fake-1", ["200", "201", "205"]) });

    const first = await adapter.listEvents(CREDS, { afterCursor: null, limit: 2 });
    if (first.kind !== "OK") throw new Error("attendu OK");
    expect(first.value.events.map((e) => e.paEventId)).toEqual(["1", "2"]);
    expect(first.value).toMatchObject({ lastCursor: "2", hasMore: true });

    const second = await adapter.listEvents(CREDS, { afterCursor: "2", limit: 2 });
    if (second.kind !== "OK") throw new Error("attendu OK");
    expect(second.value.events.map((e) => e.paEventId)).toEqual(["3"]);
    expect(second.value).toMatchObject({ lastCursor: "3", hasMore: false });

    const empty = await adapter.listEvents(CREDS, { afterCursor: "3", limit: 2 });
    if (empty.kind !== "OK") throw new Error("attendu OK");
    expect(empty.value).toEqual({ events: [], lastCursor: "3", hasMore: false });
    expect(adapter.calls.listEvents).toEqual([null, "2", "3"]);
  });

  it("push ajoute des événements visibles au relevé suivant", async () => {
    const adapter = new FakePaAdapter();
    adapter.push(...fakeLifecycleEvents("fake-1", ["200"], 7));

    const listed = await adapter.listEvents(CREDS, { afterCursor: "6", limit: 10 });
    if (listed.kind !== "OK") throw new Error("attendu OK");

    expect(listed.value.events.map((e) => e.paEventId)).toEqual(["7"]);
  });

  it("listInvoiceEvents filtre par identifiant PA", async () => {
    const adapter = new FakePaAdapter({
      events: [...fakeLifecycleEvents("fake-1", ["200"], 1), ...fakeLifecycleEvents("fake-2", ["213"], 2)],
    });

    const listed = await adapter.listInvoiceEvents(CREDS, "fake-2");
    if (listed.kind !== "OK") throw new Error("attendu OK");

    expect(listed.value.map((e) => e.lifecycleCode)).toEqual(["213"]);
  });

  it("un rejet de plateforme scripté est rendu avec le genre PLATFORM_REJECTED", () => {
    const [event] = fakeLifecycleEvents("fake-1", ["PLATFORM_REJECTED"]);

    expect(event).toMatchObject({ kind: "PLATFORM_REJECTED", lifecycleCode: null, rawCode: "api:rejected" });
  });
});

describe("fakeLifecycleEvents", () => {
  it("produit des identifiants consécutifs et des dates fixes dérivées de l'identifiant", () => {
    const events = fakeLifecycleEvents("p", ["200", "201"], 5);

    expect(events.map((e) => e.paEventId)).toEqual(["5", "6"]);
    expect(events[0]).toMatchObject({ occurredAt: "2026-11-26T10:00:05Z", rawCode: "fr:200", paInvoiceId: "p" });
    expect(events[1]?.occurredAt).toBe("2026-11-26T10:00:06Z");
  });

  it("borne les secondes à deux chiffres", () => {
    expect(fakeLifecycleEvents("p", ["200"], 123)[0]?.occurredAt).toBe("2026-11-26T10:00:23Z");
  });
});

describe("FakePaAdapter (encaissement 212)", () => {
  const COLLECTION = {
    paInvoiceId: "fake-1",
    paidOn: "2026-11-26",
    currency: "EUR" as const,
    amounts: [{ vatRatePercent: "20", amount: "120.00" }],
  };

  it("consomme collectionResults dans l'ordre puis accepte par défaut, et enregistre chaque appel", async () => {
    const adapter = new FakePaAdapter({
      collectionResults: [{ kind: "RETRYABLE", code: "503" }, { kind: "REFUSED", code: "400" }],
    });

    expect(await adapter.sendCollection(CREDS, COLLECTION)).toEqual({ kind: "RETRYABLE", code: "503" });
    expect(await adapter.sendCollection(CREDS, COLLECTION)).toEqual({ kind: "REFUSED", code: "400" });
    expect(await adapter.sendCollection(CREDS, COLLECTION)).toMatchObject({ kind: "ACCEPTED" });
    expect(adapter.calls.sendCollection).toHaveLength(3);
    expect(adapter.calls.sendCollection[0]).toBe(COLLECTION);
  });

  it("setCollectionResults remplace la file", async () => {
    const adapter = new FakePaAdapter({ collectionResults: [{ kind: "REFUSED", code: "400" }] });
    adapter.setCollectionResults([{ kind: "RETRYABLE", code: "429" }]);

    expect(await adapter.sendCollection(CREDS, COLLECTION)).toEqual({ kind: "RETRYABLE", code: "429" });
  });

  it("des identifiants rejetés donnent AUTH_FAILED", async () => {
    const adapter = new FakePaAdapter({ connection: { ok: false, code: "INVALID_CREDENTIALS" } });

    expect(await adapter.sendCollection(CREDS, COLLECTION)).toEqual({ kind: "AUTH_FAILED" });
  });

  it("FAKE_LOST_RESPONSE lève mais enregistre l'écho 212 que listInvoiceEvents retrouve", async () => {
    const adapter = new FakePaAdapter({
      events: fakeLifecycleEvents("fake-1", ["200", "205"]),
      collectionResults: [FAKE_LOST_RESPONSE],
    });

    await expect(adapter.sendCollection(CREDS, COLLECTION)).rejects.toThrow();

    const listed = await adapter.listInvoiceEvents(CREDS, "fake-1");
    if (listed.kind !== "OK") throw new Error("attendu OK");
    const echoes = listed.value.filter((event) => event.lifecycleCode === "212");
    expect(echoes).toHaveLength(1);
    expect(echoes[0].paEventId).toBe("3");

    const page = await adapter.listEvents(CREDS, { afterCursor: "2", limit: 10 });
    if (page.kind !== "OK") throw new Error("attendu OK");
    expect(page.value.events.map((event) => event.lifecycleCode)).toEqual(["212"]);
  });

  it("un succès par défaut n'enregistre aucun écho 212", async () => {
    const adapter = new FakePaAdapter();

    await adapter.sendCollection(CREDS, COLLECTION);

    const listed = await adapter.listInvoiceEvents(CREDS, "fake-1");
    if (listed.kind !== "OK") throw new Error("attendu OK");
    expect(listed.value).toEqual([]);
  });
});

describe("FakePaAdapter (capacités et régime de traitement)", () => {
  it("capabilities.b2g est faux par défaut, réglable par le script et par setCapabilities", () => {
    expect(new FakePaAdapter().capabilities.b2g).toBe(false);
    expect(new FakePaAdapter({ capabilities: { b2g: true } }).capabilities.b2g).toBe(true);

    const adapter = new FakePaAdapter();
    adapter.setCapabilities({ b2g: true });
    expect(adapter.capabilities.b2g).toBe(true);
  });

  it("submit enregistre le régime de traitement demandé", async () => {
    const adapter = new FakePaAdapter();

    await adapter.submit(CREDS, { ...INPUT, processingRule: "B2G" });

    expect(adapter.calls.submit[0].processingRule).toBe("B2G");
  });
});
