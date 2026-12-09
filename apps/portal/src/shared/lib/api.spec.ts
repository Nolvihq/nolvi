import { afterEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/shared/i18n";
import { portalApi, PortalUnauthorizedError } from "./api";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("portalApi.me", () => {
  it("calls /portal/me with credentials and the default French language", async () => {
    const me = {
      contactId: "contact-1",
      orgId: "org-1",
    };

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(me), { status: 200 }),
    );

    vi.stubGlobal("fetch", fetchMock);

    const result = await portalApi.me();

    expect(fetchMock).toHaveBeenCalledWith("/portal/me", {
      credentials: "include",
      headers: { "Accept-Language": "fr" },
    });

    expect(result).toEqual(me);
  });

  it("uses English language after changing the language", async () => {
    await i18n.changeLanguage("en");

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ contactId: "contact-1", orgId: "org-1" }),
        { status: 200 },
      ),
    );

    vi.stubGlobal("fetch", fetchMock);

    await portalApi.me();

    expect(fetchMock).toHaveBeenCalledWith("/portal/me", {
      credentials: "include",
      headers: { "Accept-Language": "en" },
    });
  });

  it("throws PortalUnauthorizedError for a 401 response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(null, { status: 401 }),
    );

    vi.stubGlobal("fetch", fetchMock);

    await expect(portalApi.me()).rejects.toBeInstanceOf(
      PortalUnauthorizedError,
    );
  });

  it("throws the correct error for a 500 response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(null, { status: 500 }),
    );

    vi.stubGlobal("fetch", fetchMock);

    await expect(portalApi.me()).rejects.toThrow(
      "Portal API /portal/me -> 500",
    );
  });
});

describe("portalApi.exchange", () => {
  it("sends a POST request with the token and returns the raw Response", async () => {
    const response = new Response(
      JSON.stringify({ success: true }),
      { status: 200 },
    );

    const fetchMock = vi.fn().mockResolvedValue(response);

    vi.stubGlobal("fetch", fetchMock);

    const result = await portalApi.exchange("jeton");

    expect(fetchMock).toHaveBeenCalledWith("/portal/auth/exchange", {
      method: "POST",
      credentials: "include",
      headers: {
        "content-type": "application/json",
        "Accept-Language": "fr",
      },
      body: JSON.stringify({ token: "jeton" }),
    });

    expect(result).toBe(response);
  });
});
