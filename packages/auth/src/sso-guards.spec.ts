import { SSO_PROVIDER_ID_PATTERN } from "@nolvi/shared";
import { describe, expect, it } from "vitest";
import { AUTH_MESSAGES } from "./auth-messages.i18n";
import { APIError } from "better-auth/api";
import { decideSsoRequest, isUnverifiedProviderRefusal, ssoGuards } from "./sso-guards";

const SAML_REFUSED = { status: "FORBIDDEN", message: "SAML_UNAVAILABLE" };
const ID_REQUIRED = { status: "BAD_REQUEST", message: "SSO_PROVIDER_ID_REQUIRED" };

describe("decideSsoRequest : routes SAML (D7)", () => {
  const cases: [string, string][] = [
    ["ACS paramétrée", "/sso/saml2/sp/acs/:providerId"],
    ["ACS d'un fournisseur", "/sso/saml2/sp/acs/acme"],
    ["déconnexion unique SLO", "/sso/saml2/sp/slo/x"],
    ["déconnexion SAML", "/sso/saml2/logout/x"],
    ["métadonnées du SP", "/sso/saml2/sp/metadata"],
  ];

  it.each(cases)("%s est refusée", (_label, path) => {
    expect(decideSsoRequest(path, {})).toEqual(SAML_REFUSED);
  });

  it("samlConfig refusé à l'enregistrement", () => {
    expect(decideSsoRequest("/sso/register", { samlConfig: {} })).toEqual(SAML_REFUSED);
  });

  it("samlConfig refusé à la mise à jour", () => {
    expect(decideSsoRequest("/sso/update-provider", { samlConfig: {} })).toEqual(SAML_REFUSED);
  });

  it("oidcConfig accepté à l'enregistrement", () => {
    expect(decideSsoRequest("/sso/register", { oidcConfig: {} })).toBeNull();
  });
});

describe("decideSsoRequest : /sign-in/sso par identifiant seulement (D5)", () => {
  const accepted: [string, unknown][] = [
    ["identifiant et retour", { providerId: "acme", callbackURL: "/" }],
    ["identifiant, retour et retour d'erreur", { providerId: "acme", callbackURL: "/", errorCallbackURL: "/login?sso=failed" }],
    ["clé interdite mais undefined", { providerId: "acme", email: undefined }],
  ];

  it.each(accepted)("%s passe", (_label, body) => {
    expect(decideSsoRequest("/sign-in/sso", body)).toBeNull();
  });

  const refused: [string, unknown][] = [
    ["domaine seul", { domain: "nolvi.test", callbackURL: "/" }],
    ["email seul", { email: "alice@nolvi.test", callbackURL: "/" }],
    ["slug d'organisation seul", { organizationSlug: "acme", callbackURL: "/" }],
    ["identifiant plus email", { providerId: "acme", email: "alice@nolvi.test" }],
    ["identifiant plus domaine", { providerId: "acme", domain: "nolvi.test" }],
    ["identifiant plus slug", { providerId: "acme", organizationSlug: "acme" }],
    ["identifiant trop court", { providerId: "AC" }],
    ["identifiant en majuscules", { providerId: "ACME" }],
    ["identifiant numérique", { providerId: 42 }],
    ["identifiant vide", { providerId: "" }],
    ["corps nul", null],
    ["corps absent", undefined],
    ["corps chaîne", "acme"],
    ["corps tableau", ["acme"]],
    ["portées", { providerId: "acme", callbackURL: "/", errorCallbackURL: "/e", scopes: ["offline_access"] }],
    ["paramètres additionnels", { providerId: "acme", additionalParams: {} }],
    ["inscription demandée", { providerId: "acme", requestSignUp: true }],
    ["indice de connexion", { providerId: "acme", loginHint: "x" }],
    ["retour des nouveaux comptes", { providerId: "acme", newUserCallbackURL: "/" }],
  ];

  it.each(refused)("%s est refusé", (_label, body) => {
    expect(decideSsoRequest("/sign-in/sso", body)).toEqual(ID_REQUIRED);
  });

  it("providerType saml est refusé comme SAML", () => {
    expect(decideSsoRequest("/sign-in/sso", { providerId: "acme", providerType: "saml" })).toEqual(SAML_REFUSED);
  });
});

