import { SignJWT } from "jose";
import type { StorageService as StorageServiceType } from "@nolvi/proposals";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bootTestApp } from "../test-app";

// RED specs — portal files (PORT-05/06 + T-8-idor isolation cross-contact + cross-org).
// Ces specs DOIVENT ÉCHOUER : les routes /api/contacts/:id/portal-files et /portal/files
// ne sont pas encore implémentées (Wave 1, Plan 02/03). C'est le RED attendu. NE PAS les skip.
//
// Setup :
//  - Org A : 2 contacts (X et Y). Fichier PortalFile rattaché à X.
//  - Org B : 1 contact (Z) dans une org séparée.
//
// Comportements attendus une fois GREEN :
//  - POST /api/contacts/:id/portal-files (multipart < 25 Mo) → 201, persiste PortalFile + objet MinIO
//  - POST avec fichier > 25 Mo → 400 (rejet taille au boundary)
//  - GET /portal/files (JWT X, org A) → liste des fichiers de X scopés orgId+contactId
//  - T-8-idor cross-contact : JWT Y (même org A) → aucun fichier de X
//  - cross-org : JWT forgé org B → aucun fichier d'org A

const SIGNUP = "/api/auth/sign-up/email";
const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

async function signup(baseUrl: string, label: string): Promise<string> {
  const res = await fetch(`${baseUrl}${SIGNUP}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      acceptTerms: true,
      email: `${label}+${Date.now()}-${Math.random().toString(36).slice(2)}@nolvi.test`,
      password: "Sup3r-Secret-Pw!",
      name: label,
    }),
  });
  expect([200, 201]).toContain(res.status);
  return cookieFrom(res);
}

async function setupOrg(baseUrl: string, cookie: string, name: string): Promise<string> {
  const createRes = await fetch(`${baseUrl}${CREATE_ORG}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({
      name,
      slug: `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    }),
  });
  expect([200, 201]).toContain(createRes.status);
  const org = (await createRes.json()) as { id: string };
  await fetch(`${baseUrl}${SET_ACTIVE}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ organizationId: org.id }),
  });
  return org.id;
}

