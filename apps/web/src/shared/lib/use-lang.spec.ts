import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/shared/i18n";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n }),
}));

const { useLang } = await import("./use-lang");

function CallUseLang() {
  return useLang();
}

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
}

describe("useLang", () => {
  let memoryStorage: ReturnType<typeof createMemoryStorage>;

  beforeEach(async () => {
    memoryStorage = createMemoryStorage();
    vi.stubGlobal("localStorage", memoryStorage);
    await i18n.changeLanguage("fr");
  });

  afterEach(async () => {
    memoryStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (i18n.language !== "fr") {
      await i18n.changeLanguage("fr");
    }
  });

  it('retourne "fr" par défaut quand la langue i18n est "fr"', () => {
    expect(CallUseLang().lang).toBe("fr");
  });

  it('switchLang("en") bascule i18n, écrit nolvi_lang="en" et envoie PATCH /api/orgs/me/settings', async () => {
    const changeSpy = vi.spyOn(i18n, "changeLanguage");
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    const { switchLang } = CallUseLang();
    switchLang("en");
    await Promise.resolve();

    expect(changeSpy).toHaveBeenCalledWith("en");
    expect(memoryStorage.getItem("nolvi_lang")).toBe("en");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/orgs/me/settings");
    expect(init.method).toBe("PATCH");
    expect(init.body).toBe(JSON.stringify({ defaultLocale: "en" }));
    expect(CallUseLang().lang).toBe("en");
  });

  it("ignore silencieusement un échec de fetch tout en conservant la langue basculée", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("network error"));
    vi.stubGlobal("fetch", fetchMock);

    const { switchLang } = CallUseLang();
    expect(() => switchLang("en")).not.toThrow();
    await Promise.resolve();
    await Promise.resolve();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(memoryStorage.getItem("nolvi_lang")).toBe("en");
    expect(CallUseLang().lang).toBe("en");
  });
});
