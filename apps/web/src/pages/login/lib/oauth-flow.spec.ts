import { describe, expect, it } from "vitest";
import { hasOAuthQuery, resumeOAuthUrl } from "./oauth-flow";

// Forme réelle de la redirection du serveur d'autorisation (@better-auth/oauth-provider 1.6.18) vers /login :
// les paramètres de la demande, puis exp, ba_iat, un ba_param par nom signé (clés répétées) et sig.
const SIGNED_NAMES = [
  "ba_iat",
  "ba_param",
  "client_id",
  "code_challenge",
  "code_challenge_method",
  "exp",
  "prompt",
  "redirect_uri",
  "resource",
  "response_type",
  "scope",
  "state",
];

function signedSearch(overrides: Record<string, string | null> = {}): string {
  const values: Record<string, string | null> = {
    response_type: "code",
    client_id: "client-123",
    redirect_uri: "https://claude.ai/api/mcp/auth_callback",
    scope: "kessel:read kessel:write offline_access",
    state: "etat opaque",
    code_challenge: "challenge",
    code_challenge_method: "S256",
    resource: "https://kessel.example/mcp",
    prompt: null,
    exp: "1790000000",
    ba_iat: "1789999400000",
    ...overrides,
  };
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value !== null) params.set(key, value);
  const present = new Set(params.keys());
  for (const name of SIGNED_NAMES) if (name === "ba_param" || present.has(name)) params.append("ba_param", name);
  params.set("sig", "signature-opaque");
  return `?${params.toString()}`;
}

function resumedParams(search: string): URLSearchParams {
  const url = resumeOAuthUrl(search);
  expect(url).not.toBeNull();
  return new URL(url ?? "", "https://kessel.example").searchParams;
}

describe("hasOAuthQuery", () => {
  it("est faux sans requête ou avec une requête étrangère à l'autorisation", () => {
    expect(hasOAuthQuery("")).toBe(false);
    expect(hasOAuthQuery("?deleted=1")).toBe(false);
    expect(hasOAuthQuery("?reset=1&client_id=abc")).toBe(false);
  });

  it("est vrai avec la requête signée jointe par le serveur d'autorisation", () => {
    expect(hasOAuthQuery(signedSearch())).toBe(true);
  });

  it("est faux sans signature, ou sans la liste des paramètres signés", () => {
    const unsigned = signedSearch().replace(/&sig=[^&]*/, "");
    expect(hasOAuthQuery(unsigned)).toBe(false);
    expect(hasOAuthQuery("?client_id=abc&sig=x")).toBe(false);
  });
});

describe("resumeOAuthUrl", () => {
  it("rend null sans requête d'autorisation signée", () => {
    expect(resumeOAuthUrl("")).toBeNull();
    expect(resumeOAuthUrl("?deleted=1")).toBeNull();
  });

  it("rappelle l'endpoint d'autorisation de l'API, en chemin relatif de même origine", () => {
    const url = resumeOAuthUrl(signedSearch());

    expect(url?.startsWith("/api/auth/oauth2/authorize?")).toBe(true);
  });

  it("reprend les paramètres de la demande tels quels", () => {
    const params = resumedParams(signedSearch());

    expect(params.get("client_id")).toBe("client-123");
    expect(params.get("redirect_uri")).toBe("https://claude.ai/api/mcp/auth_callback");
    expect(params.get("scope")).toBe("kessel:read kessel:write offline_access");
    expect(params.get("state")).toBe("etat opaque");
    expect(params.get("code_challenge")).toBe("challenge");
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("resource")).toBe("https://kessel.example/mcp");
    expect(params.get("response_type")).toBe("code");
  });

  it("retire la signature et ses paramètres de service (sig, exp, ba_iat, ba_pl, ba_param)", () => {
    const params = resumedParams(signedSearch());

    for (const name of ["sig", "exp", "ba_iat", "ba_pl", "ba_param"]) expect(params.has(name)).toBe(false);
  });

  it("ne reprend pas un paramètre absent de la liste signée", () => {
    const params = resumedParams(`${signedSearch()}&intrus=1&redirect_to=https%3A%2F%2Fevil.example`);

    expect(params.has("intrus")).toBe(false);
    expect(params.has("redirect_to")).toBe(false);
  });

  it("retire prompt=login, sinon l'autorisation renverrait à la connexion en boucle", () => {
    const params = resumedParams(signedSearch({ prompt: "login" }));

    expect(params.has("prompt")).toBe(false);
  });

  it("garde les autres valeurs de prompt", () => {
    const params = resumedParams(signedSearch({ prompt: "login consent" }));

    expect(params.get("prompt")).toBe("consent");
  });
});
