import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACCOUNT_ERROR_CODE } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { signup, TEST_PASSWORD, type TestApp } from "../test-helpers/time-fixtures";
import { codeOf, orgIdOf, postDeletion } from "./deletion-fixtures";

// POST /api/orgs/me/deletion : 5 requêtes par 15 minutes et par utilisateur (la route vérifie un mot de passe et
// détruit tout : une session volée ne doit pas pouvoir le deviner). Boot dédié, throttle actif : les autres specs
// de suppression l'ont désactivé (leurs séries de refus dépassent 5 requêtes par utilisateur).

const BOOT_TIMEOUT_MS = 180_000;
const LIMIT = 5;
const AGENCY = "agence";

describe("limite de débit de POST /api/orgs/me/deletion (RGPD-02, T-04-71)", () => {
  let app: TestApp;

  beforeAll(async () => {
    app = await bootTestApp();
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
  });

  const ownerOfNamedOrg = async (label: string) => {
    const owner = await signup(app, label);
    const orgId = await orgIdOf(app, owner.userId);
    await app.basePrisma.organization.update({ where: { id: orgId }, data: { name: AGENCY } });
    return { owner, orgId };
  };

  it("répond 429 à la 6e requête de l'utilisateur, même avec le bon mot de passe, et l'org reste en place", async () => {
    const { owner, orgId } = await ownerOfNamedOrg("del-throttle-a");
    const wrong = { password: "Wr0ng-Password!", orgName: AGENCY, keepInvoices: true };

    const statuses: number[] = [];
    for (let i = 0; i < LIMIT; i += 1) statuses.push((await postDeletion(app, owner.cookie, wrong)).status);
    const blocked = await postDeletion(app, owner.cookie, { ...wrong, password: TEST_PASSWORD });

    expect(statuses).toEqual(Array(LIMIT).fill(403));
    expect(blocked.status).toBe(429);
    expect(await blocked.text()).not.toContain(TEST_PASSWORD);
    expect(await app.basePrisma.organization.count({ where: { id: orgId } })).toBe(1);
  });

  it("compte par utilisateur, pas par adresse : un autre owner de la même adresse n'est pas limité", async () => {
    const { owner } = await ownerOfNamedOrg("del-throttle-b");

    const res = await postDeletion(app, owner.cookie, { password: "Wr0ng-Password!", orgName: AGENCY, keepInvoices: true });

    expect(res.status).toBe(403);
    expect(await codeOf(res)).toBe(ACCOUNT_ERROR_CODE.INVALID_PASSWORD);
  });
});
