import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakePaAdapter, type PaConnectionTestResult } from "@kessel/einvoicing";
import { bootTestApp } from "../test-app";
import { ISSUABLE_SIREN, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

// e2e de la connexion à la plateforme agréée (EINV-01, D-05, A-16) : Postgres réel, aucun appel réseau.
// Le faux adaptateur répond ce que la spec lui dicte ; les identifiants envoyés sont reconnaissables pour prouver
// qu'aucun corps de réponse ne les renvoie.

const KEYRING = `k1:${"ab".repeat(32)}`;
const CLIENT_ID = "client-id-sentinelle-7f3a";
const CLIENT_SECRET = "secret-sentinelle-9d41c2";
const CREATE_ORG = "/api/auth/organization/create";
const CONNECTION = "/api/einvoicing/connection";

// Faux dont le résultat du test de connexion change d'un cas à l'autre.
class ScriptedPa extends FakePaAdapter {
  result: PaConnectionTestResult = { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN };
  async testConnection(): Promise<PaConnectionTestResult> {
    return this.result;
  }
}

interface TestOrg {
  orgId: string;
  cookie: string;
}

describe("connexion à la plateforme agréée (real Postgres, faux adaptateur)", () => {
  let app: TestApp;
  const pa = new ScriptedPa();

  const call = (cookie: string, method: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method,
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  async function newOrg(label: string): Promise<TestOrg> {
    const owner = await signup(app, label);
    const res = await call(owner.cookie, "POST", CREATE_ORG, {
      name: label,
      slug: `${label.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    });
    expect([200, 201]).toContain(res.status);
    const orgId = ((await res.json()) as { id: string }).id;
    await setActive(app, owner.cookie, orgId);
    await seedIssuableIdentity(app, orgId);
    return { orgId, cookie: owner.cookie };
  }

  beforeAll(async () => {
    app = await bootTestApp({ env: { EINVOICE_CREDENTIALS_KEYS: KEYRING }, paPort: pa });
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("tracer : PUT connecte, GET relit l'état sans secret, la base ne garde que le chiffré", async () => {
    // Arrange
    pa.result = { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN };
    const org = await newOrg("TracerOrg");

    // Act
    const put = await call(org.cookie, "PUT", CONNECTION, { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    const putText = await put.text();
    const get = await call(org.cookie, "GET", CONNECTION);
    const getText = await get.text();

    // Assert
    expect(put.status).toBe(200);
    expect(get.status).toBe(200);
    const dto = JSON.parse(getText) as Record<string, unknown>;
    expect(dto).toMatchObject({ state: "connected", env: "sandbox", companySiren: ISSUABLE_SIREN, orgSiren: ISSUABLE_SIREN });
    for (const text of [putText, getText]) {
      expect(text).not.toContain(CLIENT_ID);
      expect(text).not.toContain(CLIENT_SECRET);
    }

    const row = await app.basePrisma.eInvoiceConnection.findUniqueOrThrow({ where: { orgId: org.orgId } });
    expect(row.status).toBe("ACTIVE");
    expect(row.credentialsKeyId).toBe("k1");
    expect(row.credentialsCipher).toBeTruthy();
    expect(row.credentialsCipher).not.toContain(CLIENT_SECRET);
    expect(row.credentialsCipher).not.toBe(CLIENT_SECRET);
    expect(row.activatedAt).not.toBeNull();
  });
});
