import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACCOUNT_ERROR_CODE, type AccessStateDto, type OrgExportDto } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { signIn, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";

// e2e TermsGuard (RGPD-03, option b) — Postgres réel. La version courante des CGU varie par process.env entre
// deux requêtes (relue à chaque requête) : lever la version met tous les comptes existants « en attente ».

const BOOT_TIMEOUT_MS = 180_000;
const NEW_VERSION = "2027-01-01";
const POLL_INTERVAL_MS = 200;
const POLL_TIMEOUT_MS = 30_000;
const CONTACTS = "/api/contacts";
const EXPORTS = "/api/orgs/me/exports";

describe("e2e TermsGuard : 403 TERMS_PENDING sur les routes à session (RGPD-03 — real PG)", () => {
  let app: TestApp;
  let savedTermsVersion: string | undefined;
  let owner: SignedUp;
  let apiKey: string;
  let doneExportId: string;

  const get = (path: string, cookie?: string, headers: Record<string, string> = {}) =>
    fetch(`${app.baseUrl}${path}`, { headers: { ...(cookie ? { cookie } : {}), ...headers } });
  const send = (method: string, path: string, cookie: string | undefined, body?: unknown) =>
    fetch(`${app.baseUrl}${path}`, {
      method,
      headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const codeOf = async (res: Response): Promise<string | undefined> => ((await res.json()) as { code?: string }).code;
  const withPendingTerms = async <T>(run: () => Promise<T>): Promise<T> => {
    process.env.LEGAL_TERMS_VERSION = NEW_VERSION;
    try {
      return await run();
    } finally {
      if (savedTermsVersion === undefined) delete process.env.LEGAL_TERMS_VERSION;
      else process.env.LEGAL_TERMS_VERSION = savedTermsVersion;
    }
  };
  const waitForExportDone = async (cookie: string, exportId: string): Promise<void> => {
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    for (;;) {
      const list = (await (await get(EXPORTS, cookie)).json()) as { rgpd: OrgExportDto[] };
      const found = list.rgpd.find((item) => item.id === exportId);
      if (found?.status === "DONE") return;
      if (found?.status === "FAILED" || Date.now() > deadline) throw new Error(`export ${exportId} non terminé`);
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  };

  beforeAll(async () => {
    savedTermsVersion = process.env.LEGAL_TERMS_VERSION;
    process.env.API_RATE_LIMIT_PER_MIN = "1000";
    app = await bootTestApp({ disableThrottle: true });
    owner = await signup(app, "terms-owner");
    const keyRes = await send("POST", "/api/settings/api-keys", owner.cookie, { name: "terms-key" });
    expect(keyRes.status).toBe(201);
    apiKey = ((await keyRes.json()) as { key: string }).key;
    const created = await send("POST", EXPORTS, owner.cookie);
    expect(created.status).toBe(202);
    doneExportId = ((await created.json()) as OrgExportDto).id;
    await waitForExportDone(owner.cookie, doneExportId);
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    if (savedTermsVersion === undefined) delete process.env.LEGAL_TERMS_VERSION;
    else process.env.LEGAL_TERMS_VERSION = savedTermsVersion;
    await app?.stop();
  });

  it("un compte à jour accède aux routes métier", async () => {
    expect((await get(CONTACTS, owner.cookie)).status).toBe(200);
  });

  it("un compte avec des CGU en attente reçoit 403 TERMS_PENDING en lecture comme en écriture", async () => {
    await withPendingTerms(async () => {
      const read = await get(CONTACTS, owner.cookie);
      const write = await send("POST", CONTACTS, owner.cookie, { name: "Client", email: "client@example.com" });

      expect(read.status).toBe(403);
      expect(await codeOf(read)).toBe(ACCOUNT_ERROR_CODE.TERMS_PENDING);
      expect(write.status).toBe(403);
      expect(await codeOf(write)).toBe(ACCOUNT_ERROR_CODE.TERMS_PENDING);
    });
    expect((await get(CONTACTS, owner.cookie)).status).toBe(200);
  });

  it("le refus TERMS_PENDING est rendu en français par défaut et en anglais avec Accept-Language: en, même code", async () => {
    await withPendingTerms(async () => {
      const fr = await get(CONTACTS, owner.cookie);
      const en = await get(CONTACTS, owner.cookie, { "accept-language": "en" });
      const frBody = (await fr.json()) as { code?: string; message?: string; i18nKey?: string };
      const enBody = (await en.json()) as { code?: string; message?: string; i18nKey?: string };

      expect(fr.status).toBe(403);
      expect(frBody.message).toBe("Acceptez la version en vigueur des conditions d'utilisation pour continuer.");
      expect(en.status).toBe(403);
      expect(enBody.code).toBe(ACCOUNT_ERROR_CODE.TERMS_PENDING);
      expect(enBody.message).toBe("Accept the current version of the terms of use to continue.");
      expect(enBody).not.toHaveProperty("i18nKey");
    });
  });

  it("sans session, la réponse reste 401 (le guard passe après l'authentification)", async () => {
    await withPendingTerms(async () => {
      expect((await get(CONTACTS)).status).toBe(401);
    });
  });

  it("l'état d'accès, l'acceptation, la déconnexion et l'export RGPD restent ouverts avec des CGU en attente", async () => {
    const user = await signup(app, "terms-exempt");
    const exportOwner = owner;

    await withPendingTerms(async () => {
      const access = await get("/api/me/access", user.cookie);
      expect(access.status).toBe(200);
      expect(((await access.json()) as AccessStateDto).pendingTerms).toEqual([{ document: "terms", version: NEW_VERSION }]);

      expect((await get(EXPORTS, exportOwner.cookie)).status).toBe(200);
      const download = await get(`${EXPORTS}/${doneExportId}/download`, exportOwner.cookie);
      expect(download.status).toBe(200);
      await download.arrayBuffer();
      const request = await send("POST", EXPORTS, exportOwner.cookie);
      expect(request.status).toBe(202);
      await waitForExportDone(exportOwner.cookie, ((await request.json()) as OrgExportDto).id);

      const signOut = await send("POST", "/api/auth/sign-out", user.cookie, {});
      expect(signOut.status).toBe(200);
    });
  });

  it("l'acceptation de la version courante lève le blocage", async () => {
    const user = await signup(app, "terms-accept");

    await withPendingTerms(async () => {
      expect((await get(CONTACTS, user.cookie)).status).toBe(403);

      const accepted = await send("POST", "/api/me/legal-acceptances", user.cookie, {
        documents: [{ document: "terms", version: NEW_VERSION }],
      });
      expect(accepted.status).toBe(200);

      expect((await get(CONTACTS, user.cookie)).status).toBe(200);
    });
  });

  it("une nouvelle connexion avec des CGU en attente reste bloquée sur les routes métier", async () => {
    const user = await signup(app, "terms-relogin");

    await withPendingTerms(async () => {
      const cookie = await signIn(app, user.email, user.password);
      expect((await get(CONTACTS, cookie)).status).toBe(403);
    });
  });

  it("les clés d'API /api/v1 et les routes publiques ne sont pas touchées, même avec le cookie d'un compte en attente", async () => {
    await withPendingTerms(async () => {
      const v1 = await get("/api/v1/deals", owner.cookie, { Authorization: `Bearer ${apiKey}` });
      const v1KeyOnly = await get("/api/v1/deals", undefined, { Authorization: `Bearer ${apiKey}` });
      const publicConfig = await get("/api/public/signup-config", owner.cookie);
      const legal = await get("/api/public/legal/cgu", owner.cookie);
      const health = await get("/health", owner.cookie);

      expect(v1.status).toBe(200);
      expect(v1KeyOnly.status).toBe(200);
      expect(publicConfig.status).toBe(200);
      expect(legal.status).not.toBe(403);
      expect(health.status).toBe(200);
    });
  });
});
