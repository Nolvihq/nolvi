import { describe, expect, it } from "vitest";
import type { SsoProviderDto } from "@nolvi/shared";
import { ApiError } from "@/shared/api/client";
import {
  buildSsoUpdate,
  EMPTY_SSO_FORM_VALUES,
  firstInvalidSsoField,
  isHttpsIssuer,
  isSsoProviderIdInput,
  jitRoleLabel,
  jitRoleOptions,
  redirectUriPreview,
  ssoErrorField,
  ssoErrorMessageKey,
  ssoFormValuesFromProvider,
  ssoVerificationError,
  ssoPageState,
  toCreateSsoInput,
  validateSsoEditForm,
  validateSsoForm,
  type SsoFormValues,
} from "./model";

const codeError = (status: number, code: string) => new ApiError(status, { code, message: "MESSAGE BRUT DU SERVEUR" });

describe("isSsoProviderIdInput", () => {
  it("accepte 3 à 32 minuscules, chiffres et tirets", () => {
    for (const value of ["abc", "a".repeat(32), "acme-2"]) expect(isSsoProviderIdInput(value)).toBe(true);
  });

  it("refuse trop court, trop long, majuscule ou caractère hors format", () => {
    for (const value of ["ab", "a".repeat(33), "Acme", "ac_me", "", "ac me"]) expect(isSsoProviderIdInput(value)).toBe(false);
  });
});

describe("isHttpsIssuer", () => {
  it("accepte une adresse https", () => {
    expect(isHttpsIssuer("https://auth.example.com/application/o/nolvi/")).toBe(true);
  });

  it("refuse http (même en boucle locale), le vide et une adresse sans schéma", () => {
    for (const value of ["http://auth.example.com", "http://127.0.0.1:9000", "", "auth.example.com"]) {
      expect(isHttpsIssuer(value)).toBe(false);
    }
  });
});

describe("redirectUriPreview", () => {
  it("construit l'adresse de rappel depuis l'origine et l'identifiant", () => {
    expect(redirectUriPreview("https://nolvi.exemple.fr", "acme")).toBe("https://nolvi.exemple.fr/api/auth/sso/callback/acme");
  });

  it("rend une chaîne vide pour un identifiant invalide", () => {
    expect(redirectUriPreview("https://nolvi.exemple.fr", "Ac")).toBe("");
    expect(redirectUriPreview("https://nolvi.exemple.fr", "")).toBe("");
  });
});

describe("ssoErrorMessageKey", () => {
  it.each([
    ["provider_id_taken", "settings-sso:errors.provider_id_taken"],
    ["provider_id_reserved", "settings-sso:errors.provider_id_reserved"],
    ["provider_exists", "settings-sso:errors.provider_exists"],
    ["origin_not_allowed", "settings-sso:errors.origin_not_allowed"],
    ["discovery_failed", "settings-sso:errors.discovery_failed"],
    ["no_signing_keys", "settings-sso:errors.no_signing_keys"],
    ["identity_locked", "settings-sso:errors.identity_locked"],
  ])("code %s -> %s", (code, key) => {
    expect(ssoErrorMessageKey(codeError(409, code))).toBe(key);
  });

  it("403 -> forbidden, 429 -> rate_limited (par le statut)", () => {
    expect(ssoErrorMessageKey(new ApiError(403))).toBe("settings-sso:errors.forbidden");
    expect(ssoErrorMessageKey(new ApiError(429))).toBe("settings-sso:errors.rate_limited");
  });

  it("le code prime sur le statut", () => {
    expect(ssoErrorMessageKey(codeError(403, "provider_exists"))).toBe("settings-sso:errors.provider_exists");
  });

  it("code inconnu, 500 ou erreur simple -> generic", () => {
    expect(ssoErrorMessageKey(codeError(409, "autre"))).toBe("settings-sso:errors.generic");
    expect(ssoErrorMessageKey(new ApiError(500))).toBe("settings-sso:errors.generic");
    expect(ssoErrorMessageKey(new Error("boom"))).toBe("settings-sso:errors.generic");
    expect(ssoErrorMessageKey(null)).toBe("settings-sso:errors.generic");
  });
});

