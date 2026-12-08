import { describe, expect, it } from "vitest";
import { decideSsoResolution, type SsoResolutionInput } from "./sso-policy";

const USER_ID = "user_1";

const MEMBER: SsoResolutionInput = {
  email: "alice@nolvi.test",
  providerDomains: "nolvi.test",
  existingUserId: USER_ID,
  isMemberOfProviderOrg: true,
  hasOtherOrgMembership: false,
  boundAccountIds: [],
  incomingAccountId: "sub-a",
  jitEnabled: true,
  jitRole: "member",
  // D10 : fournisseur sans confiance explicite, dont l'IdP déclare l'email vérifié (cas courant).
  trustIdpEmail: false,
  idTokenEmailVerified: true,
  idTokenEmail: undefined,
  // D9 : domaines du fournisseur prouvés par DNS.
  domainVerified: true,
};

const UNKNOWN: SsoResolutionInput = { ...MEMBER, existingUserId: null, isMemberOfProviderOrg: false };

const LINK = { action: "link", userId: USER_ID, profile: "preserve" };
const CONTINUE = { action: "continue" };
// D5 : un seul code public pour tout refus ; la raison précise reste côté serveur (journal), jamais dans l'URL.
const reject = (reason: string): { action: string; code: string; reason: string } => ({
  action: "reject",
  code: "sso_refused",
  reason,
});

describe("decideSsoResolution : utilisateur existant (D2)", () => {
  const cases: [string, SsoResolutionInput, unknown][] = [
    ["membre de l'organisation du fournisseur, domaine listé", MEMBER, LINK],
    ["domaine de l'email en majuscules", { ...MEMBER, email: "alice@NOLVI.TEST" }, LINK],
    ["espaces autour de l'email", { ...MEMBER, email: " alice@nolvi.test " }, LINK],
    ["domaines en majuscules en base", { ...MEMBER, providerDomains: "NOLVI.test" }, LINK],
    ["plusieurs domaines, le second correspond", { ...MEMBER, providerDomains: "acme.fr,nolvi.test" }, LINK],
    ["sous-domaine de la liste", { ...MEMBER, email: "alice@eu.nolvi.test" }, reject("sso_domain_not_allowed")],
    ["domaine suffixé", { ...MEMBER, email: "alice@nolvi.test.evil" }, reject("sso_domain_not_allowed")],
    ["domaine préfixé", { ...MEMBER, email: "alice@evilnolvi.test" }, reject("sso_domain_not_allowed")],
    ["domaine hors liste", { ...MEMBER, email: "alice@autre.test" }, reject("sso_domain_not_allowed")],
    ["non-membre, JIT actif en member", { ...MEMBER, isMemberOfProviderOrg: false }, reject("sso_not_a_member")],
    ["non-membre, JIT actif en viewer", { ...MEMBER, isMemberOfProviderOrg: false, jitRole: "viewer" }, reject("sso_not_a_member")],
    ["non-membre, JIT inactif", { ...MEMBER, isMemberOfProviderOrg: false, jitEnabled: false }, reject("sso_not_a_member")],
    ["membre, JIT inactif : la liaison ne dépend pas du JIT", { ...MEMBER, jitEnabled: false, jitRole: "" }, LINK],
  ];

  it.each(cases)("%s", (_name, input, expected) => {
    expect(decideSsoResolution(input)).toEqual(expected);
  });
});

describe("decideSsoResolution : membre d'une autre organisation (H1, défense en profondeur)", () => {
  const refused = reject("sso_multi_org_member");

  const cases: [string, SsoResolutionInput, unknown][] = [
    ["membre de la seule organisation du fournisseur", { ...MEMBER, hasOtherOrgMembership: false }, LINK],
    ["membre aussi d'une autre organisation : refusé", { ...MEMBER, hasOtherOrgMembership: true }, refused],
    ["information absente : refusé", { ...MEMBER, hasOtherOrgMembership: undefined }, refused],
    ["information illisible : refusé", { ...MEMBER, hasOtherOrgMembership: "false" }, refused],
    ["autre organisation et identité déjà liée : refusé, même raison", { ...MEMBER, hasOtherOrgMembership: true, boundAccountIds: ["sub-b"] }, refused],
    ["non-membre l'emporte : même raison qu'avant", { ...MEMBER, isMemberOfProviderOrg: false, hasOtherOrgMembership: true }, reject("sso_not_a_member")],
  ];

  it.each(cases)("%s", (_name, input, expected) => {
    expect(decideSsoResolution(input)).toEqual(expected);
  });

  it("n'affecte pas un inconnu créé à la volée", () => {
    expect(decideSsoResolution({ ...UNKNOWN, hasOtherOrgMembership: false })).toEqual(CONTINUE);
  });
});

