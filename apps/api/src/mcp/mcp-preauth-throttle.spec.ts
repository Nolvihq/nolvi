import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { createMcpApiKey, createTestOrg, mcpPost } from "../test-helpers/mcp-client";
import { signup, type TestApp } from "../test-helpers/time-fixtures";

// WR-03 : /mcp est limité par IP AVANT l'authentification. Limite par connexion = 3 -> limite par IP = 30
// (facteur 10) : au-delà, 429 même avec un jeton invalide, avant toute lecture de base ou vérification JWKS.
// La variable est posée avant le boot : @Throttle la lit au chargement du contrôleur.

const PER_CONNECTION_LIMIT = 3;
const PRE_AUTH_LIMIT = PER_CONNECTION_LIMIT * 10;
const TOOLS_LIST = { jsonrpc: "2.0", id: 1, method: "tools/list" };

describe("e2e /mcp : limite par IP avant authentification (WR-03)", () => {
  let app: TestApp;
  const saved = process.env.API_RATE_LIMIT_PER_MIN;

  beforeAll(async () => {
    process.env.API_RATE_LIMIT_PER_MIN = String(PER_CONNECTION_LIMIT);
    app = await bootTestApp();
  });

  afterAll(async () => {
    await app?.stop();
    if (saved === undefined) delete process.env.API_RATE_LIMIT_PER_MIN;
    else process.env.API_RATE_LIMIT_PER_MIN = saved;
  });

  it("un flot de jetons invalides finit en 429, après avoir reçu des 401", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < PRE_AUTH_LIMIT + 5; i += 1) {
      statuses.push((await mcpPost(app, "jeton-invalide", TOOLS_LIST)).status);
    }

    expect(statuses.slice(0, PRE_AUTH_LIMIT).every((status) => status === 401)).toBe(true);
    expect(statuses.slice(PRE_AUTH_LIMIT).every((status) => status === 429)).toBe(true);
  });

  it("la limite par connexion authentifiée reste en place, sur son propre compteur", async () => {
    const owner = await signup(app, "preauth-owner");
    const orgId = await createTestOrg(app, owner.cookie, "PreAuthOrg");
    const apiKey = await createMcpApiKey(app, orgId, owner.userId);

    // L'IP locale a déjà épuisé son compteur pré-authentification : même une clé valide est refusée en 429.
    expect((await mcpPost(app, apiKey.key, TOOLS_LIST)).status).toBe(429);
  });
});