describe("ssoErrorField", () => {
  it("identifiant pour provider_id_taken et provider_id_reserved", () => {
    expect(ssoErrorField(codeError(409, "provider_id_taken"))).toBe("providerId");
    expect(ssoErrorField(codeError(409, "provider_id_reserved"))).toBe("providerId");
  });

  it("émetteur pour origin_not_allowed, discovery_failed et no_signing_keys", () => {
    for (const code of ["origin_not_allowed", "discovery_failed", "no_signing_keys"]) {
      expect(ssoErrorField(codeError(400, code))).toBe("issuer");
    }
  });

  it("aucun champ pour les autres erreurs", () => {
    expect(ssoErrorField(codeError(409, "identity_locked"))).toBe("clientId");
    expect(ssoErrorField(codeError(409, "provider_exists"))).toBeNull();
    expect(ssoErrorField(new ApiError(500))).toBeNull();
    expect(ssoErrorField(new Error("boom"))).toBeNull();
  });
});

const validValues: SsoFormValues = {
  providerId: "acme",
  issuer: "https://auth.exemple.fr/application/o/nolvi/",
  clientId: "client-123",
  clientSecret: "secret-456",
  domains: "Nolvi.test, acme.fr",
  jitEnabled: false,
  jitRole: "viewer",
  trustIdpEmail: false,
};

describe("validateSsoForm", () => {
  it("ne signale rien pour des valeurs valides", () => {
    expect(validateSsoForm(validValues)).toEqual({});
  });

  it("signale vide (required) puis format, champ par champ", () => {
    const errors = validateSsoForm({ ...validValues, providerId: "", issuer: "http://x.fr", clientId: " ", clientSecret: "", domains: "a@b.fr" });

    expect(errors).toEqual({
      providerId: "required",
      issuer: "format",
      clientId: "required",
      clientSecret: "required",
      domains: "format",
    });
  });

  it("refuse un identifiant en majuscules sans le réécrire", () => {
    expect(validateSsoForm({ ...validValues, providerId: "Acme" }).providerId).toBe("format");
  });

  it("exige au moins un domaine", () => {
    expect(validateSsoForm({ ...validValues, domains: " , " }).domains).toBe("required");
  });
});

describe("firstInvalidSsoField", () => {
  it("suit l'ordre du formulaire", () => {
    expect(firstInvalidSsoField({ domains: "required", issuer: "format" })).toBe("issuer");
    expect(firstInvalidSsoField({})).toBeNull();
  });
});

describe("toCreateSsoInput", () => {
  it("normalise les domaines et rogne les champs", () => {
    expect(toCreateSsoInput({ ...validValues, clientSecret: " secret-456 " })).toEqual({
      providerId: "acme",
      issuer: "https://auth.exemple.fr/application/o/nolvi/",
      clientId: "client-123",
      clientSecret: "secret-456",
      domains: ["nolvi.test", "acme.fr"],
      jitEnabled: false,
      jitRole: "viewer",
      trustIdpEmail: false,
    });
  });

  it("envoie trustIdpEmail true quand la case est cochée (D10)", () => {
    expect(toCreateSsoInput({ ...validValues, trustIdpEmail: true })?.trustIdpEmail).toBe(true);
  });

  it("garde le rôle choisi mais envoie jitEnabled false quand l'interrupteur est éteint", () => {
    const input = toCreateSsoInput({ ...validValues, jitEnabled: false, jitRole: "member" });

    expect(input?.jitEnabled).toBe(false);
    expect(input?.jitRole).toBe("member");
  });

  it("rend null si les valeurs sont invalides", () => {
    expect(toCreateSsoInput({ ...validValues, domains: "" })).toBeNull();
  });
});

describe("confiance dans l'email de l'IdP (D10)", () => {
  it("la case est décochée par défaut", () => {
    expect(EMPTY_SSO_FORM_VALUES.trustIdpEmail).toBe(false);
  });
});

describe("rôle des comptes créés à la volée (D3)", () => {
  it("propose lecteur puis membre, jamais propriétaire", () => {
    expect(jitRoleOptions()).toEqual([
      { value: "viewer", label: "Lecteur" },
      { value: "member", label: "Membre" },
    ]);
  });

  it("le rôle par défaut du formulaire est lecteur et l'interrupteur est éteint", () => {
    expect(EMPTY_SSO_FORM_VALUES.jitRole).toBe("viewer");
    expect(EMPTY_SSO_FORM_VALUES.jitEnabled).toBe(false);
    expect(jitRoleLabel("viewer")).toBe("Lecteur");
  });
});

