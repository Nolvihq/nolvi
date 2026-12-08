import { describe, expect, it } from "vitest";
import { SSO_ERROR_CODE } from "@nolvi/shared";
import { isAllowedSsoIssuer, mapSsoPluginError, mapSsoVerificationError, pluginErrorStatus, toSsoProviderDto } from "./sso-input";

// Règles d'entrée pures du module SSO (plan 02.2-05) : émetteur, correspondance des erreurs du plugin, DTO. Sans base.
// Les messages du plugin sont ceux de @better-auth/sso 1.7.28 : cette spec échoue à la montée de version (D1).

function pluginError(body: Record<string, unknown>, statusCode = 400): unknown {
  return Object.assign(new Error(String(body.message ?? "")), { statusCode, body });
}

describe("isAllowedSsoIssuer", () => {
  it.each([
    "https://auth.example.com/application/o/nolvi/",
    "http://127.0.0.1:9000",
    "http://localhost:9000",
    "http://[::1]:9000",
  ])("accepte %s", (issuer) => {
    expect(isAllowedSsoIssuer(issuer)).toBe(true);
  });

  it.each(["http://auth.example.com", "ftp://x", "https://user:pw@x.com", "https://x.com#f", "not a url", ""])(
    "refuse %s",
    (issuer) => {
      expect(isAllowedSsoIssuer(issuer)).toBe(false);
    },
  );
});

describe("mapSsoPluginError", () => {
  it.each(["discovery_untrusted_origin", "discovery_private_host"])("%s donne origin_not_allowed", (code) => {
    expect(mapSsoPluginError(pluginError({ code, message: "x" }))).toBe(SSO_ERROR_CODE.ORIGIN_NOT_ALLOWED);
  });

  it("discovery_incomplete qui nomme jwks_uri donne no_signing_keys", () => {
    const message = "OIDC discovery document is missing required fields: Discovery document is missing required fields: jwks_uri";
    expect(mapSsoPluginError(pluginError({ code: "discovery_incomplete", message }))).toBe(SSO_ERROR_CODE.NO_SIGNING_KEYS);
  });

  it.each([
    ["discovery_incomplete", "OIDC discovery document is missing required fields: token_endpoint"],
    ["discovery_not_found", "OIDC discovery endpoint not found."],
    ["issuer_mismatch", "OIDC issuer mismatch: x"],
    ["discovery_timeout", "OIDC discovery timed out: x"],
    ["discovery_invalid_json", "OIDC discovery returned invalid data: x"],
  ])("%s donne discovery_failed", (code, message) => {
    expect(mapSsoPluginError(pluginError({ code, message }))).toBe(SSO_ERROR_CODE.DISCOVERY_FAILED);
  });

  it("reconnaît les erreurs de conflit du plugin par leur message", () => {
    const reserved = pluginError({ message: "This providerId is reserved and cannot be used for an SSO provider" }, 422);
    const taken = pluginError({ message: "SSO provider with this providerId already exists" }, 422);
    const limit = pluginError({ message: "You have reached the maximum number of SSO providers" }, 403);
    const locked = pluginError({ message: "Cannot change SSO provider identity fields while linked accounts exist" }, 409);

    expect(mapSsoPluginError(reserved)).toBe(SSO_ERROR_CODE.PROVIDER_ID_RESERVED);
    expect(mapSsoPluginError(taken)).toBe(SSO_ERROR_CODE.PROVIDER_ID_TAKEN);
    expect(mapSsoPluginError(limit)).toBe(SSO_ERROR_CODE.PROVIDER_EXISTS);
    expect(mapSsoPluginError(locked)).toBe(SSO_ERROR_CODE.IDENTITY_LOCKED);
  });

  it("rend null pour une erreur ordinaire ou une valeur inconnue", () => {
    expect(mapSsoPluginError(new Error("boom"))).toBeNull();
    expect(mapSsoPluginError(pluginError({ message: "autre chose" }, 500))).toBeNull();
    expect(mapSsoPluginError(null)).toBeNull();
    expect(mapSsoPluginError("texte")).toBeNull();
  });
});

