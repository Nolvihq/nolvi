import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { createMcpApiKey, createTestOrg } from "../test-helpers/mcp-client";
import { signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";

// e2e INT-02 : limite de débit par clé sur une route v1 enregistrée dans AppModule (V1_APP_CONTROLLERS).
//
// Fichier à part : la limite est lue à l'import du contrôleur et au boot, un seul boot par fichier.
// AppModule a son propre ThrottlerModule non nommé (limite 20, throttler `default`) : le @Throttle({ default })
// du contrôleur le surcharge, la limite par clé vient donc de API_RATE_LIMIT_PER_MIN et non de la valeur 20.
const LIMIT = 3;
const WEBHOOK_LIMIT = 20;

interface Envelope {
  success: boolean;
  error?: { code: string; message: string };
}

describe("e2e limite de débit de GET /api/v1/invoices (INT-02, spike A6)", () => {
  let app: TestApp;
  let owner: SignedUp;
  let orgId: string;

  function get(key: string, path: string): Promise<Response> {
    return fetch(`${app.baseUrl}${path}`, { headers: { Authorization: `Bearer ${key}` } });
  }

  beforeAll(async () => {
    process.env.API_RATE_LIMIT_PER_MIN = String(LIMIT);
    app = await bootTestApp();
    owner = await signup(app, "thr-owner");
    orgId = await createTestOrg(app, owner.cookie, "ThrOrg");
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("la quatrième requête d'une même clé répond 429 avec Retry-After et le code rate_limited", async () => {
    // Arrange
    const { key } = await createMcpApiKey(app, orgId, owner.userId);

    // Act
    const statuses: number[] = [];
    let last: Response | undefined;
    for (let i = 0; i <= LIMIT; i++) {
      last = await get(key, "/api/v1/invoices");
      statuses.push(last.status);
    }

    // Assert
    expect(statuses.slice(0, LIMIT).every((status) => status === 200)).toBe(true);
    expect(last?.status).toBe(429);
    expect(last?.headers.get("retry-after")).toBeTruthy();
    expect(((await last?.json()) as Envelope).error?.code).toBe("rate_limited");
  });

  it("le compteur est propre à chaque clé : une seconde clé n'est pas bloquée", async () => {
    // Arrange
    const first = await createMcpApiKey(app, orgId, owner.userId);
    const second = await createMcpApiKey(app, orgId, owner.userId);
    for (let i = 0; i <= LIMIT; i++) await get(first.key, "/api/v1/invoices");

    // Act
    const res = await get(second.key, "/api/v1/invoices");

    // Assert
    expect(res.status).toBe(200);
  });

  it("les routes webhooks ont leur limite fixe de 20 par minute, indépendante de API_RATE_LIMIT_PER_MIN (MD-01)", async () => {
    // Arrange : la limite des autres routes est 3 dans ce fichier
    const { key } = await createMcpApiKey(app, orgId, owner.userId);

    // Act
    const statuses: number[] = [];
    for (let i = 0; i <= WEBHOOK_LIMIT; i++) statuses.push((await get(key, "/api/v1/webhooks")).status);

    // Assert : 20 réponses 200 (plus que LIMIT), puis 429
    expect(statuses.slice(0, WEBHOOK_LIMIT).every((status) => status === 200)).toBe(true);
    expect(statuses[WEBHOOK_LIMIT]).toBe(429);
  });

  it("spike A6 : le compteur de /api/v1/deals n'est pas partagé avec celui de /api/v1/invoices", async () => {
    // Arrange : trois lectures de deals épuisent la limite de cette clé sur la route des deals
    const { key } = await createMcpApiKey(app, orgId, owner.userId);
    for (let i = 0; i < LIMIT; i++) expect((await get(key, "/api/v1/deals")).status).toBe(200);

    // Act
    const res = await get(key, "/api/v1/invoices");

    // Assert : 200 observé. Le stockage du limiteur clé son compteur par route (contrôleur et méthode) et par clé,
    // pas par module : V1Module et AppModule ne partagent donc aucun compteur pour une même clé. La limite vaut
    // par clé et par route, jamais plus que API_RATE_LIMIT_PER_MIN sur une même route (T-02.1-24, accepté).
    expect(res.status).toBe(200);
  });
});