describe("decideSsoResolution : identité déjà liée (CR-01)", () => {
  const conflict = reject("sso_identity_conflict");

  const cases: [string, SsoResolutionInput, unknown][] = [
    ["aucune identité liée : première liaison", { ...MEMBER, boundAccountIds: [] }, LINK],
    ["même identité déjà liée : reconnexion", { ...MEMBER, boundAccountIds: ["sub-a"] }, LINK],
    ["une autre identité est liée : refusé", { ...MEMBER, boundAccountIds: ["sub-b"] }, conflict],
    ["la bonne et une autre identité liées : refusé", { ...MEMBER, boundAccountIds: ["sub-a", "sub-b"] }, conflict],
    ["identité entrante absente : refusé", { ...MEMBER, boundAccountIds: ["sub-a"], incomingAccountId: undefined }, conflict],
    ["identité entrante vide : refusé", { ...MEMBER, boundAccountIds: ["sub-a"], incomingAccountId: "" }, conflict],
    ["liste des identités altérée : refusé", { ...MEMBER, boundAccountIds: undefined }, conflict],
    ["non-membre l'emporte : même raison qu'avant", { ...MEMBER, isMemberOfProviderOrg: false, boundAccountIds: ["sub-b"] }, reject("sso_not_a_member")],
  ];

  it.each(cases)("%s", (_name, input, expected) => {
    expect(decideSsoResolution(input)).toEqual(expected);
  });
});

describe("decideSsoResolution : utilisateur inconnu (D3)", () => {
  const cases: [string, SsoResolutionInput, unknown][] = [
    ["JIT actif, rôle member", UNKNOWN, CONTINUE],
    ["JIT actif, rôle viewer", { ...UNKNOWN, jitRole: "viewer" }, CONTINUE],
    ["JIT inactif", { ...UNKNOWN, jitEnabled: false }, reject("sso_jit_disabled")],
    ["JIT absent", { ...UNKNOWN, jitEnabled: undefined }, reject("sso_jit_disabled")],
    ["JIT nul", { ...UNKNOWN, jitEnabled: null }, reject("sso_jit_disabled")],
    ["JIT en chaîne \"true\"", { ...UNKNOWN, jitEnabled: "true" }, reject("sso_jit_disabled")],
    ["JIT en nombre 1", { ...UNKNOWN, jitEnabled: 1 }, reject("sso_jit_disabled")],
    ["rôle owner", { ...UNKNOWN, jitRole: "owner" }, reject("sso_jit_role_invalid")],
    ["rôle admin", { ...UNKNOWN, jitRole: "admin" }, reject("sso_jit_role_invalid")],
    ["rôle vide", { ...UNKNOWN, jitRole: "" }, reject("sso_jit_role_invalid")],
    ["rôle nul", { ...UNKNOWN, jitRole: null }, reject("sso_jit_role_invalid")],
    ["rôle absent", { ...UNKNOWN, jitRole: undefined }, reject("sso_jit_role_invalid")],
    ["rôle Viewer avec majuscule", { ...UNKNOWN, jitRole: "Viewer" }, reject("sso_jit_role_invalid")],
    ["JIT inactif l'emporte sur un rôle invalide", { ...UNKNOWN, jitEnabled: false, jitRole: "owner" }, reject("sso_jit_disabled")],
    ["domaine hors liste l'emporte sur le JIT", { ...UNKNOWN, email: "bob@autre.test" }, reject("sso_domain_not_allowed")],
  ];

  it.each(cases)("%s", (_name, input, expected) => {
    expect(decideSsoResolution(input)).toEqual(expected);
  });
});

describe("decideSsoResolution : email", () => {
  it.each([
    ["absent", undefined],
    ["nul", null],
    ["vide", ""],
    ["sans arobase", "alice"],
    ["deux arobases", "a@b@nolvi.test"],
    ["sans partie locale", "@nolvi.test"],
    ["numérique", 42],
  ])("%s est refusé, existant ou non", (_name, email) => {
    expect(decideSsoResolution({ ...MEMBER, email })).toEqual(reject("sso_email_missing"));
    expect(decideSsoResolution({ ...UNKNOWN, email })).toEqual(reject("sso_email_missing"));
  });
});

describe("decideSsoResolution : ligne du fournisseur altérée (échec fermé)", () => {
  it.each([
    ["vide", ""],
    ["séparateurs seuls", " , "],
    ["absent", undefined],
    ["nul", null],
    ["numérique", 42],
    ["entrée invalide", "nolvi.test,*.evil.test"],
    ["joker seul", "*"],
  ])("domaines %s : tout le monde est refusé", (_name, providerDomains) => {
    expect(decideSsoResolution({ ...MEMBER, providerDomains })).toEqual(reject("sso_domain_not_allowed"));
    expect(decideSsoResolution({ ...UNKNOWN, providerDomains })).toEqual(reject("sso_domain_not_allowed"));
  });
});

