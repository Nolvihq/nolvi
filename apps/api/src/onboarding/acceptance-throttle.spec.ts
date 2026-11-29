import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_LEGAL_VERSION } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { signup, type TestApp } from "../test-helpers/time-fixtures";

// POST /api/me/legal-acceptances limité à 10 requêtes par minute (écriture en base à chaque appel).
// Boot dédié, throttle actif : la série de 10 requêtes fausserait les autres specs d'acceptation.

const BOOT_TIMEOUT_MS = 180_000;
const ACCEPT = "/api/me/legal-acceptances";
const LIMIT = 10;

describe("limite de débit de POST /api/me/legal-acceptances", () => {
  let app: TestApp;

  beforeAll(async () => {
    app = await bootTestApp();
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
  });

  it("répond 429 à la 11e requête de la minute, les 10 premières passent", async () => {
    const user = await signup(app, "acc-throttle");
    const post = () =>
      fetch(`${app.baseUrl}${ACCEPT}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: user.cookie },
        body: JSON.stringify({ documents: [{ document: "terms", version: DEFAULT_LEGAL_VERSION }] }),
      });

    const statuses: number[] = [];
    for (let i = 0; i <= LIMIT; i += 1) statuses.push((await post()).status);

    expect(statuses.slice(0, LIMIT)).not.toContain(429);
    expect(statuses[LIMIT]).toBe(429);
  });
});
