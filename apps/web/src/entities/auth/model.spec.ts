import { describe, expect, it } from "vitest";
import { SIGNUP_ERROR_CODE, type PublicSignupConfigDto } from "@kessel/shared";
import { AuthRequestError } from "@/shared/lib/auth";
import {
  authErrorField,
  authErrorMessage,
  canSubmitSignup,
  installCodeInputValue,
  loginTabs,
  resendOutcome,
  urlWithoutToken,
  validateNewPassword,
} from "./model";

const GENERIC = "Une erreur est survenue. Réessayez.";

describe("authErrorMessage", () => {
  it.each([
    ["INVALID_EMAIL_OR_PASSWORD", 401, "Email ou mot de passe incorrect."],
    [
      "EMAIL_NOT_VERIFIED",
      403,
      "Votre adresse email n'est pas encore confirmée. Ouvrez le lien reçu par email.",
    ],
    [SIGNUP_ERROR_CODE.SIGNUP_CLOSED, 403, "Les inscriptions sont fermées sur cette instance."],
    [
      SIGNUP_ERROR_CODE.INSTALL_CODE_INVALID,
      403,
      "Code d'installation incorrect. Relisez-le dans les journaux du conteneur : il change à chaque redémarrage tant qu'aucun compte n'existe.",
    ],
    [
      SIGNUP_ERROR_CODE.CAPTCHA_INVALID,
      400,
      "La vérification anti-robot a échoué. Réessayez.",
    ],
    [
      SIGNUP_ERROR_CODE.DISPOSABLE_EMAIL,
      400,
      "Les adresses email jetables ne sont pas acceptées. Utilisez une autre adresse. Si la vôtre est légitime, contactez l'administrateur de l'instance.",
    ],
    [
      SIGNUP_ERROR_CODE.TERMS_REQUIRED,
      400,
      "Acceptez les conditions d'utilisation et la politique de confidentialité pour créer un compte.",
    ],
    ["PASSWORD_TOO_SHORT", 400, "Le mot de passe doit contenir au moins 8 caractères."],
    ["PASSWORD_TOO_LONG", 400, "Le mot de passe ne peut pas dépasser 128 caractères."],
  ])("code %s donne le texte de la table", (code, status, expected) => {
    expect(authErrorMessage(new AuthRequestError(status, code))).toBe(expected);
  });

  it("statut 429 donne le message de trop de tentatives, avec ou sans code", () => {
    const expected = "Trop de tentatives. Réessayez dans quelques minutes.";
    expect(authErrorMessage(new AuthRequestError(429, null))).toBe(expected);
    expect(authErrorMessage(new AuthRequestError(429, "RATE_LIMITED"))).toBe(expected);
  });

  it("un code inconnu donne le message générique, jamais le texte du serveur", () => {
    expect(authErrorMessage(new AuthRequestError(500, "SOMETHING_NEW"))).toBe(GENERIC);
    expect(authErrorMessage(new AuthRequestError(400, null))).toBe(GENERIC);
  });

  it("une erreur réseau ou inconnue donne le message générique", () => {
    expect(authErrorMessage(new TypeError("Failed to fetch"))).toBe(GENERIC);
    expect(authErrorMessage("boom")).toBe(GENERIC);
    expect(authErrorMessage(undefined)).toBe(GENERIC);
  });
});

describe("canSubmitSignup", () => {
  it("refuse tant que la case d'acceptation n'est pas cochée", () => {
    expect(canSubmitSignup({ acceptTerms: false, firstAccount: false, installCode: "" })).toBe(false);
  });

  it("accepte quand la case est cochée hors premier compte", () => {
    expect(canSubmitSignup({ acceptTerms: true, firstAccount: false, installCode: "" })).toBe(true);
  });

  it("premier compte : refuse un code de moins de 8 caractères normalisés", () => {
    expect(canSubmitSignup({ acceptTerms: true, firstAccount: true, installCode: "abcd-ef" })).toBe(false);
    expect(canSubmitSignup({ acceptTerms: true, firstAccount: true, installCode: "" })).toBe(false);
  });

  it("premier compte : accepte un code de 8 caractères normalisés, séparateurs ignorés", () => {
    expect(canSubmitSignup({ acceptTerms: true, firstAccount: true, installCode: "abcd efgh" })).toBe(true);
    expect(canSubmitSignup({ acceptTerms: true, firstAccount: true, installCode: "ABCD-EFGH" })).toBe(true);
  });

  it("premier compte : la case reste obligatoire même avec un code valide", () => {
    expect(canSubmitSignup({ acceptTerms: false, firstAccount: true, installCode: "ABCDEFGH" })).toBe(false);
  });
});

describe("resendOutcome", () => {
  const SENT = "Si ce compte attend sa confirmation, un nouvel email vient d'être envoyé.";

  it("succès : texte identique, que le compte existe ou non", () => {
    expect(resendOutcome(null)).toEqual({ kind: "sent", message: SENT });
  });

  it("refus du serveur autre que 429 : même texte, rien ne révèle l'existence du compte", () => {
    expect(resendOutcome(new AuthRequestError(400, "USER_NOT_FOUND"))).toEqual({ kind: "sent", message: SENT });
    expect(resendOutcome(new AuthRequestError(404, null))).toEqual({ kind: "sent", message: SENT });
  });

  it("429 : message de trop de tentatives, en erreur", () => {
    expect(resendOutcome(new AuthRequestError(429, null))).toEqual({
      kind: "error",
      message: "Trop de tentatives. Réessayez dans quelques minutes.",
    });
  });

  it("erreur réseau : message générique, en erreur", () => {
    expect(resendOutcome(new TypeError("Failed to fetch"))).toEqual({
      kind: "error",
      message: "Une erreur est survenue. Réessayez.",
    });
  });
});

