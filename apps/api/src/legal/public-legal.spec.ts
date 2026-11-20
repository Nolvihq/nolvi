import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_LEGAL_VERSION, type LegalDocumentDto } from "@kessel/shared";
import { bootTestApp } from "../test-app";

// GET /api/public/legal/:slug (plan 04-12) : textes légaux publics, sans session. Postgres réel.
// Un seul boot ; les cas changent process.env entre deux requêtes, restauré en afterAll.

const BOOT_TIMEOUT_MS = 180_000;
const TOUCHED_ENV = ["LEGAL_TERMS_VERSION", "LEGAL_PRIVACY_VERSION"];

describe("GET /api/public/legal/:slug", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  const saved = new Map<string, string | undefined>();

  const read = async (slug: string): Promise<{ status: number; body: Record<string, unknown> }> => {
    const res = await fetch(`${app.baseUrl}/api/public/legal/${slug}`);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  beforeAll(async () => {
    app = await bootTestApp();
    for (const key of TOUCHED_ENV) saved.set(key, process.env[key]);
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("sert les CGU modèles sans session, avec leur version et la mention de relecture", async () => {
    const { status, body } = await read("cgu");
    const dto = body as unknown as LegalDocumentDto;

    expect(status).toBe(200);
    expect(dto.document).toBe("terms");
    expect(dto.title).toBe("Conditions d'utilisation");
    expect(dto.version).toBe(DEFAULT_LEGAL_VERSION);
    expect(dto.isTemplate).toBe(true);
    expect(dto.processors).toBeNull();
    expect(dto.markdown).toContain("juriste");
  });

  it("répond 404 pour un slug inconnu", async () => {
    const { status } = await read("inconnu");

    expect(status).toBe(404);
  });

  it("suit la version de l'env à chaque requête", async () => {
    process.env.LEGAL_TERMS_VERSION = "2026-12-01";

    const { body } = await read("cgu");

    expect(body.version).toBe("2026-12-01");
  });
});
