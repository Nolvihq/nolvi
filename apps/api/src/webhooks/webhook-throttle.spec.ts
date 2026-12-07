import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";

// MD-01 : la limite des routes /api/v1/webhooks est posée sur le contrôleur, pas héritée de l'ordre des modules.
// Test unitaire sans Docker : on lit la métadonnée que @Throttle écrit sur la classe.

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
});
// Better Auth ouvre un pool Postgres et lit l'environnement à l'import : inutile ici.
vi.mock("@nolvi/auth", () => ({ auth: {} }));

import { WebhookController } from "./webhook.controller";

// Noms de métadonnée de @nestjs/throttler : préfixe + nom du throttler (`default`).
const LIMIT_KEY = "THROTTLER:LIMITdefault";
const TTL_KEY = "THROTTLER:TTLdefault";

describe("WebhookController : limite de débit explicite (MD-01)", () => {
  it("fixe 20 requêtes par minute sur le contrôleur", () => {
    expect(Reflect.getMetadata(LIMIT_KEY, WebhookController)).toBe(20);
    expect(Reflect.getMetadata(TTL_KEY, WebhookController)).toBe(60_000);
  });

  it("ne dépend pas de API_RATE_LIMIT_PER_MIN", async () => {
    const previous = process.env.API_RATE_LIMIT_PER_MIN;
    process.env.API_RATE_LIMIT_PER_MIN = "5000";
    try {
      vi.resetModules();
      const { WebhookController: Reloaded } = await import("./webhook.controller");

      expect(Reflect.getMetadata(LIMIT_KEY, Reloaded)).toBe(20);
    } finally {
      if (previous === undefined) delete process.env.API_RATE_LIMIT_PER_MIN;
      else process.env.API_RATE_LIMIT_PER_MIN = previous;
    }
  });
});