describe("decideSsoRequest : barre oblique finale", () => {
  it("ne fait pas sortir /sign-in/sso/ de la garde", () => {
    expect(decideSsoRequest("/sign-in/sso/", { domain: "nolvi.test" })).toEqual(ID_REQUIRED);
  });

  it("ne fait pas sortir une route SAML terminée par une barre de la garde", () => {
    expect(decideSsoRequest("/sso/saml2/sp/metadata/", {})).toEqual(SAML_REFUSED);
  });

  it("ne fait pas sortir /sso/register/ de la garde", () => {
    expect(decideSsoRequest("/sso/register/", { samlConfig: {} })).toEqual(SAML_REFUSED);
  });
});

describe("decideSsoRequest : chemins hors périmètre", () => {
  it.each(["/sign-up/email", "/sso/callback/:providerId", "/sign-in/email", "/sso/callback/acme"])("%s n'est pas filtré", (path) => {
    expect(decideSsoRequest(path, { email: "a@b.c" })).toBeNull();
  });
});

describe("isUnverifiedProviderRefusal (D9, IN-01)", () => {
  it("reconnaît le 401 du plugin pour un fournisseur non prouvé", () => {
    expect(isUnverifiedProviderRefusal(new APIError("UNAUTHORIZED", { message: "Provider domain has not been verified" }))).toBe(true);
  });

  it.each([
    ["un autre 401", new APIError("UNAUTHORIZED", { message: "Invalid session" })],
    ["le même texte sous un autre statut", new APIError("FORBIDDEN", { message: "Provider domain has not been verified" })],
    ["une erreur ordinaire", new Error("Provider domain has not been verified")],
    ["une réponse sans erreur", { url: "https://idp.test/authorize", redirect: true }],
    ["rien", undefined],
  ])("ignore %s", (_label, returned) => {
    expect(isUnverifiedProviderRefusal(returned)).toBe(false);
  });
});

describe("ssoGuards", () => {
  it("expose un crochet before et un crochet after nommés nolvi-sso-guards", () => {
    expect(ssoGuards.id).toBe("nolvi-sso-guards");
    expect(ssoGuards.hooks.before).toHaveLength(1);
    expect(ssoGuards.hooks.after).toHaveLength(1);
  });

  it.each([
    ["/sign-in/sso", true],
    ["/sign-in/sso/", true],
    ["/sso/callback/acme", false],
    ["/sign-in/email", false],
  ])("le filtre du crochet after pour %s vaut %s", (path, expected) => {
    const matcher = ssoGuards.hooks.after[0]?.matcher as (ctx: { path?: string }) => boolean;

    expect(matcher({ path })).toBe(expected);
  });

  it.each([
    ["/sign-in/sso", true],
    ["/sso/register", true],
    ["/sso/saml2/sp/acs/acme", true],
    ["/sign-in/email", false],
    ["/sign-up/email", false],
    ["/ssofoo", false],
  ])("le filtre du crochet pour %s vaut %s", (path, expected) => {
    const matcher = ssoGuards.hooks.before[0]?.matcher as (ctx: { path?: string }) => boolean;

    expect(matcher({ path })).toBe(expected);
  });
});

describe("SSO_PROVIDER_ID_PATTERN (D5)", () => {
  it.each(["abc", "a".repeat(32), "acme-2", "123", "a-b"])("accepte %s", (id) => {
    expect(SSO_PROVIDER_ID_PATTERN.test(id)).toBe(true);
  });

  it.each(["ab", "a".repeat(33), "Acme", "ac_me", "ac.me", "ac me", "", "acme\n"])("refuse %j", (id) => {
    expect(SSO_PROVIDER_ID_PATTERN.test(id)).toBe(false);
  });
});

describe("messages des refus SSO", () => {
  it.each(["SAML_UNAVAILABLE", "SSO_PROVIDER_ID_REQUIRED"] as const)("%s existe en français et en anglais", (code) => {
    expect(AUTH_MESSAGES.fr[code]).toBeTruthy();
    expect(AUTH_MESSAGES.en[code]).toBeTruthy();
  });
});
