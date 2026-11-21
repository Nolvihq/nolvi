import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { signUpVerified, TEST_PASSWORD, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { downloadFreshExport, NO_ROWS, orgIdOf, orgNameOf, postDeletion, rowCounts } from "./deletion-fixtures";

// e2e suppression d'organisation (RGPD-02, D-16, D-17) : Postgres réel, stockage objet en mémoire, SMTP simulé.
// Un seul boot (`smtp: true` impose son propre fichier : les options d'auth sont figées à l'import).

const BOOT_TIMEOUT_MS = 180_000;
const CONTACTS = "/api/contacts";

describe("e2e suppression d'organisation (RGPD-02, tracer — real PG)", () => {
  let app: TestApp;
  let survivor: SignedUp;
  let survivorOrgId: string;

  const createContact = (cookie: string, label: string) =>
    fetch(`${app.baseUrl}${CONTACTS}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: label, email: `${label}-${Date.now()}@example.com` }),
    });

  beforeAll(async () => {
    app = await bootTestApp({ smtp: true });
    survivor = await signUpVerified(app, "del-survivor");
    survivorOrgId = await orgIdOf(app, survivor.userId);
    expect((await createContact(survivor.cookie, "survivor-contact")).status).toBe(201);
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
  });

  it("(a) l'owner supprime son org et son compte après export téléchargé et double confirmation : 204, plus rien", async () => {
    const owner = await signUpVerified(app, "del-owner");
    const orgId = await orgIdOf(app, owner.userId);
    expect((await createContact(owner.cookie, "client")).status).toBe(201);
    await downloadFreshExport(app, owner.cookie);
    const orgName = await orgNameOf(app, orgId);
    const before = await rowCounts(app, orgId, owner.userId);
    expect(before.organization).toBe(1);
    expect(before.contact).toBe(1);
    expect(before.user).toBe(1);

    const res = await postDeletion(app, owner.cookie, { password: TEST_PASSWORD, orgName, keepInvoices: true });

    expect(res.status).toBe(204);
    expect(await rowCounts(app, orgId, owner.userId)).toEqual(NO_ROWS);
    expect((await fetch(`${app.baseUrl}${CONTACTS}`, { headers: { cookie: owner.cookie } })).status).toBe(401);
    expect((await signInAttempt(owner)).status).not.toBe(200);
  });

  it("(b) une org vide (sans facture ni fichier) se supprime aussi", async () => {
    const owner = await signUpVerified(app, "del-empty");
    const orgId = await orgIdOf(app, owner.userId);
    await downloadFreshExport(app, owner.cookie);

    const res = await postDeletion(app, owner.cookie, {
      password: TEST_PASSWORD,
      orgName: await orgNameOf(app, orgId),
      keepInvoices: true,
    });

    expect(res.status).toBe(204);
    expect(await rowCounts(app, orgId, owner.userId)).toEqual(NO_ROWS);
  });

  it("une autre org, son compte et sa session restent intacts", async () => {
    const survivorRows = await rowCounts(app, survivorOrgId, survivor.userId);

    expect(survivorRows.organization).toBe(1);
    expect(survivorRows.member).toBe(1);
    expect(survivorRows.contact).toBe(1);
    expect(survivorRows.user).toBe(1);
    expect(survivorRows.session).toBeGreaterThan(0);
    expect((await fetch(`${app.baseUrl}${CONTACTS}`, { headers: { cookie: survivor.cookie } })).status).toBe(200);
  });

  function signInAttempt(user: SignedUp): Promise<Response> {
    return fetch(`${app.baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: user.email, password: user.password }),
    });
  }
});
