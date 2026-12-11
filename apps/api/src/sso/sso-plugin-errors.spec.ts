import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { APIError } from "better-auth/api";
import { bootTestApp } from "../test-app";
import { setActive, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { startFakeOidcIdp, type FakeOidcIdp } from "../test-helpers/fake-oidc-idp";

// WR-05 (revue 02.2) : une erreur du plugin que Nolvi ne sait pas nommer n'atteint jamais le client avec son texte brut.
// Le service la rend sous une clé i18n générique (traduite par le filtre global) et ne journalise que son nom et son code.
// Les trois écritures (création, modification, suppression) sont couvertes : l'appel du plugin est remplacé par une
// erreur au texte reconnaissable, sans équivalent dans le catalogue.

const SSO_PATH = "/api/orgs/me/sso";
const RAW_PLUGIN_TEXT = "RAW plugin text: SSO provider registration is disabled";
const DEV_TRUSTED_ORIGINS = "http://localhost:5173,http://localhost:5174";
const BOOT_TIMEOUT_MS = 180_000;

function genericTexts(): string[] {
  return (["fr", "en"] as const).map((language) => {
    const url = new URL(`../i18n/${language}/api.json`, import.meta.url);
    return (JSON.parse(readFileSync(fileURLToPath(url), "utf8")) as { sso: { generic: string } }).sso.generic;
  });
}

describe("e2e erreurs inconnues du plugin SSO : texte générique traduit (WR-05)", () => {
  let idp: FakeOidcIdp;
  let app: TestApp;
  let owner: SignedUp;

  const send = (method: string, body?: unknown) =>
    fetch(`${app.baseUrl}${SSO_PATH}`, {
      method,
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const createBody = () => ({
    providerId: "erreurs",
    issuer: idp.issuer,
    clientId: idp.client.clientId,
    clientSecret: idp.client.clientSecret,
    domains: ["nolvi.test"],
    jitEnabled: false,
    jitRole: "viewer",
  });

  async function expectGeneric(res: Response): Promise<void> {
    const text = await res.text();
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(text).not.toContain(RAW_PLUGIN_TEXT);
    expect(genericTexts()).toContain((JSON.parse(text) as { message: string }).message);
  }

  beforeAll(async () => {
    idp = await startFakeOidcIdp();
    app = await bootTestApp({
      env: { BETTER_AUTH_TRUSTED_ORIGINS: `${DEV_TRUSTED_ORIGINS},${idp.origin}` },
    });
    owner = await signup(app, "erreurs-owner");
    const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
      SELECT "organizationId" FROM member WHERE "userId" = ${owner.userId} LIMIT 1`;
    await setActive(app, owner.cookie, rows[0].organizationId);
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.stop();
    await idp?.stop();
  });

  it("création : l'erreur inconnue du plugin devient le texte générique", async () => {
    const spy = vi.spyOn(app.auth.api, "registerSSOProvider").mockRejectedValue(new APIError("BAD_REQUEST", { message: RAW_PLUGIN_TEXT }));
    try {
      await expectGeneric(await send("POST", createBody()));
    } finally {
      spy.mockRestore();
    }
  });

  it("modification : l'erreur inconnue du plugin devient le texte générique", async () => {
    expect((await send("POST", createBody())).status).toBe(201);
    const spy = vi.spyOn(app.auth.api, "updateSSOProvider").mockRejectedValue(new APIError("FORBIDDEN", { message: RAW_PLUGIN_TEXT }));
    try {
      await expectGeneric(await send("PATCH", { jitEnabled: true }));
    } finally {
      spy.mockRestore();
    }
  });

  it("suppression : l'erreur inconnue du plugin devient le texte générique, le fournisseur reste", async () => {
    const spy = vi.spyOn(app.auth.api, "deleteSSOProvider").mockRejectedValue(new APIError("INTERNAL_SERVER_ERROR", { message: RAW_PLUGIN_TEXT }));
    try {
      await expectGeneric(await send("DELETE"));
    } finally {
      spy.mockRestore();
    }
    const read = (await (await send("GET")).json()) as { provider: { providerId: string } | null };
    expect(read.provider?.providerId).toBe("erreurs");
  });
});
