import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";

// e2e INT-05 — GET /api/v1/openapi.json sert la spec OpenAPI écrite à la main, sans clé.
//
// Prouve :
//  - Sans Authorization ni cookie -> 200, application/json, Cache-Control public, corps identique au fichier du dépôt,
//    sauf `servers` : l'adresse publique de l'instance (BETTER_AUTH_URL) remplace le gabarit {baseUrl} (LO-03).
//  - La spec est en OpenAPI 3.1 et décrit sa propre route.
//  - Une valeur Bearer invalide ne change rien : la route ignore les clés.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const SPEC_PATH = resolve(ROOT, "docs/api/openapi.v1.json");

describe("e2e /api/v1/openapi.json (INT-05 : spec publique sans clé)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;

  beforeAll(async () => {
    app = await bootTestApp();
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("sans Authorization ni cookie -> 200 JSON, Cache-Control public, corps égal au fichier docs/api/openapi.v1.json avec l'adresse de l'instance", async () => {
    const res = await fetch(`${app.baseUrl}/api/v1/openapi.json`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type") ?? "").toContain("application/json");
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");

    const body = (await res.json()) as unknown;
    const fichier = JSON.parse(readFileSync(SPEC_PATH, "utf8")) as unknown;
    expect(body).toEqual({
      ...(fichier as object),
      servers: [{ url: new URL(process.env.BETTER_AUTH_URL as string).origin, description: "This Nolvi instance" }],
    });
  });

  it("le document est en OpenAPI 3.1 et décrit /api/v1/openapi.json", async () => {
    const res = await fetch(`${app.baseUrl}/api/v1/openapi.json`);
    const body = (await res.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(body.openapi.startsWith("3.1")).toBe(true);
    expect(Object.keys(body.paths)).toContain("/api/v1/openapi.json");
  });

  it("une valeur Bearer invalide répond quand même 200", async () => {
    const res = await fetch(`${app.baseUrl}/api/v1/openapi.json`, {
      headers: { authorization: "Bearer nolvi_live_invalide" },
    });
    expect(res.status).toBe(200);
  });
});
