import { describe, expect, it } from "vitest";
import { renderResetPasswordEmail, renderVerifyEmail } from "./account-templates";

// Gabarits de compte (plan 04-10, UI-SPEC Surface 11) : copie fixée par l'UI-SPEC, habillage « Kessel ».

const VERIFY_URL = "https://kessel.example/api/auth/verify-email?token=tok&callbackURL=%2Fverify-email";
const RESET_URL = "https://kessel.example/api/auth/reset-password/tok?callbackURL=%2Freset-password";

// Une durée écrite dans le gabarit divergerait des constantes de 04-01 : aucune n'est citée.
const DURATION = /\b\d+\s*(h|heures?|minutes?|min|jours?|j)\b|24 ?h|1 ?h/i;

describe("renderVerifyEmail", () => {
  const mail = renderVerifyEmail({ url: VERIFY_URL });

  it("correspond au snapshot", () => {
    expect(mail.subject).toMatchSnapshot();
    expect(mail.html).toMatchSnapshot();
    expect(mail.text).toMatchSnapshot();
  });

  it("a pour objet « Confirmez votre adresse email » sur une seule ligne", () => {
    expect(mail.subject).toBe("Confirmez votre adresse email");
    expect(mail.subject).not.toMatch(/[\r\n]/);
  });

  it("porte le bouton unique vers le lien et la phrase d'ignorance", () => {
    expect(mail.html).toContain("Confirmer mon adresse");
    expect(mail.html.match(/<a /g)).toHaveLength(1);
    expect(mail.html).toContain(VERIFY_URL.replace(/&/g, "&amp;"));
    expect(mail.text).toContain(VERIFY_URL);
    expect(mail.text).toContain("Si vous n'êtes pas à l'origine de cette inscription, ignorez cet email.");
  });

  it("habille l'email en « Kessel » et ne cite aucune durée", () => {
    expect(mail.html).toContain("Kessel");
    expect(mail.text).not.toMatch(DURATION);
  });
});

describe("renderResetPasswordEmail", () => {
  const mail = renderResetPasswordEmail({ url: RESET_URL });

  it("correspond au snapshot", () => {
    expect(mail.subject).toMatchSnapshot();
    expect(mail.html).toMatchSnapshot();
    expect(mail.text).toMatchSnapshot();
  });

  it("a pour objet « Réinitialisez votre mot de passe » sur une seule ligne", () => {
    expect(mail.subject).toBe("Réinitialisez votre mot de passe");
    expect(mail.subject).not.toMatch(/[\r\n]/);
  });

  it("porte le bouton unique vers le lien et la phrase d'ignorance", () => {
    expect(mail.html).toContain("Choisir un nouveau mot de passe");
    expect(mail.html.match(/<a /g)).toHaveLength(1);
    expect(mail.text).toContain(RESET_URL);
    expect(mail.text).toContain(
      "Si vous n'êtes pas à l'origine de cette demande, ignorez cet email : votre mot de passe ne change pas.",
    );
  });

  it("ne cite aucune durée", () => {
    expect(mail.text).not.toMatch(DURATION);
  });
});

describe("renderVerifyEmail en anglais", () => {
  const mail = renderVerifyEmail({ url: VERIFY_URL }, "en");

  it("correspond au snapshot", () => {
    expect(mail.subject).toMatchSnapshot();
    expect(mail.html).toMatchSnapshot();
    expect(mail.text).toMatchSnapshot();
  });

  it("a un objet anglais sur une seule ligne et un html lang=en", () => {
    expect(mail.subject).toBe("Confirm your email address");
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.html).toContain('<html lang="en">');
  });

  it("porte le bouton unique, le lien et la phrase d'ignorance en anglais, sans français", () => {
    expect(mail.html).toContain("Confirm my address");
    expect(mail.html.match(/<a /g)).toHaveLength(1);
    expect(mail.text).toContain(VERIFY_URL);
    expect(mail.text).toContain("If you did not create this account, ignore this email.");
    expect(mail.text).not.toMatch(/Bonjour|Confirmer|ignorez/);
  });

  it("ne cite aucune durée", () => {
    expect(mail.text).not.toMatch(DURATION);
  });

  it("échappe une URL hostile dans le HTML", () => {
    const hostile = renderVerifyEmail({ url: 'https://kessel.example/x?a=<b>"' }, "en");

    expect(hostile.html).not.toContain("<b>");
    expect(hostile.html).toContain("&lt;b&gt;");
  });
});

describe("renderResetPasswordEmail en anglais", () => {
  const mail = renderResetPasswordEmail({ url: RESET_URL }, "en");

  it("correspond au snapshot", () => {
    expect(mail.subject).toMatchSnapshot();
    expect(mail.html).toMatchSnapshot();
    expect(mail.text).toMatchSnapshot();
  });

  it("a un objet anglais sur une seule ligne", () => {
    expect(mail.subject).toBe("Reset your password");
    expect(mail.subject).not.toMatch(/[\r\n]/);
  });

  it("porte le bouton unique vers le lien et la phrase d'ignorance en anglais", () => {
    expect(mail.html).toContain("Choose a new password");
    expect(mail.html.match(/<a /g)).toHaveLength(1);
    expect(mail.text).toContain(RESET_URL);
    expect(mail.text).toContain("If you did not make this request, ignore this email: your password does not change.");
  });

  it("ne cite aucune durée", () => {
    expect(mail.text).not.toMatch(DURATION);
  });
});

describe("langue par défaut des emails de compte", () => {
  it("sans locale, le rendu est identique au rendu français explicite", () => {
    expect(renderVerifyEmail({ url: VERIFY_URL })).toEqual(renderVerifyEmail({ url: VERIFY_URL }, "fr"));
    expect(renderResetPasswordEmail({ url: RESET_URL })).toEqual(renderResetPasswordEmail({ url: RESET_URL }, "fr"));
  });
});
