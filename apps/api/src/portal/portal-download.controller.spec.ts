import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { SignJWT } from "jose";
import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PortalController } from "./portal.controller";
import { PortalDataService } from "./portal-data.service";

// Route GET /portal/files/:id/download sans base ni Docker : le service de données est un stub, le garde du portail
// est le vrai. Prouve ce que le contrôleur garantit seul : contact et org lus dans le JWT (jamais dans l'URL),
// 404 quand le service ne trouve rien, 401 sans JWT, en-têtes de sécurité. L'isolation par triple WHERE est
// prouvée contre une vraie base par portal-files.spec.ts (Testcontainers).

// PortalDataService importe @nolvi/db, qui exige DATABASE_URL à l'import : le client n'est jamais appelé ici.
vi.mock("@nolvi/db", () => ({ db: {} }));

const SECRET = "test-portal-secret-32chars-minimum-ok";
const FILE_ID = "6f1c1c1e-2b7c-4f43-9a3e-0d9b1f0c7a11";

async function jwtFor(contactId: string, orgId: string): Promise<string> {
  return new SignJWT({ role: "client", contactId, orgId, scope: "client-portal" })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(SECRET));
}

describe("PortalController GET files/:id/download (sans base)", () => {
  let app: INestApplication;
  let baseUrl: string;
  const getFileForDownload = vi.fn();
  const previousSecret = process.env.PORTAL_JWT_SECRET;

  beforeAll(async () => {
    process.env.PORTAL_JWT_SECRET = SECRET;
    const moduleRef = await Test.createTestingModule({
      controllers: [PortalController],
      providers: [{ provide: PortalDataService, useValue: { getFileForDownload } }],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.listen(0, "127.0.0.1");
    baseUrl = await app.getUrl();
  });

  afterAll(async () => {
    await app?.close();
    if (previousSecret === undefined) delete process.env.PORTAL_JWT_SECRET;
    else process.env.PORTAL_JWT_SECRET = previousSecret;
  });

  beforeEach(() => {
    getFileForDownload.mockReset();
  });

  it("sert les octets avec attachment, nosniff et no-store, et lit contact et org dans le JWT", async () => {
    getFileForDownload.mockResolvedValue({
      filename: "Devis été.pdf",
      contentType: "application/pdf",
      stream: Readable.from([Buffer.from("octets")]),
    });
    const res = await fetch(`${baseUrl}/portal/files/${FILE_ID}/download`, {
      headers: { Authorization: `Bearer ${await jwtFor("contact-jwt", "org-jwt")}` },
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("octets");
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toBe(
      `attachment; filename="Devis _t_.pdf"; filename*=UTF-8''Devis%20%C3%A9t%C3%A9.pdf`,
    );
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(getFileForDownload).toHaveBeenCalledWith(FILE_ID, "contact-jwt", "org-jwt");
  });

  it("répond 404 quand le service ne trouve pas le fichier (autre contact, autre org ou inconnu)", async () => {
    getFileForDownload.mockResolvedValue(null);
    const res = await fetch(`${baseUrl}/portal/files/${FILE_ID}/download`, {
      headers: { Authorization: `Bearer ${await jwtFor("contact-y", "org-a")}` },
    });
    expect(res.status).toBe(404);
  });

  it("répond 401 sans JWT et n'interroge pas le service", async () => {
    const res = await fetch(`${baseUrl}/portal/files/${FILE_ID}/download`);
    expect(res.status).toBe(401);
    expect(getFileForDownload).not.toHaveBeenCalled();
  });

  it("répond 401 pour un JWT signé avec un autre secret", async () => {
    const forged = await new SignJWT({ role: "client", contactId: "c", orgId: "o", scope: "client-portal" })
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("another-secret-another-secret-0123456789"));
    const res = await fetch(`${baseUrl}/portal/files/${FILE_ID}/download`, { headers: { Authorization: `Bearer ${forged}` } });
    expect(res.status).toBe(401);
    expect(getFileForDownload).not.toHaveBeenCalled();
  });

  it("ne lit jamais le contact ni l'org dans la requête (paramètres de requête ignorés)", async () => {
    getFileForDownload.mockResolvedValue(null);
    await fetch(`${baseUrl}/portal/files/${FILE_ID}/download?contactId=contact-x&orgId=org-x`, {
      headers: { Authorization: `Bearer ${await jwtFor("contact-jwt", "org-jwt")}` },
    });
    expect(getFileForDownload).toHaveBeenCalledWith(FILE_ID, "contact-jwt", "org-jwt");
  });

  it("sert application/octet-stream quand le type stocké n'est pas dans la liste acceptée à l'envoi", async () => {
    getFileForDownload.mockResolvedValue({
      filename: "page.html",
      contentType: "text/html",
      sizeBytes: 6,
      stream: Readable.from([Buffer.from("<b>x</b>")]),
    });
    const res = await fetch(`${baseUrl}/portal/files/${FILE_ID}/download`, {
      headers: { Authorization: `Bearer ${await jwtFor("contact-jwt", "org-jwt")}` },
    });
    await res.arrayBuffer().catch(() => undefined);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment;/);
  });

  it("n'annonce pas de Content-Length quand la taille n'est pas connue", async () => {
    getFileForDownload.mockResolvedValue({
      filename: "a.pdf",
      contentType: "application/pdf",
      stream: Readable.from([Buffer.from("octets")]),
    });
    const res = await fetch(`${baseUrl}/portal/files/${FILE_ID}/download`, {
      headers: { Authorization: `Bearer ${await jwtFor("contact-jwt", "org-jwt")}` },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBeNull();
    expect(await res.text()).toBe("octets");
  });

  it.each([["x"], ["not-a-uuid"], ["..%2F..%2Fetc%2Fpasswd"], ["1234"], ["%00"]])(
    "un identifiant mal formé (%s) répond 404, jamais 500, sans interroger le service",
    async (id) => {
      const res = await fetch(`${baseUrl}/portal/files/${id}/download`, {
        headers: { Authorization: `Bearer ${await jwtFor("contact-jwt", "org-jwt")}` },
      });

      expect(res.status).toBe(404);
      expect(getFileForDownload).not.toHaveBeenCalled();
    },
  );
});
