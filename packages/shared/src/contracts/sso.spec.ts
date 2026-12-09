import { describe, expect, it } from "vitest";
import {
  DEFAULT_SSO_JIT_ROLE,
  SSO_JIT_ROLES,
  SSO_MAX_DOMAINS,
  SSO_PROVIDER_ID_PATTERN,
  emailDomainOf,
  isSsoJitRole,
  normalizeSsoDomains,
  ssoDomainVerificationIdentifier,
  ssoDomainVerificationRecordName,
} from "./sso";

const label = (length: number): string => "a".repeat(length);
const distinctDomains = (count: number): string[] => Array.from({ length: count }, (_, index) => `site${index}.test`);

describe("SSO_PROVIDER_ID_PATTERN (D5)", () => {
  it.each(["abc", label(32), "acme-2", "a-b", "123"])("accepte %s", (id) => {
    expect(SSO_PROVIDER_ID_PATTERN.test(id)).toBe(true);
  });

  it.each([
    ["2 caractères", "ab"],
    ["33 caractères", label(33)],
    ["majuscule", "Acme"],
    ["souligné", "ac_me"],
    ["point", "ac.me"],
    ["espace", "ac me"],
    ["vide", ""],
    ["saut de ligne final", "acme\n"],
  ])("refuse %s", (_name, id) => {
    expect(SSO_PROVIDER_ID_PATTERN.test(id)).toBe(false);
  });
});

describe("isSsoJitRole (D3)", () => {
  it.each(["viewer", "member"])("accepte %s", (role) => {
    expect(isSsoJitRole(role)).toBe(true);
  });

  it.each(["owner", "admin", "", "Viewer", " viewer", null, undefined, 1, {}])("refuse %j", (role) => {
    expect(isSsoJitRole(role)).toBe(false);
  });

  it("n'expose jamais owner et prend viewer par défaut", () => {
    expect(SSO_JIT_ROLES).toEqual(["viewer", "member"]);
    expect(DEFAULT_SSO_JIT_ROLE).toBe("viewer");
  });
});

describe("normalizeSsoDomains", () => {
  it("passe en minuscules, retire les espaces et les doublons, garde l'ordre", () => {
    expect(normalizeSsoDomains("Nolvi.test, nolvi.test ,acme.fr")).toEqual(["nolvi.test", "acme.fr"]);
  });

  it("accepte aussi un tableau", () => {
    expect(normalizeSsoDomains([" Nolvi.test ", "acme.fr", "NOLVI.test"])).toEqual(["nolvi.test", "acme.fr"]);
  });

  it("accepte 10 domaines distincts et refuse 11", () => {
    expect(normalizeSsoDomains(distinctDomains(SSO_MAX_DOMAINS))).toHaveLength(SSO_MAX_DOMAINS);
    expect(normalizeSsoDomains(distinctDomains(SSO_MAX_DOMAINS + 1))).toBeNull();
  });

  it("compte les domaines distincts : 11 entrées dont un doublon passent", () => {
    expect(normalizeSsoDomains([...distinctDomains(SSO_MAX_DOMAINS), "site0.test"])).toHaveLength(SSO_MAX_DOMAINS);
  });

  it.each([
    ["chaîne vide", ""],
    ["séparateurs seuls", " , "],
    ["tableau vide", []],
  ])("refuse %s", (_name, raw) => {
    expect(normalizeSsoDomains(raw)).toBeNull();
  });

  it.each([
    ["joker", "*.nolvi.test"],
    ["schéma", "https://nolvi.test"],
    ["chemin", "nolvi.test/x"],
    ["arobase", "a@nolvi.test"],
    ["sans point", "localhost"],
    ["port", "nolvi.test:443"],
    ["point final", "nolvi.test."],
    ["étiquette vide", "nolvi..test"],
    ["tiret en tête", "-nolvi.test"],
    ["tiret en queue", "nolvi-.test"],
    ["souligné", "no_lvi.test"],
    ["suffixe numérique", "nolvi.123"],
    ["suffixe d'une lettre", "nolvi.t"],
    ["une entrée invalide parmi des valides", "nolvi.test,localhost"],
  ])("refuse %s", (_name, raw) => {
    expect(normalizeSsoDomains(raw)).toBeNull();
  });

  it("accepte une étiquette de 63 caractères et refuse une de 64", () => {
    expect(normalizeSsoDomains(`${label(63)}.test`)).toEqual([`${label(63)}.test`]);
    expect(normalizeSsoDomains(`${label(64)}.test`)).toBeNull();
  });

  it("refuse un nom de plus de 253 caractères", () => {
    const long = `${[label(63), label(63), label(63), label(60)].join(".")}.test`;

    expect(long.length).toBeGreaterThan(253);
    expect(normalizeSsoDomains(long)).toBeNull();
  });
});

describe("emailDomainOf (D2)", () => {
  it("rend le domaine en minuscules sans les espaces", () => {
    expect(emailDomainOf(" Alice@Nolvi.Test ")).toBe("nolvi.test");
  });

  it.each(["alice", "", "@nolvi.test", "a@b@nolvi.test", "alice@", "alice@localhost", "alice@nolvi.test/x", 42, null, undefined])("rend null pour %j", (email) => {
    expect(emailDomainOf(email)).toBeNull();
  });

  it("garde un sous-domaine tel quel, il ne vaut pas le domaine parent", () => {
    expect(emailDomainOf("alice@eu.nolvi.test")).toBe("eu.nolvi.test");
  });
});

describe("identifiant et nom TXT de la preuve de domaine (D9)", () => {
  it("l'identifiant de la ligne verification est celui du plugin : _<préfixe>-<providerId>", () => {
    expect(ssoDomainVerificationIdentifier("acme")).toBe("_nolvi-sso-acme");
  });

  it("le nom TXT est l'identifiant suivi du domaine", () => {
    expect(ssoDomainVerificationRecordName("acme", "exemple.fr")).toBe("_nolvi-sso-acme.exemple.fr");
  });
});