describe("decideSsoResolution : email_verified de l'IdP (D10, M1)", () => {
  const unverified = reject("sso_email_unverified");

  describe.each([
    ["membre", MEMBER, LINK],
    ["inconnu", UNKNOWN, CONTINUE],
  ])("%s", (_label, base, accepted) => {
    it.each([
      ["non cochée (false), IdP email_verified false", { trustIdpEmail: false, idTokenEmailVerified: false }, unverified],
      ["non cochée (nulle, ancienne ligne), IdP email_verified false", { trustIdpEmail: null, idTokenEmailVerified: false }, unverified],
      ["non cochée (false), IdP email_verified true", { trustIdpEmail: false, idTokenEmailVerified: true }, accepted],
      ["cochée, IdP email_verified false : l'email est accepté tel quel", { trustIdpEmail: true, idTokenEmailVerified: false }, accepted],
      ["cochée, IdP email_verified true", { trustIdpEmail: true, idTokenEmailVerified: true }, accepted],
    ])("%s", (_name, trust, expected) => {
      expect(decideSsoResolution({ ...base, ...trust })).toEqual(expected);
    });
  });
});

describe("decideSsoResolution : cas limites de email_verified et adresse de l'id_token (D10)", () => {
  const unverified = reject("sso_email_unverified");

  describe.each([
    ["membre", MEMBER, LINK],
    ["inconnu", UNKNOWN, CONTINUE],
  ])("%s", (_label, base, accepted) => {
    it.each([
      ["email_verified absent", undefined],
      ["email_verified nul", null],
      ["email_verified en chaîne \"true\"", "true"],
      ["email_verified en nombre 1", 1],
    ])("%s : refusé sur un fournisseur sans confiance", (_name, idTokenEmailVerified) => {
      for (const trustIdpEmail of [false, null, undefined, "true"]) {
        expect(decideSsoResolution({ ...base, trustIdpEmail, idTokenEmailVerified })).toEqual(unverified);
      }
    });

    it.each([
      ["même adresse, casse et espaces différents", " Alice@Nolvi.Test ", accepted],
      ["revendication email absente : l'adresse vient du userinfo", undefined, accepted],
      ["revendication email nulle", null, accepted],
      ["autre adresse : le drapeau vérifié parle d'un autre compte", "autre@nolvi.test", unverified],
      ["autre adresse du même domaine", "bob@nolvi.test", unverified],
      ["revendication email illisible (nombre)", 42, unverified],
    ])("%s", (_name, idTokenEmail, expected) => {
      expect(decideSsoResolution({ ...base, trustIdpEmail: false, idTokenEmailVerified: true, idTokenEmail })).toEqual(expected);
    });

    it("fournisseur de confiance : l'adresse de l'id_token n'est pas comparée, les règles D2 et D3 s'appliquent seules", () => {
      for (const idTokenEmailVerified of [false, undefined, "true"]) {
        expect(decideSsoResolution({ ...base, trustIdpEmail: true, idTokenEmailVerified, idTokenEmail: "autre@nolvi.test" })).toEqual(
          accepted,
        );
      }
    });
  });
});

describe("decideSsoResolution : ordre des refus avec email_verified (D10)", () => {
  const unverifiedInput = { trustIdpEmail: false, idTokenEmailVerified: false };

  it("l'email non vérifié l'emporte sur le non-membre : la raison journalisée reste celle de l'IdP", () => {
    expect(decideSsoResolution({ ...MEMBER, ...unverifiedInput, isMemberOfProviderOrg: false })).toEqual(
      reject("sso_email_unverified"),
    );
  });

  it("le domaine hors liste l'emporte sur l'email non vérifié", () => {
    expect(decideSsoResolution({ ...MEMBER, ...unverifiedInput, email: "alice@autre.test" })).toEqual(reject("sso_domain_not_allowed"));
  });
});

describe("decideSsoResolution : domaine non prouvé (D9, défense en profondeur)", () => {
  const refused = reject("sso_domain_unverified");

  it.each([
    ["faux", false],
    ["nul (ligne antérieure à D9)", null],
    ["absent", undefined],
    ["la chaîne \"true\"", "true"],
  ])("domainVerified %s : refus du membre comme de l'inconnu", (_name, domainVerified) => {
    expect(decideSsoResolution({ ...MEMBER, domainVerified })).toEqual(refused);
    expect(decideSsoResolution({ ...UNKNOWN, domainVerified })).toEqual(refused);
  });

  it("domainVerified vrai garde la liaison du membre et la création de l'inconnu", () => {
    expect(decideSsoResolution({ ...MEMBER, domainVerified: true })).toEqual(LINK);
    expect(decideSsoResolution({ ...UNKNOWN, domainVerified: true })).toEqual(CONTINUE);
  });

  it("vient après le domaine de l'email et avant email_verified (D10)", () => {
    expect(decideSsoResolution({ ...MEMBER, domainVerified: false, email: "alice@autre.test" })).toEqual(
      reject("sso_domain_not_allowed"),
    );
    expect(decideSsoResolution({ ...MEMBER, domainVerified: false, idTokenEmailVerified: false })).toEqual(refused);
  });
});
