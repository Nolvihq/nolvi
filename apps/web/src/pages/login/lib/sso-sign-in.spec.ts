import { describe, expect, it } from "vitest";
import { hasOAuthQuery, resumeOAuthUrl } from "./oauth-flow";
import { isSsoFailedReturn, normalizeSsoIdInput, ssoSignInTargets } from "./sso-sign-in";

const ECHEC = "/login?sso=failed";
// Requête signée telle que le serveur d'autorisation la joint à /login.
const REQUETE_OAUTH =
  "?client_id=abc&response_type=code&state=xyz&ba_param=client_id&ba_param=response_type&ba_param=state&exp=1&sig=s";

describe("ssoSignInTargets", () => {
  it("renvoie / et la page d'échec sans paramètre", () => {
    expect(ssoSignInTargets("")).toEqual({ callbackURL: "/", errorCallbackURL: ECHEC });
  });

  it("reprend l'autorisation OAuth après connexion quand /login vient du serveur d'autorisation", () => {
    expect(hasOAuthQuery(REQUETE_OAUTH)).toBe(true);

    const cibles = ssoSignInTargets(REQUETE_OAUTH);

    expect(cibles.callbackURL).toBe(resumeOAuthUrl(REQUETE_OAUTH));
    expect(cibles.callbackURL).toContain("/api/auth/oauth2/authorize?");
    expect(cibles.errorCallbackURL).toBe(ECHEC);
  });

  it("ignore les paramètres qui ne forment pas une requête OAuth signée", () => {
    expect(ssoSignInTargets("?client_id=abc&reset=1")).toEqual({ callbackURL: "/", errorCallbackURL: ECHEC });
  });
});

describe("normalizeSsoIdInput", () => {
  it("retire les espaces autour et passe en minuscules", () => {
    expect(normalizeSsoIdInput("  ACME-2 ")).toBe("acme-2");
  });
});

describe("isSsoFailedReturn", () => {
  it.each([
    ["?sso=failed"],
    ["?sso=failed&error=sso_not_a_member&error_description=x"],
    // Retour réel observé (A9, 02.2-03-SUMMARY.md) : le code Better Auth suit sso=failed.
    ["?sso=failed&error=account+not+linked"],
  ])("est vrai pour %s", (search) => {
    expect(isSsoFailedReturn(search)).toBe(true);
  });

  it.each([[""], ["?sso=1"], ["?error=sso_not_a_member"]])("est faux pour %j", (search) => {
    expect(isSsoFailedReturn(search)).toBe(false);
  });
});
