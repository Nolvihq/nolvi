import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { cookieFrom, signup } from "./time-fixtures";

// Preuve du harnais (plan 04-02) : modes explicites, route de harnais de création d'org,
// restauration de l'env à stop() (T-04-06). Un seul bootTestApp par fichier.

const CREATE_ORG = "/api/auth/organization/create";
const GET_SESSION = "/api/auth/get-session";
const SENTINEL = "sentinel-before-boot";

describe("harnais de test : modes, route de création d'org, restauration d'env", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let stopped = false;
  let cookie: string;

  beforeAll(async () => {
    process.env.SIGNUP_MODE = SENTINEL;
    app = await bootTestApp();
  });

  afterAll(async () => {
    if (!stopped) await app.stop();
  });

  const createOrg = (headers: Record<string, string>, body: Record<string, unknown>) =>
    fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });

  const activeOrgId = async (): Promise<string | null | undefined> => {
    const res = await fetch(`${app.baseUrl}${GET_SESSION}`, { headers: { cookie } });
    const body = (await res.json()) as { session: { activeOrganizationId?: string | null } };
    return body.session.activeOrganizationId;
  };

  it("(a) démarre en mode ouvert sans SMTP et un signup avec acceptTerms renvoie une session", async () => {
    expect(process.env.SIGNUP_MODE).toBe("open");
    expect(process.env.SMTP_HOST).toBeUndefined();
    const res = await fetch(`${app.baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        acceptTerms: true,
        email: `harness+${Date.now()}@kessel.test`,
        password: "Sup3r-Secret-Pw!",
        name: "harness",
      }),
    });
    expect(res.status).toBe(200);
    expect(cookieFrom(res)).toContain("session_token");
  });

  it("(b) la route de harnais crée l'org et l'active sur la session", async () => {
    cookie = (await signup(app, "harness-owner")).cookie;
    const res = await createOrg({ cookie }, { name: "Harness Org", slug: `harness-${Date.now()}` });
    expect(res.status).toBe(200);
    const org = (await res.json()) as { id: string };
    expect(org.id).toBeTruthy();
    expect(await activeOrgId()).toBe(org.id);
  });

  it("(b) keepCurrentActiveOrganization garde l'org active", async () => {
    const before = await activeOrgId();
    const res = await createOrg(
      { cookie },
      { name: "Second Org", slug: `harness-2-${Date.now()}`, keepCurrentActiveOrganization: true },
    );
    expect(res.status).toBe(200);
    const second = (await res.json()) as { id: string };
    expect(second.id).not.toBe(before);
    expect(await activeOrgId()).toBe(before);
  });

  it("(b) sans cookie la route répond 401", async () => {
    const res = await createOrg({}, { name: "Nope", slug: `nope-${Date.now()}` });
    expect(res.status).toBe(401);
  });

  it("(c) stop() restaure l'env d'avant le démarrage", async () => {
    await app.stop();
    stopped = true;
    expect(process.env.SIGNUP_MODE).toBe(SENTINEL);
    delete process.env.SIGNUP_MODE;
  });
});
