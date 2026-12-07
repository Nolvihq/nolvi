import { describe, expect, it } from "vitest";
import { SSO_SETTINGS_KEY, ssoSettingsQuery } from "./api";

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
