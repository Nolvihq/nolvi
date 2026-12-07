import { afterAll, beforeAll, afterEach, describe, expect, it, vi } from "vitest";
import { bootTestApp } from "../test-app";
import { signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { startFakeOidcIdp, type FakeOidcIdp } from "../test-helpers/fake-oidc-idp";
import { addSoleMember, registerTestProvider, ssoSignIn } from "../test-helpers/sso-flow";

// WR-03 (revue 02.2) : un refus à la connexion SSO ne dit jamais pourquoi dans l'URL (D5). Chaque refus de politique
// redirige avec le même code `sso_refused`, sans description ; la raison précise ne vit que dans le journal serveur,
// sans email. Vrai flux contre le faux fournisseur d'identité, Postgres réel.

const PROVIDER_ID = "refus";
const DOMAIN = "nolvi.test";
const REFUSED_CODE = "sso_refused";
const DEV_TRUSTED_ORIGINS = "http://localhost:5173,http://localhost:5174";
const BOOT_TIMEOUT_MS = 180_000;

async function orgIdOf(app: TestApp, userId: string): Promise<string> {
  const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
    SELECT "organizationId" FROM member WHERE "userId" = ${userId} ORDER BY "createdAt" ASC LIMIT 1`;
  return rows[0].organizationId;
}

function freshEmail(label: string): string {
  return `${label}+${Date.now()}-${Math.random().toString(36).slice(2)}@nolvi.test`;
}

function redirectParams(location: string): URLSearchParams {
  return new URL(location, "http://localhost").searchParams;
}

describe("e2e refus SSO : un seul code public (WR-03, D5)", () => {
  let idp: FakeOidcIdp;
  let app: TestApp;
  let ownerA: SignedUp;
  let ownerB: SignedUp;
  let orgA: string;
  const warnings = vi.spyOn(console, "warn");

  function configure(config: { domain?: string; jitEnabled?: boolean; jitRole?: string }): Promise<unknown> {
    return app.auth.api.updateSSOProvider({
      headers: new Headers({ cookie: ownerA.cookie }),
      body: { providerId: PROVIDER_ID, ...config },
    } as never);
  }

  function loggedLines(): string {
    return warnings.mock.calls.map((call) => call.map(String).join(" ")).join("\n");
  }

  async function expectGenericRefusal(location: string, cookie: string): Promise<void> {
    const params = redirectParams(location);
    expect(location).toContain("/login?sso=failed");
    expect(params.get("error")).toBe(REFUSED_CODE);
    expect(params.has("error_description")).toBe(false);
    expect(location).not.toContain("sso_not_a_member");
    expect(location).not.toContain("sso_jit");
    expect(location).not.toContain("sso_domain");
    expect(cookie).toBe("");
  }

  beforeAll(async () => {
    idp = await startFakeOidcIdp();
    app = await bootTestApp({
      env: { BETTER_AUTH_TRUSTED_ORIGINS: `${DEV_TRUSTED_ORIGINS},${idp.origin}` },
    });
    ownerA = await signup(app, "refus-owner-a");
    ownerB = await signup(app, "refus-owner-b");
    orgA = await orgIdOf(app, ownerA.userId);
    await registerTestProvider(app, ownerA.cookie, { idp, providerId: PROVIDER_ID, organizationId: orgA, domains: [DOMAIN] });
  }, BOOT_TIMEOUT_MS);

  afterEach(async () => {
    warnings.mockClear();
    await configure({ domain: DOMAIN, jitEnabled: false, jitRole: "viewer" });
  });

  afterAll(async () => {
    warnings.mockRestore();
    await app?.stop();
    await idp?.stop();
  });

  it("un compte d'une autre org : même code, la raison (non-membre) est journalisée sans l'email", async () => {
    idp.setUser({ sub: "idp-refus-b", email: ownerB.email, name: "B", email_verified: true });

    const result = await ssoSignIn(app, { providerId: PROVIDER_ID });

    await expectGenericRefusal(result.location, result.cookie);
    expect(loggedLines()).toContain("sso_not_a_member");
    expect(loggedLines()).not.toContain(ownerB.email);
  });

  it("un inconnu quand la création à la volée est fermée : même code", async () => {
    idp.setUser({ sub: "idp-refus-jit", email: freshEmail("refus-jit"), name: "Inconnu" });

    const result = await ssoSignIn(app, { providerId: PROVIDER_ID });

    await expectGenericRefusal(result.location, result.cookie);
    expect(loggedLines()).toContain("sso_jit_disabled");
  });

  it("un domaine hors liste : même code", async () => {
    idp.setUser({ sub: "idp-refus-domain", email: "quelquun@autre.test", name: "Autre" });

    const result = await ssoSignIn(app, { providerId: PROVIDER_ID });

    await expectGenericRefusal(result.location, result.cookie);
    expect(loggedLines()).toContain("sso_domain_not_allowed");
  });

  it("un membre retiré, retrouvé par son compte SSO : même code", async () => {
    await configure({ jitEnabled: true });
    const email = freshEmail("refus-removed");
    idp.setUser({ sub: "idp-refus-removed", email, name: "Retiré" });
    const created = await ssoSignIn(app, { providerId: PROVIDER_ID });
    expect(created.location).not.toContain("sso=failed");
    await app.auth.api.removeMember({
      headers: new Headers({ cookie: ownerA.cookie }),
      body: { memberIdOrEmail: email, organizationId: orgA },
    } as never);

    const again = await ssoSignIn(app, { providerId: PROVIDER_ID });

    await expectGenericRefusal(again.location, again.cookie);
  });

  it("un membre légitime n'est pas refusé", async () => {
    const member = await signup(app, "refus-member");
    await addSoleMember(app, ownerA.cookie, orgA, member.userId, "member");
    idp.setUser({ sub: "idp-refus-member", email: member.email, name: "Membre", email_verified: true });

    const result = await ssoSignIn(app, { providerId: PROVIDER_ID });

    expect(result.location).not.toContain("sso=failed");
    expect(result.cookie).not.toBe("");
  });
});
