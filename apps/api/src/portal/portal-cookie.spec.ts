import { afterEach, describe, expect, it } from "vitest";
import { buildPortalCookie, extractPortalCookie } from "./portal-cookie";

describe("portal-cookie", () => {
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    if (originalNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = originalNodeEnv;
    }
  });

  describe("buildPortalCookie", () => {
    it("omits Secure flag when NODE_ENV is not production", () => {
      process.env.NODE_ENV = "test";
      expect(buildPortalCookie("abc")).toBe(
        "portal_session=abc; HttpOnly; Path=/; SameSite=Strict; Max-Age=604800",
      );
    });

    it("appends Secure flag when NODE_ENV is production", () => {
      process.env.NODE_ENV = "production";
      expect(buildPortalCookie("abc")).toBe(
        "portal_session=abc; HttpOnly; Path=/; SameSite=Strict; Max-Age=604800; Secure",
      );
    });
  });

  describe("extractPortalCookie", () => {
    it("extracts portal_session token from a cookie header", () => {
      expect(
        extractPortalCookie({ headers: { cookie: "a=1; portal_session=tok; b=2" } }),
      ).toBe("tok");
    });

    it("returns undefined when no cookie header is present", () => {
      expect(extractPortalCookie({ headers: {} })).toBeUndefined();
    });

    it("returns undefined when portal_session is absent from cookie header", () => {
      expect(
        extractPortalCookie({ headers: { cookie: "a=1; other=xyz" } }),
      ).toBeUndefined();
    });
  });
});
