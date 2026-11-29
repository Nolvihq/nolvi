import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";

// Limite de débit des inscriptions en production (plan 04-06, T-04-19, Pitfall 6) : 5 par heure et par IP,
// l'IP venant de X-Forwarded-For (Caddy). `productionAuth` fige NODE_ENV=production avant l'import de
// @kessel/auth : ce fichier a donc son propre boot.

const BOOT_TIMEOUT_MS = 180_000;
const SIGNUP = "/api/auth/sign-up/email";
const PASSWORD = "Sup3r-Secret-Pw!";
const MAX_PER_HOUR = 5;

describe("signup : limite de débit par IP en production", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;

  const signupFrom = async (ip: string, label: string): Promise<number> => {
    const res = await fetch(`${app.baseUrl}${SIGNUP}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify({ name: "Débit", email: `${label}@kessel.example`, password: PASSWORD, acceptTerms: true }),
    });
    return res.status;
  };

  beforeAll(async () => {
    app = await bootTestApp({ productionAuth: true });
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
  });

  it("accepte 5 inscriptions d'une même IP, refuse la 6e en 429 et ne compte pas une autre IP avec la première", async () => {
    const statuses: number[] = [];
    for (let i = 1; i <= MAX_PER_HOUR + 1; i += 1) {
      statuses.push(await signupFrom("203.0.113.10", `ip-a-${i}`));
    }
    const otherIp = await signupFrom("203.0.113.20", "ip-b-1");

    expect(statuses.slice(0, MAX_PER_HOUR)).toEqual(Array(MAX_PER_HOUR).fill(200));
    expect(statuses[MAX_PER_HOUR]).toBe(429);
    expect(otherIp).toBe(200);
  });
});
