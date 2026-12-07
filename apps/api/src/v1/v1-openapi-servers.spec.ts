import { describe, expect, it, vi } from "vitest";

// LO-03 : GET /api/v1/openapi.json annonce l'adresse publique de l'instance (BETTER_AUTH_URL), pas le gabarit
// `https://nolvi.example.com` du fichier du dépôt. Test unitaire sans Docker.

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
});
vi.mock("@nolvi/auth", () => ({ auth: {} }));

import openApiDocument from "../../../../docs/api/openapi.v1.json";
import { V1OpenApiController } from "./v1-openapi.controller";

type Served = { servers: Array<{ url: string; variables?: unknown }>; paths: unknown; openapi: string };

function served(publicUrl: string | undefined): Served {
  const previous = process.env.BETTER_AUTH_URL;
  if (publicUrl === undefined) delete process.env.BETTER_AUTH_URL;
  else process.env.BETTER_AUTH_URL = publicUrl;
  try {
    return new V1OpenApiController().document() as unknown as Served;
  } finally {
    if (previous === undefined) delete process.env.BETTER_AUTH_URL;
    else process.env.BETTER_AUTH_URL = previous;
  }
}

describe("GET /api/v1/openapi.json : serveur annoncé (LO-03)", () => {
  it("annonce l'origine de BETTER_AUTH_URL et supprime le gabarit {baseUrl}", () => {
    const doc = served("https://crm.agence.fr");

    expect(doc.servers).toEqual([{ url: "https://crm.agence.fr", description: "This Nolvi instance" }]);
  });

  it.each([
    ["https://crm.agence.fr/", "https://crm.agence.fr"],
    ["https://crm.agence.fr/chemin?x=1", "https://crm.agence.fr"],
    ["http://localhost:3000", "http://localhost:3000"],
  ])("normalise %s en %s", (configured, origin) => {
    expect(served(configured).servers[0]?.url).toBe(origin);
  });

  it.each([undefined, "", "pas une url", "javascript:alert(1)"])("%j : garde le gabarit du fichier", (configured) => {
    expect(served(configured).servers).toEqual((openApiDocument as unknown as Served).servers);
  });

  it("ne change rien d'autre dans le document", () => {
    const doc = served("https://crm.agence.fr");

    expect(doc.openapi).toBe((openApiDocument as unknown as Served).openapi);
    expect(doc.paths).toEqual((openApiDocument as unknown as Served).paths);
  });
});