describe("mapSsoVerificationError (D9)", () => {
  const DOMAINS = ["nolvi.test", "acme.test"];
  // Message exact de @better-auth/sso 1.7.28 : seul moyen de savoir quel domaine a échoué. Épinglé ici (T-02.2-67).
  const failedFor = (domain: string) =>
    pluginError({ code: "DOMAIN_VERIFICATION_FAILED", message: `Unable to verify domain ownership for ${domain}. Try again later` }, 502);

  it("DOMAIN_VERIFIED (409) donne domain_already_verified", () => {
    const error = pluginError({ code: "DOMAIN_VERIFIED", message: "Domain has already been verified" }, 409);
    expect(mapSsoVerificationError(error, DOMAINS)).toEqual({ code: SSO_ERROR_CODE.DOMAIN_ALREADY_VERIFIED });
  });

  it("NO_PENDING_VERIFICATION (404) donne domain_verification_expired", () => {
    const error = pluginError({ code: "NO_PENDING_VERIFICATION", message: "No pending domain verification exists" }, 404);
    expect(mapSsoVerificationError(error, DOMAINS)).toEqual({ code: SSO_ERROR_CODE.DOMAIN_VERIFICATION_EXPIRED });
  });

  it("DOMAIN_VERIFICATION_FAILED (502) donne domain_verification_failed et le domaine en échec", () => {
    expect(mapSsoVerificationError(failedFor("acme.test"), DOMAINS)).toEqual({
      code: SSO_ERROR_CODE.DOMAIN_VERIFICATION_FAILED,
      domain: "acme.test",
    });
  });

  it("ne rend pas un domaine absent de la liste du fournisseur, ni un message qui ne suit pas le gabarit", () => {
    const outside = mapSsoVerificationError(failedFor("evil.test"), DOMAINS);
    const otherText = mapSsoVerificationError(
      pluginError({ code: "DOMAIN_VERIFICATION_FAILED", message: "Unable to verify acme.test" }, 502),
      DOMAINS,
    );

    expect(outside).toEqual({ code: SSO_ERROR_CODE.DOMAIN_VERIFICATION_FAILED });
    expect(outside).not.toHaveProperty("domain");
    expect(otherText).toEqual({ code: SSO_ERROR_CODE.DOMAIN_VERIFICATION_FAILED });
  });

  it.each([
    ["DOMAIN_VERIFICATION_FAILED en 500 (node:dns absent)", pluginError({ code: "DOMAIN_VERIFICATION_FAILED", message: "Unable to verify domain ownership due to server error" }, 500)],
    ["SSO_PROVIDER_CHANGED", pluginError({ code: "SSO_PROVIDER_CHANGED", message: "x" }, 409)],
    ["IDENTIFIER_TOO_LONG", pluginError({ code: "IDENTIFIER_TOO_LONG", message: "x" }, 400)],
    ["INVALID_DOMAIN", pluginError({ code: "INVALID_DOMAIN", message: "Invalid domain" }, 400)],
    ["une erreur ordinaire", new Error("boom")],
    ["null", null],
  ])("rend null pour %s (repli générique)", (_label, error) => {
    expect(mapSsoVerificationError(error, DOMAINS)).toBeNull();
  });
});

describe("toSsoProviderDto", () => {
  const base = {
    providerId: "acme",
    issuer: "https://auth.example.com/",
    domain: "a.test, b.test",
    oidcConfig: JSON.stringify({ clientId: "client-abcdef", clientSecret: "SECRET-VALUE", pkce: true }),
    jitEnabled: true,
    jitRole: "member",
  };

  it("garde la fin de l'identifiant client, sépare les domaines et ne laisse passer ni secret ni configuration", () => {
    const dto = toSsoProviderDto(base, "https://nolvi.test/api/auth/sso/callback/acme");

    expect(dto).toEqual({
      providerId: "acme",
      issuer: "https://auth.example.com/",
      domains: ["a.test", "b.test"],
      clientIdLastFour: "cdef",
      jitEnabled: true,
      jitRole: "member",
      trustIdpEmail: false,
      domainVerified: false,
      redirectURI: "https://nolvi.test/api/auth/sso/callback/acme",
    });
    expect(JSON.stringify(dto)).not.toContain("SECRET-VALUE");
  });

  it("retombe sur viewer pour un rôle stocké qui n'est pas un rôle de création à la volée", () => {
    expect(toSsoProviderDto({ ...base, jitRole: "owner" }, "u").jitRole).toBe("viewer");
    expect(toSsoProviderDto({ ...base, jitRole: null, jitEnabled: null }, "u")).toMatchObject({ jitRole: "viewer", jitEnabled: false });
  });

  it.each([
    ["nul (ligne antérieure à la colonne) se lit faux", null, false],
    ["absent se lit faux", undefined, false],
    ["faux se lit faux", false, false],
    ["vrai se lit vrai", true, true],
  ])("trustIdpEmail %s (échec fermé, D10)", (_name, stored, expected) => {
    expect(toSsoProviderDto({ ...base, trustIdpEmail: stored }, "u").trustIdpEmail).toBe(expected);
  });

  it.each([
    ["nul (ligne antérieure à la colonne) se lit faux", null, false],
    ["absent se lit faux", undefined, false],
    ["faux se lit faux", false, false],
    ["vrai se lit vrai", true, true],
  ])("domainVerified %s (échec fermé, D9)", (_name, stored, expected) => {
    expect(toSsoProviderDto({ ...base, domainVerified: stored }, "u").domainVerified).toBe(expected);
  });

  it("supporte une configuration illisible sans lever", () => {
    expect(toSsoProviderDto({ ...base, oidcConfig: "pas du json" }, "u").clientIdLastFour).toBe("");
  });
});

describe("pluginErrorStatus (WR-05)", () => {
  it("rend le statut d'une erreur du plugin", () => {
    expect(pluginErrorStatus(pluginError({ message: "x" }, 403))).toBe(403);
    expect(pluginErrorStatus(pluginError({ message: "x" }, 500))).toBe(500);
  });

  it.each([["une chaîne", "x"], ["null", null], ["une erreur sans statut", new Error("x")], ["un statut texte", { statusCode: "403" }]])(
    "rend null pour %s",
    (_name, error) => {
      expect(pluginErrorStatus(error)).toBeNull();
    },
  );
});
