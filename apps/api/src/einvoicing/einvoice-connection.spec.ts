import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakePaAdapter, type PaConnectionTestResult } from "@kessel/einvoicing";
import { bootTestApp } from "../test-app";
import { ISSUABLE_SIREN, ISSUABLE_SIRET, createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { addMember, setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

// e2e de la connexion à la plateforme agréée (EINV-01, D-05, A-16, A-17) : Postgres réel, aucun appel réseau.
// Le faux adaptateur répond ce que la spec lui dicte ; les identifiants envoyés sont reconnaissables pour prouver
// qu'aucun corps de réponse ne les renvoie.

const KEYRING = `k1:${"ab".repeat(32)}`;
const CLIENT_ID = "client-id-sentinelle-7f3a";
const CLIENT_SECRET = "secret-sentinelle-9d41c2";
const OTHER_SIREN = "732829320";
const CREATE_ORG = "/api/auth/organization/create";
const CONNECTION = "/api/einvoicing/connection";
const FREE_LINES = [
  { sourceType: "FREE", description: "Conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
];

// Faux dont le résultat du test de connexion change d'un cas à l'autre.
class ScriptedPa extends FakePaAdapter {
  result: PaConnectionTestResult = { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN };
  // Action jouée PENDANT l'appel à la PA (simule une course : déconnexion, changement de SIRET).
  duringTest: (() => Promise<void>) | undefined;
  async testConnection(): Promise<PaConnectionTestResult> {
    await this.duringTest?.();
    return this.result;
  }
}

interface TestOrg {
  orgId: string;
  cookie: string;
}

type ServiceModule = typeof import("./einvoice-connection.service");

describe("connexion à la plateforme agréée (real Postgres, faux adaptateur)", () => {
  let app: TestApp;
  let serviceModule: ServiceModule;
  const pa = new ScriptedPa();

  const call = (cookie: string, method: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method,
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const put = (org: TestOrg): Promise<Response> =>
    call(org.cookie, "PUT", CONNECTION, { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });

  const getRow = (org: TestOrg) =>
    app.basePrisma.eInvoiceConnection.findUniqueOrThrow({ where: { orgId: org.orgId } });

  const service = () => app._nestApp.get(serviceModule.EInvoiceConnectionService) as InstanceType<
    ServiceModule["EInvoiceConnectionService"]
  >;

  async function newOrg(label: string, options: { siret?: boolean } = {}): Promise<TestOrg> {
    const owner = await signup(app, label);
    const res = await call(owner.cookie, "POST", CREATE_ORG, {
      name: label,
      slug: `${label.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    });
    expect([200, 201]).toContain(res.status);
    const orgId = ((await res.json()) as { id: string }).id;
    await setActive(app, owner.cookie, orgId);
    if (options.siret !== false) await seedIssuableIdentity(app, orgId);
    return { orgId, cookie: owner.cookie };
  }

  // Connecte l'org par l'API contre un faux qui répond OK (sandbox, SIREN de l'org).
  async function connected(label: string): Promise<TestOrg> {
    pa.result = { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN };
    const org = await newOrg(label);
    expect((await put(org)).status).toBe(200);
    return org;
  }

  // Quatre transmissions d'une org (SUBMITTED, DEPOSITED, PENDING, REJECTED), chacune avec sa facture émise.
  async function seedTransmissions(org: TestOrg): Promise<Record<"SUBMITTED" | "DEPOSITED" | "PENDING" | "REJECTED", string>> {
    const ids = {} as Record<"SUBMITTED" | "DEPOSITED" | "PENDING" | "REJECTED", string>;
    for (const status of ["SUBMITTED", "DEPOSITED", "PENDING", "REJECTED"] as const) {
      const draft = await call(org.cookie, "POST", "/api/invoices", {
        dueDate: "2035-01-01T00:00:00.000Z",
        freeLines: FREE_LINES,
        clientOrgId: await createIssuableClient(app, org.orgId),
      });
      expect(draft.status).toBe(201);
      const invoiceId = ((await draft.json()) as { id: string }).id;
      expect((await call(org.cookie, "POST", `/api/invoices/${invoiceId}/issue`)).status).toBe(201);
      const row = await app.basePrisma.invoiceTransmission.findUniqueOrThrow({ where: { invoiceId } });
      await app.basePrisma.invoiceTransmission.update({
        where: { id: row.id },
        data: { status, paInvoiceId: status === "PENDING" ? null : `pa-${status}-${invoiceId}`, reasonCode: null },
      });
      ids[status] = row.id;
    }
    return ids;
  }

  const transmission = (id: string) => app.basePrisma.invoiceTransmission.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    app = await bootTestApp({ env: { EINVOICE_CREDENTIALS_KEYS: KEYRING }, paPort: pa });
    // Import dynamique après le boot : ces modules tirent @kessel/auth, qui exige DATABASE_URL à l'import.
    serviceModule = await import("./einvoice-connection.service");
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("tracer : PUT connecte, GET relit l'état sans secret, la base ne garde que le chiffré", async () => {
    // Arrange
    pa.result = { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN };
    const org = await newOrg("TracerOrg");

    // Act
    const putRes = await put(org);
    const putText = await putRes.text();
    const get = await call(org.cookie, "GET", CONNECTION);
    const getText = await get.text();

    // Assert
    expect(putRes.status).toBe(200);
    expect(get.status).toBe(200);
    const dto = JSON.parse(getText) as Record<string, unknown>;
    expect(dto).toMatchObject({ state: "connected", env: "sandbox", companySiren: ISSUABLE_SIREN, orgSiren: ISSUABLE_SIREN });
    for (const text of [putText, getText]) {
      expect(text).not.toContain(CLIENT_ID);
      expect(text).not.toContain(CLIENT_SECRET);
    }

    const row = await getRow(org);
    expect(row.status).toBe("ACTIVE");
    expect(row.credentialsKeyId).toBe("k1");
    expect(row.credentialsCipher).toBeTruthy();
    expect(row.credentialsCipher).not.toContain(CLIENT_SECRET);
    expect(row.credentialsCipher).not.toBe(CLIENT_SECRET);
    expect(row.activatedAt).not.toBeNull();
  });

  describe("échecs codés de PUT : rien n'est écrit", () => {
    const cases: Array<[string, PaConnectionTestResult, number, string]> = [
      ["INVALID_CREDENTIALS", { ok: false, code: "INVALID_CREDENTIALS" }, 422, "INVALID_CREDENTIALS"],
      ["UNSUPPORTED_COMPANY", { ok: false, code: "UNSUPPORTED_COMPANY" }, 422, "UNSUPPORTED_COMPANY"],
      ["UNAVAILABLE", { ok: false, code: "UNAVAILABLE" }, 503, "UNAVAILABLE"],
      ["UNKNOWN", { ok: false, code: "UNKNOWN" }, 502, "UNKNOWN"],
    ];
    it.each(cases)("%s donne le bon statut, un corps codé, aucune ligne, aucun secret", async (_label, result, status, code) => {
      pa.result = result;
      const org = await newOrg(`Echec${code}`);

      const res = await put(org);
      const text = await res.text();

      expect(res.status).toBe(status);
      expect(JSON.parse(text)).toMatchObject({ code });
      expect(text).not.toContain(CLIENT_ID);
      expect(text).not.toContain(CLIENT_SECRET);
      expect(await app.basePrisma.eInvoiceConnection.count({ where: { orgId: org.orgId } })).toBe(0);
    });

    it("IN-01 : le message d'erreur suit la langue de la requête, sans clé ni secret dans le corps", async () => {
      pa.result = { ok: false, code: "INVALID_CREDENTIALS" };
      const org = await newOrg("MessageLangue");
      const request = (language: string | null) =>
        fetch(`${app.baseUrl}${CONNECTION}`, {
          method: "PUT",
          headers: { "content-type": "application/json", cookie: org.cookie, ...(language ? { "accept-language": language } : {}) },
          body: JSON.stringify({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET }),
        });

      const en = await (await request("en")).text();
      const fr = await (await request(null)).text();

      expect(JSON.parse(en)).toMatchObject({
        code: "INVALID_CREDENTIALS",
        message: "The approved platform rejected the client identifier or secret.",
      });
      expect(JSON.parse(fr)).toMatchObject({ code: "INVALID_CREDENTIALS", message: "Identifiant ou secret refusé par la plateforme agréée." });
      for (const text of [en, fr]) {
        expect(text).not.toContain("i18nKey");
        expect(text).not.toContain(CLIENT_SECRET);
      }
    });

    it("un SIREN de société différent donne 422 SIREN_MISMATCH avec les deux SIREN", async () => {
      pa.result = { ok: true, env: "sandbox", companySiren: OTHER_SIREN };
      const org = await newOrg("Mismatch");

      const res = await put(org);

      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ code: "SIREN_MISMATCH", paSiren: OTHER_SIREN, orgSiren: ISSUABLE_SIREN });
      expect(await app.basePrisma.eInvoiceConnection.count({ where: { orgId: org.orgId } })).toBe(0);
    });

    it("une org sans SIRET donne 422 ORG_SIREN_MISSING", async () => {
      pa.result = { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN };
      const org = await newOrg("SansSiret", { siret: false });

      const res = await put(org);

      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ code: "ORG_SIREN_MISSING" });
      expect(await app.basePrisma.eInvoiceConnection.count({ where: { orgId: org.orgId } })).toBe(0);
    });

    it("sans trousseau de chiffrement : 503 NOT_CONFIGURED, l'API répond encore ailleurs", async () => {
      pa.result = { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN };
      const org = await newOrg("SansCle");
      const saved = process.env.EINVOICE_CREDENTIALS_KEYS;
      process.env.EINVOICE_CREDENTIALS_KEYS = "";
      try {
        const res = await put(org);
        expect(res.status).toBe(503);
        expect(await res.json()).toMatchObject({ code: "NOT_CONFIGURED" });
        expect((await call(org.cookie, "GET", CONNECTION)).status).toBe(200);
      } finally {
        process.env.EINVOICE_CREDENTIALS_KEYS = saved;
      }
      expect(await app.basePrisma.eInvoiceConnection.count({ where: { orgId: org.orgId } })).toBe(0);
    });

    it("validation du corps : identifiant ou secret vide ou trop long donne 400, champ inconnu ignoré", async () => {
      const org = await newOrg("Validation");
      for (const body of [
        { clientId: "", clientSecret: CLIENT_SECRET },
        { clientId: CLIENT_ID, clientSecret: "" },
        { clientId: "x".repeat(201), clientSecret: CLIENT_SECRET },
        { clientId: CLIENT_ID, clientSecret: "x".repeat(501) },
        { clientId: CLIENT_ID },
        { clientId: CLIENT_ID, clientSecret: 12345 },
      ]) {
        const res = await call(org.cookie, "PUT", CONNECTION, body);
        const text = await res.text();
        expect(res.status).toBe(400);
        expect(text).not.toContain(CLIENT_SECRET);
        expect(text).not.toContain("x".repeat(201));
        expect(text).not.toContain("12345");
      }
      expect(await app.basePrisma.eInvoiceConnection.count({ where: { orgId: org.orgId } })).toBe(0);
    });
  });

  describe("POST test", () => {
    it("sans connexion : 409 NOT_CONNECTED", async () => {
      const org = await newOrg("TestSansConnexion");

      const res = await call(org.cookie, "POST", `${CONNECTION}/test`);

      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "NOT_CONNECTED" });
    });

    it("réussi : met à jour lastTestAt et lastTestOk", async () => {
      const org = await connected("TestOk");
      await app.basePrisma.eInvoiceConnection.update({
        where: { orgId: org.orgId },
        data: { lastTestAt: new Date(0), lastTestOk: false },
      });

      const res = await call(org.cookie, "POST", `${CONNECTION}/test`);

      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ state: "connected", lastTestOk: true });
      const row = await getRow(org);
      expect(row.lastTestOk).toBe(true);
      expect(row.lastTestAt!.getTime()).toBeGreaterThan(0);
    });

    it("INVALID_CREDENTIALS bloque la connexion, un test réussi la rétablit", async () => {
      const org = await connected("TestBloque");

      pa.result = { ok: false, code: "INVALID_CREDENTIALS" };
      const failed = await call(org.cookie, "POST", `${CONNECTION}/test`);
      expect(failed.status).toBe(422);
      expect(await failed.json()).toMatchObject({ code: "INVALID_CREDENTIALS" });
      expect(await (await call(org.cookie, "GET", CONNECTION)).json()).toMatchObject({ state: "blocked", lastTestOk: false });
      expect((await getRow(org)).lastTestErrorCode).toBe("INVALID_CREDENTIALS");

      pa.result = { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN };
      const ok = await call(org.cookie, "POST", `${CONNECTION}/test`);
      expect(ok.status).toBe(200);
      expect(await ok.json()).toMatchObject({ state: "connected", lastTestOk: true });
      expect((await getRow(org)).lastTestErrorCode).toBeNull();
    });

    it("UNAVAILABLE ne bloque pas la connexion mais note l'échec", async () => {
      const org = await connected("TestIndispo");

      pa.result = { ok: false, code: "UNAVAILABLE" };
      const res = await call(org.cookie, "POST", `${CONNECTION}/test`);

      expect(res.status).toBe(503);
      const row = await getRow(org);
      expect(row.status).toBe("ACTIVE");
      expect(row.lastTestOk).toBe(false);
      expect(row.lastTestErrorCode).toBe("UNAVAILABLE");
    });
  });

  describe("WR-05 : déconnexion pendant un test de connexion", () => {
    it.each([
      ["succès", { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN } as PaConnectionTestResult],
      ["identifiants refusés", { ok: false, code: "INVALID_CREDENTIALS" } as PaConnectionTestResult],
    ])("résultat tardif (%s) : la ligne reste DISCONNECTED sans identifiants, réponse 409 NOT_CONNECTED ou 422", async (label, result) => {
      const org = await connected(`TestCourse${label.length}`);
      pa.result = result;
      pa.duringTest = async () => {
        expect((await call(org.cookie, "DELETE", CONNECTION)).status).toBe(204);
      };
      let res: Response;
      try {
        res = await call(org.cookie, "POST", `${CONNECTION}/test`);
      } finally {
        pa.duringTest = undefined;
        pa.result = { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN };
      }

      expect(res.status).toBe(result.ok ? 409 : 422);
      const row = await getRow(org);
      expect(row.status).toBe("DISCONNECTED");
      expect(row.credentialsCipher).toBeNull();
      expect(row.credentialsKeyId).toBeNull();
    });
  });

  describe("DELETE", () => {
    it("204, état none sans compte dans le DTO, la ligne garde curseur, env et SIREN, perd les identifiants, la file reste", async () => {
      const org = await connected("Deconnexion");
      const ids = await seedTransmissions(org);
      await app.basePrisma.eInvoiceConnection.update({ where: { orgId: org.orgId }, data: { lastEventId: 42n } });

      const res = await call(org.cookie, "DELETE", CONNECTION);

      expect(res.status).toBe(204);
      const dto = await (await call(org.cookie, "GET", CONNECTION)).json();
      expect(dto).toMatchObject({
        state: "none",
        env: null,
        companySiren: null,
        lastTestAt: null,
        lastTestOk: null,
        activatedAt: null,
        orgSiren: ISSUABLE_SIREN,
      });
      const row = await getRow(org);
      expect(row.status).toBe("DISCONNECTED");
      expect(row.lastEventId).toBe(42n);
      expect(row.env).toBe("sandbox");
      expect(row.companySiren).toBe(ISSUABLE_SIREN);
      expect(row.credentialsCipher).toBeNull();
      expect(row.credentialsKeyId).toBeNull();
      expect((await transmission(ids.PENDING)).status).toBe("PENDING");
    });
  });

  describe("changement de compte de la plateforme", () => {
    it("isSamePaAccount : pas de ligne ou couple nul donne vrai, sinon compare l'environnement et le SIREN", () => {
      const { isSamePaAccount } = serviceModule;
      const next = { env: "production", companySiren: "552100554" };
      expect(isSamePaAccount(null, next)).toBe(true);
      expect(isSamePaAccount({ env: null, companySiren: null }, next)).toBe(true);
      expect(isSamePaAccount({ env: "production", companySiren: null }, next)).toBe(true);
      expect(isSamePaAccount({ env: "sandbox", companySiren: "552100554" }, next)).toBe(false);
      expect(isSamePaAccount({ env: "production", companySiren: "732829320" }, next)).toBe(false);
      expect(isSamePaAccount({ env: "production", companySiren: "552100554" }, next)).toBe(true);
      expect(serviceModule.CONNECTION_REPLACED_EVENT_REASON).toBe("CONNECTION_REPLACED");
    });

    it("Changement de compte : curseur remis à zéro, SUBMITTED et DEPOSITED passés FAILED, le reste intact", async () => {
      const org = await connected("ChangementCompte");
      const other = await connected("ChangementCompteB");
      const ids = await seedTransmissions(org);
      const otherIds = await seedTransmissions(other);
      await app.basePrisma.eInvoiceConnection.update({ where: { orgId: org.orgId }, data: { lastEventId: 42n } });
      const rejectedBefore = await transmission(ids.REJECTED);
      const eventsBefore = await app.basePrisma.invoiceTransmissionEvent.count({ where: { transmissionId: ids.REJECTED } });

      pa.result = { ok: true, env: "production", companySiren: ISSUABLE_SIREN };
      const res = await put(org);

      expect(res.status).toBe(200);
      const row = await getRow(org);
      expect(row.lastEventId).toBeNull();
      expect(row.env).toBe("production");
      for (const status of ["SUBMITTED", "DEPOSITED"] as const) {
        const after = await transmission(ids[status]);
        expect(after.status).toBe("FAILED");
        expect(after.reasonCode).toBe("CONNECTION_REPLACED");
        expect(after.paInvoiceId).toMatch(/^pa-/);
        expect(after.lockedUntil).toBeNull();
        expect(after.nextAttemptAt).toBeNull();
        const events = await app.basePrisma.invoiceTransmissionEvent.findMany({
          where: { transmissionId: ids[status], kind: "FAILED" },
        });
        expect(events).toHaveLength(1);
        expect(events[0].reason).toBe("CONNECTION_REPLACED");
        expect(events[0].orgId).toBe(org.orgId);
      }
      expect((await transmission(ids.PENDING)).status).toBe("PENDING");
      const rejectedAfter = await transmission(ids.REJECTED);
      expect(rejectedAfter.status).toBe("REJECTED");
      expect(rejectedAfter.updatedAt).toEqual(rejectedBefore.updatedAt);
      expect(await app.basePrisma.invoiceTransmissionEvent.count({ where: { transmissionId: ids.REJECTED } })).toBe(eventsBefore);
      // L'autre org n'est jamais touchée.
      expect((await transmission(otherIds.SUBMITTED)).status).toBe("SUBMITTED");
      expect((await getRow(other)).env).toBe("sandbox");
    });

    it("M3 : PENDING et SUBMITTING dont l'envoi a commencé passent FAILED CONNECTION_REPLACED sans renvoi possible, les autres restent", async () => {
      const org = await connected("EnvoiAmbigu");
      const ids = await seedTransmissions(org);
      const startedAt = new Date();
      // DEPOSITED -> PENDING avec envoi commencé, PENDING -> SUBMITTING avec envoi commencé (réponse perdue possible).
      await app.basePrisma.invoiceTransmission.update({
        where: { id: ids.DEPOSITED },
        data: { status: "PENDING", paInvoiceId: null, submitStartedAt: startedAt, nextAttemptAt: startedAt },
      });
      await app.basePrisma.invoiceTransmission.update({
        where: { id: ids.PENDING },
        data: { status: "SUBMITTING", submitStartedAt: startedAt, nextAttemptAt: startedAt },
      });
      // REJECTED -> PENDING jamais envoyé (submitStartedAt nul) : son premier envoi part vers le nouveau compte.
      await app.basePrisma.invoiceTransmission.update({
        where: { id: ids.REJECTED },
        data: { status: "PENDING", paInvoiceId: null, submitStartedAt: null, nextAttemptAt: startedAt },
      });

      pa.result = { ok: true, env: "production", companySiren: ISSUABLE_SIREN };
      expect((await put(org)).status).toBe(200);

      for (const id of [ids.DEPOSITED, ids.PENDING]) {
        const after = await transmission(id);
        expect(after.status).toBe("FAILED");
        expect(after.reasonCode).toBe("CONNECTION_REPLACED");
        expect(after.paInvoiceId).toBeNull();
        expect(after.nextAttemptAt).toBeNull();
        expect(after.lockedUntil).toBeNull();
        const events = await app.basePrisma.invoiceTransmissionEvent.findMany({ where: { transmissionId: id, kind: "FAILED" } });
        expect(events).toHaveLength(1);
        expect(events[0].reason).toBe("CONNECTION_REPLACED");

        // Jamais renvoyée : ni le détail ne l'offre, ni la route de renvoi ne l'accepte.
        const detail = (await (await call(org.cookie, "GET", `/api/einvoicing/invoices/${after.invoiceId}/transmission`)).json()) as {
          transmission: { canRetry: boolean };
        };
        expect(detail.transmission.canRetry).toBe(false);
        const retry = await call(org.cookie, "POST", `/api/einvoicing/transmissions/${id}/retry`);
        expect(retry.status).toBe(409);
        expect(await retry.json()).toMatchObject({ code: "RETRY_NOT_ALLOWED" });
        expect((await transmission(id)).status).toBe("FAILED");
      }
      const untouched = await transmission(ids.REJECTED);
      expect(untouched.status).toBe("PENDING");
      expect(untouched.reasonCode).toBeNull();
    });

    it("WR-07 : un envoi jamais commencé perd son bail au changement de compte (le travailleur en cours ne peut plus appeler la PA)", async () => {
      const org = await connected("BailLeve");
      const ids = await seedTransmissions(org);
      const lease = new Date(Date.now() + 5 * 60_000);
      await app.basePrisma.invoiceTransmission.update({
        where: { id: ids.PENDING },
        data: { status: "PENDING", submitStartedAt: null, nextAttemptAt: new Date(), lockedUntil: lease },
      });

      pa.result = { ok: true, env: "production", companySiren: ISSUABLE_SIREN };
      expect((await put(org)).status).toBe(200);

      const after = await transmission(ids.PENDING);
      expect(after.status).toBe("PENDING");
      expect(after.lockedUntil).toBeNull();
    });

    it("WR-06 : un SIRET changé pendant l'appel à la PA refuse la connexion (SIREN_MISMATCH), rien n'est écrit", async () => {
      pa.result = { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN };
      const org = await newOrg("SiretPendantConnexion");
      pa.duringTest = async () => {
        const patch = await call(org.cookie, "PATCH", "/api/orgs/me/settings", { siret: "73282932000009" });
        expect(patch.status).toBe(200);
      };
      let res: Response;
      try {
        res = await put(org);
      } finally {
        pa.duringTest = undefined;
      }

      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ code: "SIREN_MISMATCH", paSiren: ISSUABLE_SIREN, orgSiren: OTHER_SIREN });
      expect(await app.basePrisma.eInvoiceConnection.count({ where: { orgId: org.orgId } })).toBe(0);
    });

    it("Même compte : curseur conservé, aucune transmission ne change, l'activation d'origine est gardée", async () => {
      const org = await connected("MemeCompte");
      const ids = await seedTransmissions(org);
      await app.basePrisma.eInvoiceConnection.update({ where: { orgId: org.orgId }, data: { lastEventId: 42n } });
      const activatedBefore = (await getRow(org)).activatedAt;

      pa.result = { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN };
      const res = await put(org);

      expect(res.status).toBe(200);
      const row = await getRow(org);
      expect(row.lastEventId).toBe(42n);
      expect(row.activatedAt).toEqual(activatedBefore);
      expect((await transmission(ids.SUBMITTED)).status).toBe("SUBMITTED");
      expect((await transmission(ids.DEPOSITED)).status).toBe("DEPOSITED");
      expect((await transmission(ids.PENDING)).status).toBe("PENDING");
    });

    it("Reconnexion après DELETE : même compte garde le curseur, autre environnement le remet à zéro", async () => {
      const org = await connected("Reconnexion");
      const ids = await seedTransmissions(org);
      await app.basePrisma.eInvoiceConnection.update({ where: { orgId: org.orgId }, data: { lastEventId: 42n } });

      expect((await call(org.cookie, "DELETE", CONNECTION)).status).toBe(204);
      pa.result = { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN };
      expect((await put(org)).status).toBe(200);
      expect((await getRow(org)).lastEventId).toBe(42n);
      expect((await getRow(org)).status).toBe("ACTIVE");
      expect((await transmission(ids.SUBMITTED)).status).toBe("SUBMITTED");

      expect((await call(org.cookie, "DELETE", CONNECTION)).status).toBe(204);
      pa.result = { ok: true, env: "production", companySiren: ISSUABLE_SIREN };
      expect((await put(org)).status).toBe(200);
      expect((await getRow(org)).lastEventId).toBeNull();
      expect((await transmission(ids.SUBMITTED)).status).toBe("FAILED");
      expect((await transmission(ids.SUBMITTED)).reasonCode).toBe("CONNECTION_REPLACED");
    });

    it("Échec du test lors d'un remplacement : ni curseur ni transmission ne changent", async () => {
      const org = await connected("EchecRemplacement");
      const ids = await seedTransmissions(org);
      await app.basePrisma.eInvoiceConnection.update({ where: { orgId: org.orgId }, data: { lastEventId: 42n } });

      pa.result = { ok: false, code: "INVALID_CREDENTIALS" };
      const res = await put(org);

      expect(res.status).toBe(422);
      const row = await getRow(org);
      expect(row.lastEventId).toBe(42n);
      expect(row.env).toBe("sandbox");
      expect(row.status).toBe("ACTIVE");
      expect((await transmission(ids.SUBMITTED)).status).toBe("SUBMITTED");
      expect((await transmission(ids.DEPOSITED)).status).toBe("DEPOSITED");
    });
  });

  describe("M2 : SIRET de l'org après la connexion à la plateforme", () => {
    const OTHER_SIRET = "73282932000009";
    const SAME_SIREN_OTHER_SIRET = "55210055400013";

    const patchSiret = (org: TestOrg, siret: string): Promise<Response> =>
      call(org.cookie, "PATCH", "/api/orgs/me/settings", { siret });

    const orgSiret = async (org: TestOrg): Promise<string | null> =>
      (await app.basePrisma.organization.findUniqueOrThrow({ where: { id: org.orgId } })).siret;

    it("connexion ACTIVE : un SIRET d'un autre SIREN donne 409 SIREN_MISMATCH et rien n'est écrit", async () => {
      const org = await connected("SiretActif");

      const res = await patchSiret(org, OTHER_SIRET);

      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        code: "SIREN_MISMATCH",
        paSiren: ISSUABLE_SIREN,
        orgSiren: OTHER_SIREN,
        message: expect.any(String),
      });
      expect(await orgSiret(org)).toBe(ISSUABLE_SIRET);
      expect((await getRow(org)).status).toBe("ACTIVE");
    });

    it("connexion BLOCKED : même refus", async () => {
      const org = await connected("SiretBloque");
      await service().markBlocked(org.orgId, "INVALID_CREDENTIALS");

      expect((await patchSiret(org, OTHER_SIRET)).status).toBe(409);
      expect(await orgSiret(org)).toBe(ISSUABLE_SIRET);
    });

    it("un autre établissement du même SIREN est accepté", async () => {
      const org = await connected("SiretMemeSiren");

      expect((await patchSiret(org, SAME_SIREN_OTHER_SIRET)).status).toBe(200);
      expect(await orgSiret(org)).toBe(SAME_SIREN_OTHER_SIRET);
    });

    it("sans connexion, ou connexion DISCONNECTED : le SIRET change librement, la reconnexion rejoue la comparaison", async () => {
      const never = await newOrg("SiretSansConnexion");
      expect((await patchSiret(never, OTHER_SIRET)).status).toBe(200);

      const org = await connected("SiretDeconnecte");
      expect((await call(org.cookie, "DELETE", CONNECTION)).status).toBe(204);
      expect((await patchSiret(org, OTHER_SIRET)).status).toBe(200);
      pa.result = { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN };
      const reconnect = await put(org);
      expect(reconnect.status).toBe(422);
      expect(await reconnect.json()).toMatchObject({ code: "SIREN_MISMATCH", orgSiren: OTHER_SIREN });
    });

    it("un PATCH sans siret n'est pas concerné par la connexion", async () => {
      const org = await connected("SiretAbsent");

      expect((await call(org.cookie, "PATCH", "/api/orgs/me/settings", { vatOnDebits: false })).status).toBe(200);
    });
  });

  describe("accès owner et isolation entre orgs", () => {
    it("un membre reçoit 403 sur GET, PUT, POST test et DELETE", async () => {
      const org = await connected("AccesMembre");
      const member = await signup(app, "membre-einvoice");
      await addMember(app, org.cookie, org.orgId, member.userId, "member");
      await setActive(app, member.cookie, org.orgId);

      const responses = await Promise.all([
        call(member.cookie, "GET", CONNECTION),
        call(member.cookie, "PUT", CONNECTION, { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET }),
        call(member.cookie, "POST", `${CONNECTION}/test`),
        call(member.cookie, "DELETE", CONNECTION),
      ]);

      expect(responses.map((r) => r.status)).toEqual([403, 403, 403, 403]);
      expect((await getRow(org)).status).toBe("ACTIVE");
    });

    it("l'org B ne voit ni ne modifie la connexion de l'org A", async () => {
      const orgA = await connected("IsolationA");
      const orgB = await newOrg("IsolationB");

      const dto = await (await call(orgB.cookie, "GET", CONNECTION)).json();
      expect(dto).toMatchObject({ state: "none", env: null, companySiren: null });
      expect((await call(orgB.cookie, "DELETE", CONNECTION)).status).toBe(204);
      expect((await call(orgB.cookie, "POST", `${CONNECTION}/test`)).status).toBe(409);

      const rowA = await getRow(orgA);
      expect(rowA.status).toBe("ACTIVE");
      expect(rowA.credentialsCipher).not.toBeNull();
    });

    it("sans session : refusé", async () => {
      const res = await fetch(`${app.baseUrl}${CONNECTION}`);
      expect([401, 403]).toContain(res.status);
    });
  });

  describe("lecture pour les jobs", () => {
    it("loadActiveCredentials et loadActiveConnection lisent la même ligne ACTIVE, null sinon", async () => {
      const org = await connected("Jobs");
      await app.basePrisma.eInvoiceConnection.update({ where: { orgId: org.orgId }, data: { lastEventId: 7n } });

      expect(await service().loadActiveCredentials(org.orgId)).toEqual({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
      expect(await service().loadActiveConnection(org.orgId)).toEqual({
        creds: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET },
        env: "sandbox",
        companySiren: ISSUABLE_SIREN,
        lastEventId: 7n,
      });

      await service().markBlocked(org.orgId, "INVALID_CREDENTIALS");
      const row = await getRow(org);
      expect(row.status).toBe("BLOCKED");
      expect(row.lastTestOk).toBe(false);
      expect(row.lastTestErrorCode).toBe("INVALID_CREDENTIALS");
      expect(await service().loadActiveCredentials(org.orgId)).toBeNull();
      expect(await service().loadActiveConnection(org.orgId)).toBeNull();

      expect((await call(org.cookie, "DELETE", CONNECTION)).status).toBe(204);
      await service().markBlocked(org.orgId, "INVALID_CREDENTIALS");
      expect((await getRow(org)).status).toBe("DISCONNECTED");
      expect(await service().loadActiveCredentials(org.orgId)).toBeNull();
    });

    it("une org sans ligne : null", async () => {
      const org = await newOrg("JobsSansLigne");
      expect(await service().loadActiveCredentials(org.orgId)).toBeNull();
      expect(await service().loadActiveConnection(org.orgId)).toBeNull();
    });

    it("un trousseau tourné déchiffre encore les identifiants enregistrés sous l'ancienne clé", async () => {
      const org = await connected("Rotation");
      const saved = process.env.EINVOICE_CREDENTIALS_KEYS;
      process.env.EINVOICE_CREDENTIALS_KEYS = `k2:${"cd".repeat(32)},${KEYRING}`;
      try {
        expect(await service().loadActiveCredentials(org.orgId)).toEqual({
          clientId: CLIENT_ID,
          clientSecret: CLIENT_SECRET,
        });
        expect((await call(org.cookie, "POST", `${CONNECTION}/test`)).status).toBe(200);
      } finally {
        process.env.EINVOICE_CREDENTIALS_KEYS = saved;
      }
    });

    it("une clé perdue : les jobs reçoivent null et le test répond 503 NOT_CONFIGURED sans fuite", async () => {
      const org = await connected("ClePerdue");
      const saved = process.env.EINVOICE_CREDENTIALS_KEYS;
      process.env.EINVOICE_CREDENTIALS_KEYS = `k9:${"ef".repeat(32)}`;
      try {
        expect(await service().loadActiveCredentials(org.orgId)).toBeNull();
        const res = await call(org.cookie, "POST", `${CONNECTION}/test`);
        const text = await res.text();
        expect(res.status).toBe(503);
        expect(JSON.parse(text)).toMatchObject({ code: "NOT_CONFIGURED" });
        expect(text).not.toContain(CLIENT_SECRET);
      } finally {
        process.env.EINVOICE_CREDENTIALS_KEYS = saved;
      }
    });

    it("M1 : une clé retirée du trousseau passe la connexion en BLOCKED NOT_CONFIGURED, l'owner la voit, la clé remise la réactive", async () => {
      const org = await connected("CleRetiree");
      const saved = process.env.EINVOICE_CREDENTIALS_KEYS;
      process.env.EINVOICE_CREDENTIALS_KEYS = `k9:${"ef".repeat(32)}`;
      try {
        expect(await service().loadActiveConnection(org.orgId)).toBeNull();

        const row = await getRow(org);
        expect(row.status).toBe("BLOCKED");
        expect(row.lastTestOk).toBe(false);
        expect(row.lastTestErrorCode).toBe("NOT_CONFIGURED");
        // Les identifiants chiffrés restent en base : rien n'est perdu, seule la clé manque.
        expect(row.credentialsCipher).not.toBeNull();
        const dto = (await (await call(org.cookie, "GET", CONNECTION)).json()) as { state: string };
        expect(dto.state).toBe("blocked");
        // Plus ACTIVE : la réclamation d'envoi et le relevé ne reprennent plus la connexion.
        expect(await service().loadActiveCredentials(org.orgId)).toBeNull();
      } finally {
        process.env.EINVOICE_CREDENTIALS_KEYS = saved;
      }

      const retest = await call(org.cookie, "POST", `${CONNECTION}/test`);
      expect(retest.status).toBe(200);
      expect((await getRow(org)).status).toBe("ACTIVE");
      expect(await service().loadActiveCredentials(org.orgId)).toEqual({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    });
  });
});
