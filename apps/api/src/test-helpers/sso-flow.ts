import { expect } from "vitest";
import type { FakeOidcIdp } from "./fake-oidc-idp";
import { addMember, cookieFrom, type TestApp } from "./time-fixtures";

// Helpers e2e de la connexion unique (SSO) : enregistrement d'un fournisseur côté serveur et parcours complet de
// redirections du navigateur, cookies compris. Postgres réel, plugin réel, seul le fournisseur d'identité est le faux.

export const SSO_ERROR_CALLBACK_URL = "/login?sso=failed";

/**
 * Ajoute un membre dont l'organisation du fournisseur est la seule : l'inscription lui a donné une org
 * personnelle, qu'on supprime pour représenter un compte tel qu'une instance en produit (une seule organisation par
 * compte). La liaison SSO refuse tout membre d'une autre organisation (H1).
 */
export async function addSoleMember(
  app: TestApp,
  ownerCookie: string,
  orgId: string,
  userId: string,
  role: "member" | "viewer",
): Promise<void> {
  await addMember(app, ownerCookie, orgId, userId, role);
  const others = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
    SELECT "organizationId" FROM member WHERE "userId" = ${userId} AND "organizationId" <> ${orgId}`;
  await app.basePrisma.$executeRaw`DELETE FROM member WHERE "userId" = ${userId} AND "organizationId" <> ${orgId}`;
  for (const { organizationId } of others) {
    await app.basePrisma.$executeRaw`DELETE FROM organization WHERE id = ${organizationId}`;
  }
}

export interface TestProviderOptions {
  idp: FakeOidcIdp;
  providerId: string;
  organizationId: string;
  domains: string[];
  jitEnabled?: boolean;
  jitRole?: string;
  trustIdpEmail?: boolean;
  /** Faux : le fournisseur reste non prouvé (D9). Par défaut les domaines sont marqués prouvés par la fixture. */
  domainVerified?: boolean;
}

export interface RegisteredTestProvider {
  providerId: string;
  redirectURI: string;
}

/** Enregistre un fournisseur par l'API serveur, avec la même configuration OIDC que le contrôleur du propriétaire. */
export async function registerTestProvider(
  app: TestApp,
  ownerCookie: string,
  opts: TestProviderOptions,
): Promise<RegisteredTestProvider> {
  const result = (await app.auth.api.registerSSOProvider({
    headers: new Headers({ cookie: ownerCookie }),
    body: {
      providerId: opts.providerId,
      issuer: opts.idp.issuer,
      domain: opts.domains.join(","),
      organizationId: opts.organizationId,
      oidcConfig: {
        clientId: opts.idp.client.clientId,
        clientSecret: opts.idp.client.clientSecret,
        pkce: true,
        scopes: ["openid", "email", "profile"],
      },
      jitEnabled: opts.jitEnabled,
      jitRole: opts.jitRole,
      trustIdpEmail: opts.trustIdpEmail,
    },
  } as never)) as unknown as RegisteredTestProvider;
  // D9 : le plugin enregistre `domainVerified: false` ; les specs dont le sujet n'est pas la preuve partent d'un fournisseur prouvé.
  if (opts.domainVerified !== false) await markProviderDomainVerified(app, opts.providerId);
  return result;
}

export interface SsoSignInResult {
  /** Statut de la réponse du retour (callback) : 302 attendu. */
  status: number;
  /** Cible de la redirection finale : callbackURL en cas de succès, errorCallbackURL en cas de refus. */
  location: string;
  /** Cookies de session posés par le retour ; chaîne vide quand aucune session n'a été ouverte. */
  cookie: string;
}

/**
 * Raccourci de fixture (D9) : marque les domaines du fournisseur comme prouvés, sans passer par le DNS. Réservé aux specs
 * dont le sujet n'est pas la preuve de domaine ; seul `sso-domain-verification.spec.ts` parcourt le vrai chemin.
 */
export async function markProviderDomainVerified(app: TestApp, providerId: string): Promise<void> {
  const { adapter } = await app.auth.$context;
  await adapter.update({
    model: "ssoProvider",
    where: [{ field: "providerId", value: providerId }],
    update: { domainVerified: true },
  });
}

export interface SsoSignInStartResult {
  status: number;
  /** Cookies posés par le départ ; chaîne vide quand rien n'est posé. */
  cookie: string;
}

/** Départ seul de la connexion (POST /sign-in/sso) : rend le statut sans rien affirmer, pour observer un refus 401. */
export async function ssoSignInStart(app: TestApp, opts: { providerId: string }): Promise<SsoSignInStartResult> {
  const start = await fetch(`${app.baseUrl}/api/auth/sign-in/sso`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ providerId: opts.providerId, callbackURL: "/", errorCallbackURL: SSO_ERROR_CALLBACK_URL }),
  });
  return { status: start.status, cookie: cookieFrom(start) };
}

/**
 * Parcours du navigateur : POST /sign-in/sso, passage chez le fournisseur sans suivi automatique, puis retour sur
 * l'API avec les cookies d'état posés au départ. L'origine http://localhost du retour est réécrite vers le port du harnais.
 */
export async function ssoSignIn(
  app: TestApp,
  opts: { providerId: string; errorCallbackURL?: string; beforeCallback?: () => Promise<void> },
): Promise<SsoSignInResult> {
  const start = await fetch(`${app.baseUrl}/api/auth/sign-in/sso`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      providerId: opts.providerId,
      callbackURL: "/",
      errorCallbackURL: opts.errorCallbackURL ?? SSO_ERROR_CALLBACK_URL,
    }),
  });
  expect(start.status).toBe(200);
  const { url } = (await start.json()) as { url: string; redirect: boolean };
  const stateCookie = cookieFrom(start);

  const authorize = await fetch(url, { redirect: "manual" });
  expect(authorize.status).toBe(302);
  const back = new URL(authorize.headers.get("location") ?? "");
  // Change l'état entre le départ et le retour : observe le contrôle propre au retour (D9).
  await opts.beforeCallback?.();
  const callback = await fetch(`${app.baseUrl}${back.pathname}${back.search}`, {
    redirect: "manual",
    headers: { cookie: stateCookie },
  });
  const cookie = cookieFrom(callback);
  return {
    status: callback.status,
    location: callback.headers.get("location") ?? "",
    cookie: /session_token=[^;\s]+/.test(cookie) ? cookie : "",
  };
}