describe("ssoPageState", () => {
  const base = { isRoleLoading: false, isOwner: true, isError: false, isPending: false, hasProvider: false, isCreating: false };

  it("chargement tant que le rôle est inconnu", () => {
    expect(ssoPageState({ ...base, isRoleLoading: true })).toBe("loading");
  });

  it("accès réservé à un non-owner, même si une donnée traîne en cache", () => {
    expect(ssoPageState({ ...base, isOwner: false, hasProvider: true })).toBe("forbidden");
  });

  it("erreur, chargement, vide", () => {
    expect(ssoPageState({ ...base, isError: true })).toBe("error");
    expect(ssoPageState({ ...base, isPending: true })).toBe("loading");
    expect(ssoPageState(base)).toBe("empty");
  });

  it("création seulement depuis l'état vide", () => {
    expect(ssoPageState({ ...base, isCreating: true })).toBe("create");
  });

  it("D8 : un fournisseur existant l'emporte sur la création en cours", () => {
    expect(ssoPageState({ ...base, hasProvider: true, isCreating: true })).toBe("read");
  });
});

// Modification (SSO-01, D5, D6) : seuls les champs changés ou non vides partent, jamais l'émetteur ni l'identifiant.
const initialProvider: SsoProviderDto = {
  providerId: "acme",
  issuer: "https://auth.exemple.fr/application/o/nolvi/",
  domains: ["nolvi.test", "acme.fr"],
  clientIdLastFour: "a1b2",
  jitEnabled: false,
  jitRole: "viewer",
  trustIdpEmail: false,
  domainVerified: true,
  redirectURI: "https://nolvi.exemple.fr/api/auth/sso/callback/acme",
};

describe("ssoFormValuesFromProvider", () => {
  it("préremplit domaines, interrupteur et rôle, jamais les identifiants client", () => {
    expect(ssoFormValuesFromProvider({ ...initialProvider, jitEnabled: true, jitRole: "member" })).toEqual({
      providerId: "acme",
      issuer: "https://auth.exemple.fr/application/o/nolvi/",
      clientId: "",
      clientSecret: "",
      domains: "nolvi.test, acme.fr",
      jitEnabled: true,
      jitRole: "member",
      trustIdpEmail: false,
    });
  });

  it("reprend la confiance dans l'email de l'IdP du fournisseur (D10)", () => {
    expect(ssoFormValuesFromProvider({ ...initialProvider, trustIdpEmail: true }).trustIdpEmail).toBe(true);
  });
});

describe("buildSsoUpdate", () => {
  const unchanged = ssoFormValuesFromProvider(initialProvider);

  it("rend {} quand rien ne change et que les deux identifiants sont vides", () => {
    expect(buildSsoUpdate(initialProvider, unchanged)).toEqual({});
  });

  it("n'envoie que le secret quand seul le secret est saisi", () => {
    expect(buildSsoUpdate(initialProvider, { ...unchanged, clientSecret: " s " })).toEqual({ clientSecret: "s" });
  });

  it("n'envoie que l'identifiant client quand seul celui-ci est saisi", () => {
    expect(buildSsoUpdate(initialProvider, { ...unchanged, clientId: "nouveau" })).toEqual({ clientId: "nouveau" });
  });

  it("n'envoie que les domaines quand seuls les domaines changent", () => {
    expect(buildSsoUpdate(initialProvider, { ...unchanged, domains: "Acme.fr" })).toEqual({ domains: ["acme.fr"] });
  });

  it("ne considère pas un simple changement d'ordre ou de casse comme une modification", () => {
    expect(buildSsoUpdate(initialProvider, { ...unchanged, domains: "ACME.fr, nolvi.test" })).toEqual({});
  });

  it("envoie l'interrupteur et le rôle quand la création de comptes est allumée avec membre", () => {
    expect(buildSsoUpdate(initialProvider, { ...unchanged, jitEnabled: true, jitRole: "member" })).toEqual({
      jitEnabled: true,
      jitRole: "member",
    });
  });

  it("n'envoie pas trustIdpEmail quand la case n'a pas changé (D10)", () => {
    expect(buildSsoUpdate(initialProvider, { ...unchanged, trustIdpEmail: false })).toEqual({});
    const trusted = { ...initialProvider, trustIdpEmail: true };
    expect(buildSsoUpdate(trusted, ssoFormValuesFromProvider(trusted))).toEqual({});
  });

  it("envoie trustIdpEmail true quand la case est cochée, false quand elle est décochée (D10)", () => {
    expect(buildSsoUpdate(initialProvider, { ...unchanged, trustIdpEmail: true })).toEqual({ trustIdpEmail: true });
    const trusted = { ...initialProvider, trustIdpEmail: true };
    expect(buildSsoUpdate(trusted, { ...ssoFormValuesFromProvider(trusted), trustIdpEmail: false })).toEqual({ trustIdpEmail: false });
  });

  it("n'envoie que le rôle quand seul le rôle change", () => {
    expect(buildSsoUpdate(initialProvider, { ...unchanged, jitRole: "member" })).toEqual({ jitRole: "member" });
  });

  it("n'envoie jamais un identifiant client ou un secret vide ou blanc", () => {
    const update = buildSsoUpdate(initialProvider, { ...unchanged, clientId: "", clientSecret: "   " });

    expect(update).not.toBeNull();
    expect(Object.keys(update ?? {})).not.toContain("clientId");
    expect(Object.keys(update ?? {})).not.toContain("clientSecret");
  });

  it("n'envoie jamais l'émetteur ni l'identifiant du fournisseur, même modifiés dans les valeurs", () => {
    const update = buildSsoUpdate(initialProvider, { ...unchanged, issuer: "https://autre.exemple.fr", providerId: "autre" });

    expect(Object.keys(update ?? {})).not.toContain("issuer");
    expect(Object.keys(update ?? {})).not.toContain("providerId");
  });

  it("rend null quand les domaines saisis sont invalides", () => {
    expect(buildSsoUpdate(initialProvider, { ...unchanged, domains: "a@b.fr" })).toBeNull();
    expect(buildSsoUpdate(initialProvider, { ...unchanged, domains: "" })).toBeNull();
  });
});

