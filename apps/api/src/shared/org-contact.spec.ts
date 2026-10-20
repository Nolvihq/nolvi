import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { setActive, signup } from "../test-helpers/time-fixtures";

// D-03 / D-08 : resolveOrgContactEmail = Organization.contactEmail uniquement, aucun repli sur l'owner.

const CREATE_ORG = "/api/auth/organization/create";

describe("resolveOrgContactEmail (real Postgres)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let orgId: string;
  let ownerEmail: string;
  let resolveOrgContactEmail: (orgId: string) => Promise<string | null>;

  beforeAll(async () => {
    app = await bootTestApp();
    ({ resolveOrgContactEmail } = await import("./org-contact"));
    const owner = await signup(app, "contact-owner");
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({
        name: "ContactOrg",
        slug: `contact-org-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      }),
    });
    expect([200, 201]).toContain(res.status);
    orgId = ((await res.json()) as { id: string }).id;
    await setActive(app, owner.cookie, orgId);
    ownerEmail = owner.email;
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("sans contactEmail -> null, jamais l'email de l'owner", async () => {
    const result = await resolveOrgContactEmail(orgId);
    expect(result).toBeNull();
    expect(result).not.toBe(ownerEmail);
  });

  it("avec contactEmail -> cette valeur", async () => {
    await app.basePrisma.organization.update({ where: { id: orgId }, data: { contactEmail: "contact@agence.fr" } });
    expect(await resolveOrgContactEmail(orgId)).toBe("contact@agence.fr");
  });

  it("org inconnue -> null", async () => {
    expect(await resolveOrgContactEmail("org-inexistante")).toBeNull();
  });
});
