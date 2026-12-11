import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";

// Limite de débit de la connexion SSO en production (plan 02.2-04, T-02.2-20, RESEARCH Pitfall 9) : 20 requêtes par
// minute et par IP sur /sign-in/sso et sur /sso/callback/*, car chacune appelle le fournisseur d'identité (jetons,
// jwks, userinfo). L'IP vient de X-Forwarded-For (Caddy). `productionAuth` fige NODE_ENV=production avant l'import de
// @nolvi/auth : ce fichier a donc son propre boot.

const BOOT_TIMEOUT_MS = 180_000;
const MAX_PER_MINUTE = 20;
const UNKNOWN_PROVIDER = "inconnu-rl";

describe("SSO : limite de débit par IP en production", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;

  const signInFrom = async (ip: string): Promise<number> => {
    const res = await fetch(`${app.baseUrl}/api/auth/sign-in/sso`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify({ providerId: UNKNOWN_PROVIDER, callbackURL: "/" }),
    });
    return res.status;
  };

  const callbackFrom = async (ip: string): Promise<number> => {
    const res = await fetch(`${app.baseUrl}/api/auth/sso/callback/${UNKNOWN_PROVIDER}?code=x&state=y`, {
      redirect: "manual",
      headers: { "x-forwarded-for": ip },
    });
    return res.status;
  };

  beforeAll(async () => {
    app = await bootTestApp({ productionAuth: true });
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
  });

  it("laisse passer 20 connexions d'une même IP, refuse la 21e en 429 et ne compte pas une autre IP avec la première", async () => {
    const statuses: number[] = [];
    for (let i = 1; i <= MAX_PER_MINUTE + 1; i += 1) {
      statuses.push(await signInFrom("203.0.113.30"));
    }
    const otherIp = await signInFrom("203.0.113.31");

    expect(statuses.slice(0, MAX_PER_MINUTE)).not.toContain(429);
    expect(statuses[MAX_PER_MINUTE]).toBe(429);
    expect(otherIp).not.toBe(429);
  });

  it("laisse passer 20 retours d'une même IP, refuse le 21e en 429", async () => {
    const statuses: number[] = [];
    for (let i = 1; i <= MAX_PER_MINUTE + 1; i += 1) {
      statuses.push(await callbackFrom("203.0.113.40"));
    }

    expect(statuses.slice(0, MAX_PER_MINUTE)).not.toContain(429);
    expect(statuses[MAX_PER_MINUTE]).toBe(429);
  });
});