describe("validateSsoEditForm", () => {
  const unchanged = ssoFormValuesFromProvider(initialProvider);

  it("accepte les deux identifiants vides : ils sont conservés", () => {
    expect(validateSsoEditForm(unchanged)).toEqual({});
  });

  it("ne vérifie que les domaines", () => {
    expect(validateSsoEditForm({ ...unchanged, domains: " , " })).toEqual({ domains: "required" });
    expect(validateSsoEditForm({ ...unchanged, domains: "a@b.fr" })).toEqual({ domains: "format" });
  });
});

// D9 : erreurs de la preuve DNS. Le texte vient du catalogue, choisi par le code et le statut ; le message du serveur
// n'est jamais rendu, et un domaine du corps n'est gardé que s'il est l'un des domaines du fournisseur.
describe("ssoVerificationError", () => {
  const DOMAINS = ["nolvi.test", "acme.fr"];
  const PLUGIN_TEXT = "Unable to verify domain ownership for acme.fr. Try again later";
  const failed = (extra: Record<string, unknown>) =>
    new ApiError(400, { code: "domain_verification_failed", message: PLUGIN_TEXT, ...extra });

  it("échec qui nomme un domaine du fournisseur : clé avec domaine, sans rafraîchissement", () => {
    expect(ssoVerificationError(failed({ domain: "acme.fr" }), DOMAINS)).toEqual({
      messageKey: "settings-sso:errors.domain_verification_failed_for",
      domain: "acme.fr",
      refresh: null,
    });
  });

  it.each([
    ["un domaine hors de la liste", { domain: "evil.test" }],
    ["aucun domaine", {}],
    ["un domaine qui n'est pas une chaîne", { domain: 42 }],
  ])("échec avec %s : clé sans domaine", (_label, extra) => {
    expect(ssoVerificationError(failed(extra), DOMAINS)).toEqual({
      messageKey: "settings-sso:errors.domain_verification_failed",
      domain: null,
      refresh: null,
    });
  });

  it("déjà vérifié : relit le fournisseur ; jeton expiré : relit le jeton", () => {
    expect(ssoVerificationError(new ApiError(409, { code: "domain_already_verified" }), DOMAINS)).toEqual({
      messageKey: "settings-sso:errors.domain_already_verified",
      domain: null,
      refresh: "provider",
    });
    expect(ssoVerificationError(new ApiError(409, { code: "domain_verification_expired" }), DOMAINS)).toEqual({
      messageKey: "settings-sso:errors.domain_verification_expired",
      domain: null,
      refresh: "token",
    });
  });

  it("429 et 403 ont leur texte", () => {
    expect(ssoVerificationError(new ApiError(429, undefined), DOMAINS).messageKey).toBe("settings-sso:errors.rate_limited");
    expect(ssoVerificationError(new ApiError(403, { message: "Forbidden" }), DOMAINS).messageKey).toBe("settings-sso:errors.forbidden");
  });

  it.each([
    ["une erreur 500", new ApiError(500, { message: PLUGIN_TEXT })],
    ["une erreur 400 d'un autre code", new ApiError(400, { code: "provider_exists" })],
    ["une erreur hors API", new Error(PLUGIN_TEXT)],
  ])("%s donne le texte générique de la vérification", (_label, error) => {
    expect(ssoVerificationError(error, DOMAINS)).toEqual({
      messageKey: "settings-sso:errors.verify_generic",
      domain: null,
      refresh: null,
    });
  });
});
