import { describe, expect, it } from "vitest";
import { invalidTokenRedirect } from "./verify-link-guard";

describe("invalidTokenRedirect", () => {
  it.each([
    ["tabulation après le premier slash", "/\t/evil.com"],
    ["saut de ligne après le premier slash", "/\n/evil.com"],
    ["retour chariot après le premier slash", "/\r/evil.com"],
    ["double slash", "//evil.com"],
    ["antislash", "/\\evil.com"],
    ["tabulation encodée", "/%09/evil.com"],
    ["URL absolue", "https://evil.com/verify-email"],
    ["URL absolue sans schéma", "evil.com/verify-email"],
    ["espace", "/verify-email /x"],
    ["caractère de contrôle", "/verify-email\u0000"],
    ["chemin hors liste blanche", "/login"],
    ["chemin de l'API", "/api/auth/sign-out"],
    ["chaîne vide", ""],
  ])("refuse %s", (_label, callback) => {
    expect(invalidTokenRedirect(callback)).toBeNull();
  });

  it("redirige un lien /verify-email légitime avec l'erreur INVALID_TOKEN", () => {
    expect(invalidTokenRedirect("/verify-email")).toBe("/verify-email?error=INVALID_TOKEN");
  });

  it("garde les paramètres d'un /verify-email légitime", () => {
    expect(invalidTokenRedirect("/verify-email?lang=fr")).toBe("/verify-email?lang=fr&error=INVALID_TOKEN");
  });

  it("ne cumule pas deux paramètres error", () => {
    expect(invalidTokenRedirect("/verify-email?error=autre")).toBe("/verify-email?error=INVALID_TOKEN");
  });
});
