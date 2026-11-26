import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakePaAdapter } from "@kessel/einvoicing";
import type { EInvoicingReadinessDto } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { ISSUABLE_SIREN, ISSUABLE_VAT_NUMBER, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

// e2e de l'état de préparation à la facturation électronique (EINV-07, D-11, D-12, D-13) : Postgres réel, faux
// adaptateur du harnais. Les états sont posés par basePrisma, la lecture est celle de l'API.

const CREATE_ORG = "/api/auth/organization/create";
const READINESS = "/api/einvoicing/readiness";

interface TestOrg {
  orgId: string;
  cookie: string;
}

describe("état de préparation à la facturation électronique (real Postgres, faux adaptateur)", () => {
  let app: TestApp;
  const fake = new FakePaAdapter({ connection: { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN } });

  const get = (cookie: string): Promise<Response> => fetch(`${app.baseUrl}${READINESS}`, { headers: { cookie } });
  const readinessOf = async (org: TestOrg): Promise<EInvoicingReadinessDto> => {
    const res = await get(org.cookie);
    expect(res.status).toBe(200);
    return (await res.json()) as EInvoicingReadinessDto;
  };

  async function newOrg(label: string, options: { vatNumber?: boolean } = {}): Promise<TestOrg> {
    const owner = await signup(app, label);
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({
        name: label,
        slug: `${label.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      }),
    });
    expect([200, 201]).toContain(res.status);
    const orgId = ((await res.json()) as { id: string }).id;
    await setActive(app, owner.cookie, orgId);
    await seedIssuableIdentity(app, orgId);
    if (options.vatNumber === false) {
      await app.basePrisma.organization.update({ where: { id: orgId }, data: { vatNumber: null } });
    }
    return { orgId, cookie: owner.cookie };
  }

  beforeAll(async () => {
    app = await bootTestApp({ paPort: fake, disableThrottle: true });
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("bloc identité légale", () => {
    it("tracer : un vendeur NORMAL sans numéro de TVA est à faire, puis fait une fois le numéro posé", async () => {
      // Arrange
      const org = await newOrg("ReadyLegal", { vatNumber: false });

      // Act
      const before = await readinessOf(org);
      await app.basePrisma.organization.update({ where: { id: org.orgId }, data: { vatNumber: ISSUABLE_VAT_NUMBER } });
      const after = await readinessOf(org);

      // Assert
      expect(before.legal.state).toBe("todo");
      expect(before.legal.missing).toEqual(expect.arrayContaining([expect.objectContaining({ scope: "seller", field: "vatNumber" })]));
      expect(after.legal).toEqual({ state: "done", missing: [] });
    });
  });
});