function config(overrides: Partial<PublicSignupConfigDto>): PublicSignupConfigDto {
  return {
    mode: "open",
    signupOpen: true,
    firstAccount: false,
    captchaEnabled: false,
    smtpConfigured: true,
    termsVersion: "2026-11-20",
    privacyVersion: "2026-11-20",
    ai: null,
    ...overrides,
  };
}

describe("loginTabs", () => {
  it("chargement : aucun onglet, la connexion reste utilisable", () => {
    expect(loginTabs(null)).toEqual({ tabs: [], defaultTab: "login", configUnavailable: false });
  });

  it("mode fermé, instance vide : seul l'onglet du premier compte, présélectionné", () => {
    const result = loginTabs(config({ mode: "closed", signupOpen: true, firstAccount: true }));
    expect(result).toEqual({ tabs: ["first-account"], defaultTab: "first-account", configUnavailable: false });
  });

  it("mode fermé avec des comptes : connexion seule", () => {
    const result = loginTabs(config({ mode: "closed", signupOpen: false, firstAccount: false }));
    expect(result).toEqual({ tabs: ["login"], defaultTab: "login", configUnavailable: false });
  });

  it("mode ouvert : connexion et inscription, connexion par défaut", () => {
    expect(loginTabs(config({}))).toEqual({
      tabs: ["login", "signup"],
      defaultTab: "login",
      configUnavailable: false,
    });
  });

  it("erreur de config : connexion seule et drapeau d'aide", () => {
    expect(loginTabs("error")).toEqual({ tabs: ["login"], defaultTab: "login", configUnavailable: true });
  });
});

describe("installCodeInputValue", () => {
  it("normalise la saisie et l'affiche en XXXX-XXXX", () => {
    expect(installCodeInputValue("abcd efgh")).toBe("ABCD-EFGH");
    expect(installCodeInputValue("abcd-efgh")).toBe("ABCD-EFGH");
  });

  it("n'ajoute pas de tiret tant que le premier groupe n'est pas complet", () => {
    expect(installCodeInputValue("")).toBe("");
    expect(installCodeInputValue("abcd")).toBe("ABCD");
    expect(installCodeInputValue("abcde")).toBe("ABCD-E");
  });

  it("revient à ABCD quand on efface le caractère après le tiret", () => {
    expect(installCodeInputValue("ABCD-")).toBe("ABCD");
  });

  it("tronque au-delà de 8 caractères", () => {
    expect(installCodeInputValue("abcdefghij")).toBe("ABCD-EFGH");
  });
});

describe("authErrorField", () => {
  it.each([
    ["INVALID_EMAIL_OR_PASSWORD", "password"],
    [SIGNUP_ERROR_CODE.DISPOSABLE_EMAIL, "email"],
    ["PASSWORD_TOO_SHORT", "password"],
    ["PASSWORD_TOO_LONG", "password"],
    [SIGNUP_ERROR_CODE.INSTALL_CODE_INVALID, "install-code"],
  ])("code %s pointe le champ %s", (code, field) => {
    expect(authErrorField(new AuthRequestError(400, code))).toBe(field);
  });

  it("n'en désigne aucun pour les erreurs de formulaire, inconnues ou réseau", () => {
    expect(authErrorField(new AuthRequestError(403, "EMAIL_NOT_VERIFIED"))).toBeNull();
    expect(authErrorField(new AuthRequestError(429, null))).toBeNull();
    expect(authErrorField(new TypeError("Failed to fetch"))).toBeNull();
    expect(authErrorField(null)).toBeNull();
  });
});

describe("validateNewPassword", () => {
  it("refuse un mot de passe de 7 caractères", () => {
    expect(validateNewPassword("a".repeat(7), "a".repeat(7))).toBe("PASSWORD_TOO_SHORT");
  });

  it("refuse un mot de passe de 129 caractères", () => {
    expect(validateNewPassword("a".repeat(129), "a".repeat(129))).toBe("PASSWORD_TOO_LONG");
  });

  it("refuse deux saisies différentes", () => {
    expect(validateNewPassword("motdepasse1", "motdepasse2")).toBe("MISMATCH");
  });

  it("accepte 8 et 128 caractères identiques", () => {
    expect(validateNewPassword("a".repeat(8), "a".repeat(8))).toBeNull();
    expect(validateNewPassword("a".repeat(128), "a".repeat(128))).toBeNull();
  });

  it("signale la longueur avant l'écart entre les deux saisies", () => {
    expect(validateNewPassword("court", "autre")).toBe("PASSWORD_TOO_SHORT");
  });
});

describe("urlWithoutToken", () => {
  it("retire le jeton de la requête et garde le chemin", () => {
    expect(urlWithoutToken("https://kessel.example/reset-password?token=abc123")).toBe(
      "https://kessel.example/reset-password",
    );
  });

  it("garde les autres paramètres et le fragment", () => {
    expect(urlWithoutToken("https://kessel.example/reset-password?lang=fr&token=abc#haut")).toBe(
      "https://kessel.example/reset-password?lang=fr#haut",
    );
  });

  it("laisse intacte une URL sans jeton", () => {
    expect(urlWithoutToken("https://kessel.example/reset-password?error=INVALID_TOKEN")).toBe(
      "https://kessel.example/reset-password?error=INVALID_TOKEN",
    );
  });
});
