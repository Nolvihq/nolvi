import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "./client";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("api.getBlob", () => {
  it("lève ApiError avec le corps JSON d'une réponse en erreur", async () => {
    const body = { code: "QUOTA_EXCEEDED", used: 50, limit: 50 };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 429 })));

    const error = await api.getBlob("/proposals/p1/pdf").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 429, body });
  });

  it("lève ApiError sans corps quand la réponse en erreur n'est pas du JSON", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("oops", { status: 500 })));

    const error = await api.getBlob("/proposals/p1/pdf").catch((e: unknown) => e);

    expect(error).toMatchObject({ status: 500, body: undefined });
  });

  it("renvoie le Blob d'une réponse réussie", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("pdf", { status: 200 })));

    const blob = await api.getBlob("/proposals/p1/pdf");

    expect(await blob.text()).toBe("pdf");
  });
});
