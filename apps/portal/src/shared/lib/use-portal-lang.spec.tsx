import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/shared/i18n";
import { usePortalLang } from "./use-portal-lang";

describe("usePortalLang", () => {
  beforeEach(async () => {
    localStorage.clear();
    await i18n.changeLanguage("fr");
  });

  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    localStorage.clear();
    if (i18n.language !== "fr") {
      await i18n.changeLanguage("fr");
    }
  });

  it('retourne "fr" par défaut quand la langue i18n est "fr"', () => {
    const { result } = renderHook(() => usePortalLang());
    expect(result.current.lang).toBe("fr");
  });

  it('retourne "en" quand la langue i18n est définie à "en"', async () => {
    await i18n.changeLanguage("en");
    const { result } = renderHook(() => usePortalLang());
    expect(result.current.lang).toBe("en");
  });

  it('retombe sur "fr" pour toute autre valeur de langue i18n', async () => {
    await i18n.changeLanguage("de");
    const { result } = renderHook(() => usePortalLang());
    expect(result.current.lang).toBe("fr");
  });

  it('switchPortalLang("en") appelle changeLanguage("en") et écrit portal_lang="en" dans localStorage', async () => {
    const spy = vi.spyOn(i18n, "changeLanguage");
    const { result } = renderHook(() => usePortalLang());

    await act(async () => {
      result.current.switchPortalLang("en");
    });

    expect(spy).toHaveBeenCalledWith("en");
    expect(localStorage.getItem("portal_lang")).toBe("en");
    expect(result.current.lang).toBe("en");
  });

  it('switchPortalLang("fr") appelle changeLanguage("fr") et écrit portal_lang="fr" dans localStorage', async () => {
    await i18n.changeLanguage("en");
    const spy = vi.spyOn(i18n, "changeLanguage");
    const { result } = renderHook(() => usePortalLang());

    await act(async () => {
      result.current.switchPortalLang("fr");
    });

    expect(spy).toHaveBeenCalledWith("fr");
    expect(localStorage.getItem("portal_lang")).toBe("fr");
    expect(result.current.lang).toBe("fr");
  });
});