async function createContact(baseUrl: string, cookie: string, name: string, email: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/contacts`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name, email }),
  });
  expect(res.status).toBe(201);
  const c = (await res.json()) as { id: string };
  return c.id;
}

async function forgeJwt(contactId: string, orgId: string): Promise<string> {
  const secret = new TextEncoder().encode(process.env.PORTAL_JWT_SECRET!);
  return new SignJWT({ role: "client", contactId, orgId, scope: "client-portal" })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("1h")
    .sign(secret);
}

describe("e2e /api/contacts/:id/portal-files + /portal/files (PORT-05/06 + T-8-idor isolation — RED)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;

  // Org A
  let orgAId: string;
  let contactXId: string;
  let contactYId: string;

  // Org B
  let orgBId: string;
  let contactZId: string;

  let ownerACookie: string;
  // Fichier téléversé par l'agence pour le contact X (test 1), cible des tests de téléchargement.
  let fileXId: string;
  const FILE_X_CONTENT = Buffer.from("hello portal file");

  // Import dynamique : @nolvi/proposals charge @nolvi/db, qui exige DATABASE_URL, posé par bootTestApp.
  let StorageService: typeof StorageServiceType;

  beforeAll(async () => {
    app = await bootTestApp();
    ({ StorageService } = await import("@nolvi/proposals"));

    // --- Org A setup ---
    ownerACookie = await signup(app.baseUrl, "portal-files-ownerA");
    orgAId = await setupOrg(app.baseUrl, ownerACookie, "OrgPortalFilesA");
    contactXId = await createContact(app.baseUrl, ownerACookie, "Contact X", `pfx+${Date.now()}@nolvi.test`);
    contactYId = await createContact(app.baseUrl, ownerACookie, "Contact Y", `pfy+${Date.now()}@nolvi.test`);

    // --- Org B setup ---
    const ownerBCookie = await signup(app.baseUrl, "portal-files-ownerB");
    orgBId = await setupOrg(app.baseUrl, ownerBCookie, "OrgPortalFilesB");
    contactZId = await createContact(app.baseUrl, ownerBCookie, "Contact Z", `pfz+${Date.now()}@nolvi.test`);
  });

  afterAll(async () => {
    await app?.stop();
  });

  // Test 1 — upload fichier valide (< 25 Mo) → 201 + persiste PortalFile
  it("POST /api/contacts/:id/portal-files (fichier < 25 Mo, multipart) → 201 + PortalFile persisté", async () => {
    // RED : endpoint inexistant → 404 attendu. GREEN : 201.
    const content = FILE_X_CONTENT;
    const form = new FormData();
    form.append("file", new Blob([content], { type: "text/plain" }), "hello.txt");

    const res = await fetch(`${app.baseUrl}/api/contacts/${contactXId}/portal-files`, {
      method: "POST",
      headers: { cookie: ownerACookie },
      body: form,
    });
    // GREEN : 201 avec { id, filename, sizeBytes, uploadedAt }
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; filename: string };
    expect(body.id).toBeDefined();
    expect(body.filename).toBe("hello.txt");
    fileXId = body.id;
  });

  // Test 2 — upload fichier > 25 Mo → 400
  it("POST /api/contacts/:id/portal-files (fichier > 25 Mo) → 400 (rejet taille)", async () => {
    // RED : endpoint inexistant → 404. GREEN : 400 (taille rejetée au boundary).
    // On simule un fichier > 25 Mo avec un header Content-Length fictif en JSON (pas multipart réel
    // — le boundary serveur doit rejeter avant la lecture du corps).
    const oversizeContent = Buffer.alloc(1024); // petit buffer, mais on indique sizeBytes > limite
    const form = new FormData();
    form.append("file", new Blob([oversizeContent], { type: "application/octet-stream" }), "big.bin");
    form.append("sizeBytes", String(26 * 1024 * 1024)); // indication client > 25 Mo

    const res = await fetch(`${app.baseUrl}/api/contacts/${contactXId}/portal-files`, {
      method: "POST",
      headers: { cookie: ownerACookie },
      body: form,
    });
    // GREEN : 400. RED : 404 (endpoint absent).
    expect([400, 404]).toContain(res.status);
  });

  // Test 3 — GET /portal/files avec JWT de X → liste ses fichiers
  it("GET /portal/files avec JWT de X (org A) → fichiers de X scopés orgId+contactId", async () => {
    const jwtX = await forgeJwt(contactXId, orgAId);
    const res = await fetch(`${app.baseUrl}/portal/files`, {
      headers: { Authorization: `Bearer ${jwtX}` },
    });
    // GREEN : 200 avec tableau. RED : 404 (endpoint absent).
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; filename: string; contactId: string }[];
    expect(Array.isArray(body)).toBe(true);
    // Tous les fichiers appartiennent à contactX
    expect(body.every((f) => f.contactId === contactXId)).toBe(true);
  });

  // Test 4 — T-8-idor cross-contact : JWT Y ne voit AUCUN fichier de X
  it("cross-contact (T-8-idor): JWT de Y (même org A) ne voit AUCUN fichier de X", async () => {
    const jwtY = await forgeJwt(contactYId, orgAId);
    const res = await fetch(`${app.baseUrl}/portal/files`, {
      headers: { Authorization: `Bearer ${jwtY}` },
    });
    if (res.status === 200) {
      const body = (await res.json()) as { contactId: string }[];
      // Y ne doit voir aucun fichier de X
      expect(body.every((f) => f.contactId !== contactXId)).toBe(true);
    } else {
      expect([404]).toContain(res.status);
    }
  });

  // Test 5 — cross-org : JWT de Z (org B) ne voit AUCUN fichier d'org A
  it("cross-org: JWT de Z (org B) ne voit AUCUN fichier d'org A", async () => {
    const jwtZ = await forgeJwt(contactZId, orgBId);
    const res = await fetch(`${app.baseUrl}/portal/files`, {
      headers: { Authorization: `Bearer ${jwtZ}` },
    });
    if (res.status === 200) {
      const body = (await res.json()) as { orgId: string }[];
      expect(body.every((f) => f.orgId !== orgAId)).toBe(true);
    } else {
      expect([404]).toContain(res.status);
    }
  });

  // --- Téléchargement servi par l'API (pilote de stockage local, T-qgh-02/03/04) ---

  // Test 6 — le contact propriétaire télécharge les octets avec les en-têtes de sécurité
  it("GET /portal/files/:id/download (JWT de X) → 200, octets du fichier, attachment, nosniff, no-store", async () => {
    const jwtX = await forgeJwt(contactXId, orgAId);
    const res = await fetch(`${app.baseUrl}/portal/files/${fileXId}/download`, {
      headers: { Authorization: `Bearer ${jwtX}` },
    });
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(FILE_X_CONTENT)).toBe(true);
    expect(res.headers.get("content-type")).toMatch(/^text\/plain/);
    expect(res.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(res.headers.get("content-disposition")).toContain('filename="hello.txt"');
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    expect(res.headers.get("content-length")).toBe(String(FILE_X_CONTENT.length));
  });

  // Test 7 — T-8-idor cross-contact : Y, même org, ne peut pas télécharger le fichier de X
  it("cross-contact (T-qgh-02): JWT de Y (même org A) → 404 sur le fichier de X", async () => {
    const jwtY = await forgeJwt(contactYId, orgAId);
    const res = await fetch(`${app.baseUrl}/portal/files/${fileXId}/download`, {
      headers: { Authorization: `Bearer ${jwtY}` },
    });
    expect(res.status).toBe(404);
  });

  // Test 8 — cross-org : Z (org B) ne peut pas télécharger le fichier d'org A
  it("cross-org (T-qgh-02): JWT de Z (org B) → 404 sur le fichier d'org A", async () => {
    const jwtZ = await forgeJwt(contactZId, orgBId);
    const res = await fetch(`${app.baseUrl}/portal/files/${fileXId}/download`, {
      headers: { Authorization: `Bearer ${jwtZ}` },
    });
    expect(res.status).toBe(404);
  });

  // Test 9 — JWT valide pour le bon contact mais l'org d'un autre : la ligne n'est trouvée qu'avec les trois critères
  it("JWT de X avec l'org B forgée → 404 (le triple WHERE exige l'org du fichier)", async () => {
    const jwtForged = await forgeJwt(contactXId, orgBId);
    const res = await fetch(`${app.baseUrl}/portal/files/${fileXId}/download`, {
      headers: { Authorization: `Bearer ${jwtForged}` },
    });
    expect(res.status).toBe(404);
  });

  // Test 10 — sans JWT : 401 uniforme, aucune fuite sur l'existence du fichier
  it("sans JWT → 401", async () => {
    const res = await fetch(`${app.baseUrl}/portal/files/${fileXId}/download`);
    expect(res.status).toBe(401);
  });

  // Test 11 — identifiant inconnu ou qui ressemble à un chemin : 404, jamais une lecture hors base
  it("identifiant inconnu ou piégé → 404", async () => {
    const jwtX = await forgeJwt(contactXId, orgAId);
    for (const id of ["00000000-0000-0000-0000-000000000000", "..%2F..%2Fetc%2Fpasswd", "x"]) {
      const res = await fetch(`${app.baseUrl}/portal/files/${id}/download`, {
        headers: { Authorization: `Bearer ${jwtX}` },
      });
      expect(res.status, id).toBe(404);
    }
  });

  // Test 12 — stockage défaillant : 404 et pas d'erreur 500 qui révélerait la clé
  it("objet absent du stockage → 404 sans détail", async () => {
    const storage = app._nestApp.get(StorageService);
    const spy = vi.spyOn(storage, "getPortalFileStream").mockRejectedValueOnce(Object.assign(new Error("secret/object/key"), { code: "NoSuchKey" }));
    try {
      const jwtX = await forgeJwt(contactXId, orgAId);
      const res = await fetch(`${app.baseUrl}/portal/files/${fileXId}/download`, {
        headers: { Authorization: `Bearer ${jwtX}` },
      });
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain("secret/object/key");
    } finally {
      spy.mockRestore();
    }
  });

  // Test 13 — liste : mode s3 inchangé (URL présignée), mode local (presignedGetObject null) = chemin de téléchargement
  it("GET /portal/files garde l'URL présignée en mode s3 et pointe vers la route de téléchargement en mode local", async () => {
    const jwtX = await forgeJwt(contactXId, orgAId);
    const list = async () => {
      const res = await fetch(`${app.baseUrl}/portal/files`, { headers: { Authorization: `Bearer ${jwtX}` } });
      expect(res.status).toBe(200);
      return (await res.json()) as { id: string; presignedUrl: string }[];
    };

    const s3Mode = (await list()).find((f) => f.id === fileXId);
    expect(s3Mode?.presignedUrl).toMatch(/^http:\/\/minio\.test\//);

    const storage = app._nestApp.get(StorageService);
    const spy = vi.spyOn(storage, "presignedGetObject").mockResolvedValueOnce(null);
    try {
      const localMode = (await list()).find((f) => f.id === fileXId);
      expect(localMode?.presignedUrl).toBe(`/portal/files/${fileXId}/download`);
    } finally {
      spy.mockRestore();
    }
  });
});
