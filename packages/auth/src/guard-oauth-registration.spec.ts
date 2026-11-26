import { describe, expect, it } from "vitest";
import { extraRedirectUris, guardOAuthRegistration, isAllowedRedirectUri, validateRegistrationBody } from "./guard-oauth-registration";

// Allowlist des redirect_uris de l'enregistrement dynamique (MCP-04, T-05-19, Pitfall 9).
// Comparaison par URL analysée (schéma, hôte exact, port pour la boucle locale) : jamais par sous-chaîne.

describe("isAllowedRedirectUri", () => {
  it.each([
    ["callback Claude (claude.ai)", "https://claude.ai/api/mcp/auth_callback"],
    ["callback Claude (claude.com)", "https://claude.com/api/mcp/auth_callback"],
    ["callback ChatGPT exact", "https://chatgpt.com/connector_platform_oauth_redirect"],
    ["callback ChatGPT sous le préfixe connector/oauth", "https://chatgpt.com/connector/oauth/abc"],
    ["boucle locale 127.0.0.1 avec port", "http://127.0.0.1:5555/cb"],
    ["boucle locale localhost avec port", "http://localhost:8080/cb"],
  ])("accepte %s", (_label, uri) => {
    expect(isAllowedRedirectUri(uri, [])).toBe(true);
  });

  it.each([
    ["hôte étranger", "https://evil.test/cb"],
    ["hôte qui contient celui de Claude", "https://claude.ai.evil.test/api/mcp/auth_callback"],
    ["Claude en http", "http://claude.ai/api/mcp/auth_callback"],
    ["Claude, mauvais chemin", "https://claude.ai/autre"],
    ["Claude avec paramètres", "https://claude.ai/api/mcp/auth_callback?x=1"],
    ["Claude avec fragment", "https://claude.ai/api/mcp/auth_callback#x"],
    ["identifiants dans l'URL", "https://user:pw@claude.ai/api/mcp/auth_callback"],
    ["ChatGPT, préfixe seul", "https://chatgpt.com/connector/oauth/"],
    ["ChatGPT, préfixe contourné par ..", "https://chatgpt.com/connector/oauth/../evil"],
    ["ChatGPT, hôte contenant chatgpt.com", "https://chatgpt.com.evil.test/connector/oauth/abc"],
    ["ChatGPT sur un autre port", "https://chatgpt.com:8443/connector/oauth/abc"],
    ["boucle locale en https", "https://localhost:8080/cb"],
    ["hôte en boucle locale trompeur", "http://localhost.evil.test:8080/cb"],
    ["schéma personnalisé", "javascript:alert(1)"],
    ["chaîne qui n'est pas une URL", "pas une url"],
    ["chaîne vide", ""],
  ])("refuse %s", (_label, uri) => {
    expect(isAllowedRedirectUri(uri, [])).toBe(false);
  });

  it("accepte une URI exacte de la liste supplémentaire de l'opérateur, et seulement elle", () => {
    const extra = ["https://mcp.exemple.test/oauth/callback"];
    expect(isAllowedRedirectUri("https://mcp.exemple.test/oauth/callback", extra)).toBe(true);
    expect(isAllowedRedirectUri("https://mcp.exemple.test/oauth/callback/x", extra)).toBe(false);
    expect(isAllowedRedirectUri("https://mcp.exemple.test/oauth/callback", [])).toBe(false);
  });
});

describe("extraRedirectUris", () => {
  it("découpe la liste séparée par des virgules, sans blancs ni éléments vides", () => {
    expect(extraRedirectUris({ MCP_OAUTH_REDIRECT_URIS: " https://a.test/cb , ,https://b.test/cb" })).toEqual([
      "https://a.test/cb",
      "https://b.test/cb",
    ]);
  });

  it("renvoie une liste vide quand la variable est absente ou vide", () => {
    expect(extraRedirectUris({})).toEqual([]);
    expect(extraRedirectUris({ MCP_OAUTH_REDIRECT_URIS: "" })).toEqual([]);
  });
});

describe("validateRegistrationBody", () => {
  const valid = { redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], scope: "kessel:read offline_access" };

  it("accepte une demande d'enregistrement conforme", () => {
    expect(validateRegistrationBody(valid, [])).toBeNull();
    expect(validateRegistrationBody({ redirect_uris: valid.redirect_uris }, [])).toBeNull();
  });

  it("refuse toute redirect_uri hors liste en invalid_redirect_uri, même mélangée à une valide", () => {
    expect(validateRegistrationBody({ ...valid, redirect_uris: ["https://evil.test/cb"] }, [])).toMatchObject({
      error: "invalid_redirect_uri",
    });
    expect(
      validateRegistrationBody({ ...valid, redirect_uris: [...valid.redirect_uris, "https://evil.test/cb"] }, []),
    ).toMatchObject({ error: "invalid_redirect_uri" });
  });

  it("refuse une redirect_uri qui n'est pas une chaîne", () => {
    expect(validateRegistrationBody({ ...valid, redirect_uris: [42] }, [])).toMatchObject({ error: "invalid_redirect_uri" });
  });

  it("refuse une portée hors kessel:read, kessel:write, offline_access", () => {
    expect(validateRegistrationBody({ ...valid, scope: "kessel:read admin" }, [])).toMatchObject({
      error: "invalid_client_metadata",
    });
    expect(validateRegistrationBody({ ...valid, scope: "openid" }, [])).toMatchObject({ error: "invalid_client_metadata" });
  });

  it("refuse en anglais avec le même code quand la langue est en (I18N-01)", () => {
    expect(validateRegistrationBody({ ...valid, redirect_uris: ["https://evil.test/cb"] }, [], "en")).toEqual({
      error: "invalid_redirect_uri",
      description: "redirect_uri not allowed for dynamic registration",
    });
    expect(validateRegistrationBody({ ...valid, scope: "openid" }, [], "en")).toEqual({
      error: "invalid_client_metadata",
      description: "allowed scopes: kessel:read, kessel:write, offline_access",
    });
  });

  it("laisse la validation de forme au plugin quand le corps n'est pas un objet ou n'a pas de redirect_uris", () => {
    expect(validateRegistrationBody(undefined, [])).toBeNull();
    expect(validateRegistrationBody({ scope: "kessel:read" }, [])).toBeNull();
  });
});

describe("guardOAuthRegistration", () => {
  it("est un plugin better-auth avec un hook before ciblant uniquement /oauth2/register", () => {
    expect(guardOAuthRegistration.id).toBe("kessel-guard-oauth-registration");
    const [hook] = guardOAuthRegistration.hooks.before;
    expect(hook.matcher({ path: "/oauth2/register" } as never)).toBe(true);
    expect(hook.matcher({ path: "/oauth2/token" } as never)).toBe(false);
    expect(hook.matcher({ path: undefined } as never)).toBe(false);
  });

  it("le hook refuse en anglais avec Accept-Language: en, en français sans en-tête", async () => {
    const [hook] = guardOAuthRegistration.hooks.before;
    const body = { redirect_uris: ["https://evil.test/cb"] };
    const run = (headers?: Headers) =>
      hook.handler({ path: "/oauth2/register", body, headers, context: {} } as never).then(
        () => null,
        (err: { body?: { error?: string; error_description?: string } }) => err.body,
      );

    expect(await run(new Headers({ "accept-language": "en" }))).toMatchObject({
      error: "invalid_redirect_uri",
      error_description: "redirect_uri not allowed for dynamic registration",
    });
    expect(await run()).toMatchObject({
      error: "invalid_redirect_uri",
      error_description: "redirect_uri non autorisée pour l'enregistrement dynamique",
    });
  });
});
