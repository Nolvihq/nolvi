import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthRequestError, startSsoSignIn } from "./auth";

const ENTREE = { providerId: "acme", callbackURL: "/", errorCallbackURL: "/login?sso=failed" };

function simulerReponse(status: number, corps: unknown): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn().mockResolvedValue({ ok: status < 400, status, json: async () => corps });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("startSsoSignIn", () => {
  it("envoie exactement providerId, callbackURL et errorCallbackURL puis renvoie l'URL du fournisseur", async () => {
    const fetchMock = simulerReponse(200, { url: "https://idp.example.com/authorize?x=1", redirect: true });

    const url = await startSsoSignIn({ ...ENTREE, callbackURL: "/consent" });

    expect(url).toBe("https://idp.example.com/authorize?x=1");
    const [chemin, options] = fetchMock.mock.calls[0] as [string, { method: string; body: string }];
    expect(chemin).toBe("/api/auth/sign-in/sso");
    expect(options.method).toBe("POST");
    expect(JSON.parse(options.body)).toEqual({
      providerId: "acme",
      callbackURL: "/consent",
      errorCallbackURL: "/login?sso=failed",
    });
  });

  it("ne transmet aucune clé supplémentaire même si l'appelant en ajoute", async () => {
    const fetchMock = simulerReponse(200, { url: "https://idp.example.com/a" });

    await startSsoSignIn({ ...ENTREE, domain: "evil.test" } as typeof ENTREE);

    const [, options] = fetchMock.mock.calls[0] as [string, { body: string }];
    expect(Object.keys(JSON.parse(options.body)).sort()).toEqual(["callbackURL", "errorCallbackURL", "providerId"]);
  });

  it("lève une AuthRequestError quand la réponse n'a pas d'URL", async () => {
    simulerReponse(200, { redirect: true });

    await expect(startSsoSignIn(ENTREE)).rejects.toBeInstanceOf(AuthRequestError);
  });

  it("refuse une URL qui n'est pas http(s), pour ne jamais naviguer vers un schéma exécutable", async () => {
    simulerReponse(200, { url: "javascript:alert(1)" });

    await expect(startSsoSignIn(ENTREE)).rejects.toBeInstanceOf(AuthRequestError);
  });

  it("lève une AuthRequestError sur une réponse non 2xx", async () => {
    simulerReponse(400, { code: "INVALID_BODY" });

    await expect(startSsoSignIn(ENTREE)).rejects.toMatchObject({ status: 400 });
  });
});
