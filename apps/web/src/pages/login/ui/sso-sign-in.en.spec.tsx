import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { SsoFailedNotice, SsoSignInView } from "./sso-sign-in";

async function enAnglais(): Promise<void> {
  await i18n.changeLanguage("en");
}

function vue(config: { available: boolean; providerId?: string }, open: boolean): string {
  return renderToStaticMarkup(
    <SsoSignInView
      config={config}
      status="idle"
      onStart={() => undefined}
      open={open}
      idValue="acme"
      onOpenChange={() => undefined}
      onIdChange={() => undefined}
    />,
  );
}

describe("SsoSignInView en anglais", () => {
  it("affiche le bouton, le séparateur et le message d'échec en anglais", async () => {
    await enAnglais();

    const html = renderToStaticMarkup(
      <SsoSignInView
        config={{ available: true, providerId: "acme" }}
        status="error"
        onStart={() => undefined}
        open={false}
        idValue=""
        onOpenChange={() => undefined}
        onIdChange={() => undefined}
      />,
    );

    expect(html).toContain("Sign in with SSO");
    expect(html).toContain(">or</span>");
    expect(html).toContain("Could not start SSO sign-in. Try again or use your password.");
    expect(html).not.toMatch(/[éèêàçùôî]/);
  });

  it("affiche le panneau de l'identifiant SSO en anglais", async () => {
    await enAnglais();

    const html = vue({ available: true }, true);

    expect(html).toContain("Your organization&#x27;s SSO ID");
    expect(html).toContain("Ask your organization&#x27;s owner.");
    expect(html).toContain("Continue with SSO");
    expect(html).not.toMatch(/[éèêàçùôî]/);
  });
});

describe("SsoFailedNotice en anglais", () => {
  it("affiche le message d'échec générique", async () => {
    await enAnglais();

    const html = renderToStaticMarkup(<SsoFailedNotice />);

    expect(html).toContain(
      "SSO sign-in failed. Check that your account is allowed for this organization, or sign in with your password.",
    );
  });
});
