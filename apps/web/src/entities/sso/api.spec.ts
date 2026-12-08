import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SsoProviderDto } from "@nolvi/shared";
import {
  SSO_DOMAIN_VERIFICATION_KEY,
  SSO_SETTINGS_KEY,
  applyVerifiedSsoProvider,
  refreshSsoDomainVerification,
  ssoDomainVerificationQuery,
  ssoSettingsQuery,
  verifySsoDomains,
} from "./api";

// Un non-owner n'envoie aucune requête SSO : la requête n'est activée que pour l'owner (fail closed).
describe("ssoSettingsQuery", () => {
  it("désactive la requête pour un non-owner", () => {
    expect(ssoSettingsQuery(false).enabled).toBe(false);
  });

  it("active la requête pour l'owner", () => {
    expect(ssoSettingsQuery(true).enabled).toBe(true);
  });

  it("garde la même clé de cache dans les deux cas", () => {
    expect(ssoSettingsQuery(false).queryKey).toEqual(["sso-settings"]);
    expect(ssoSettingsQuery(true).queryKey).toEqual(["sso-settings"]);
    expect(SSO_SETTINGS_KEY).toEqual(["sso-settings"]);
  });
});

// D9 : preuve DNS des domaines. La requête du jeton ne part que pour l'owner d'un fournisseur non prouvé.
describe("ssoDomainVerificationQuery", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("désactive la requête pour un non-owner ou un fournisseur prouvé, l'active sinon, sous une seule clé", () => {
    expect(ssoDomainVerificationQuery(false).enabled).toBe(false);
    expect(ssoDomainVerificationQuery(true).enabled).toBe(true);
    expect(ssoDomainVerificationQuery(false).queryKey).toEqual(ssoDomainVerificationQuery(true).queryKey);
    expect(ssoDomainVerificationQuery(true).queryKey).toEqual(SSO_DOMAIN_VERIFICATION_KEY);
  });

  it("lit GET /api/orgs/me/sso/domain-verification avec les cookies", async () => {
    const body = { value: "v", records: [] };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await ssoDomainVerificationQuery(true).queryFn();

    expect(result).toEqual(body);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/orgs/me/sso/domain-verification");
    expect(init.method).toBe("GET");
    expect(init.credentials).toBe("include");
  });

  it("vérifie par POST /api/orgs/me/sso/domain-verification/verify sans corps", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ providerId: "acme" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await verifySsoDomains();

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/orgs/me/sso/domain-verification/verify");
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
  });
});

describe("cache de la preuve DNS", () => {
  const provider = { providerId: "acme", domainVerified: true } as SsoProviderDto;

  it("applyVerifiedSsoProvider écrit le fournisseur prouvé et retire le jeton du cache", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(SSO_DOMAIN_VERIFICATION_KEY, { value: "v", records: [] });

    applyVerifiedSsoProvider(queryClient, provider);

    expect(queryClient.getQueryData(SSO_SETTINGS_KEY)).toEqual({ provider });
    expect(queryClient.getQueryState(SSO_DOMAIN_VERIFICATION_KEY)).toBeUndefined();
  });

  it("refreshSsoDomainVerification vide le jeton (jamais les noms de l'ancien fournisseur) et laisse le fournisseur intact", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(SSO_DOMAIN_VERIFICATION_KEY, { value: "v", records: [{ domain: "a.test", name: "_x.a.test" }] });
    queryClient.setQueryData(SSO_SETTINGS_KEY, { provider });

    await refreshSsoDomainVerification(queryClient);

    expect(queryClient.getQueryData(SSO_DOMAIN_VERIFICATION_KEY)).toBeUndefined();
    expect(queryClient.getQueryData(SSO_SETTINGS_KEY)).toEqual({ provider });
    expect(queryClient.getQueryState(SSO_SETTINGS_KEY)?.isInvalidated).toBe(false);
  });
});
