import { describe, expect, it } from "vitest";
import {
  contactEmailMissingHint,
  canToggleVatOnDebits,
  clientOrgEditSchema,
  isLegacySiren,
  isValidContactEmail,
  issuableClientErrors,
  normalizeSiren,
  sirenMismatchMessage,
  toClientOrgPatch,
  toNonOwnerClientOrgPatch,
  toSellerSettingsPatch,
  validateClientSiren,
  validateSellerLegalForm,
  validateSellerSiret,
} from "./model";

const VALID_SIREN = "552100554";
const VALID_SIRET = "73282932000074";
const SELLER_SIRET = "55210055400005";
const SIRET_MESSAGE = "Saisissez un SIRET valide de 14 chiffres.";
const ROUTING_SELLER_MESSAGE =
  "Adresse invalide : elle doit commencer par votre SIREN, puis des suffixes séparés par « _ » (lettres, chiffres, « . », « - »).";
const ROUTING_CLIENT_MESSAGE =
  "Adresse invalide : elle doit commencer par le SIREN du client, puis des suffixes séparés par « _ ».";
const PUBLIC_SIRET_MESSAGE = "Un SIRET de 14 chiffres est requis pour une entité publique.";

describe("normalizeSiren", () => {
  it("retire espaces, points, tirets", () => {
    expect(normalizeSiren("552 100.554")).toBe("552100554");
    expect(normalizeSiren("552-100-554")).toBe("552100554");
  });
});

describe("validateSellerSiret", () => {
  it("valide avec séparateurs", () => {
    expect(validateSellerSiret("552 100 554 00005")).toBeNull();
  });
  it("refuse SIREN 9 chiffres, Luhn incorrect, non numérique, vide", () => {
    expect(validateSellerSiret("552100554")).toBe(SIRET_MESSAGE);
    expect(validateSellerSiret("55210055400006")).toBe(SIRET_MESSAGE);
    expect(validateSellerSiret("abc")).toBe(SIRET_MESSAGE);
    expect(validateSellerSiret("")).toBe(SIRET_MESSAGE);
  });
});

describe("isLegacySiren", () => {
  it("vrai seulement pour exactement 9 chiffres", () => {
    expect(isLegacySiren("552100554")).toBe(true);
    expect(isLegacySiren("552 100 554")).toBe(true);
    expect(isLegacySiren("55210055400005")).toBe(false);
    expect(isLegacySiren("")).toBe(false);
  });
});

describe("canToggleVatOnDebits", () => {
  it("NORMAL seulement, fail-closed sinon", () => {
    expect(canToggleVatOnDebits("NORMAL")).toBe(true);
    expect(canToggleVatOnDebits("FRANCHISE")).toBe(false);
    expect(canToggleVatOnDebits("INTRACOM")).toBe(false);
    expect(canToggleVatOnDebits(null)).toBe(false);
    expect(canToggleVatOnDebits(undefined)).toBe(false);
  });
});

describe("validateClientSiren", () => {
  it("longueur incorrecte", () => {
    expect(validateClientSiren("123")).toBe("Saisissez 9 chiffres (SIREN) ou 14 chiffres (SIRET).");
    expect(validateClientSiren("12345678a")).toBe("Saisissez 9 chiffres (SIREN) ou 14 chiffres (SIRET).");
  });
  it("Luhn incorrect", () => {
    expect(validateClientSiren("552100555")).toBe("Numéro invalide : le numéro de contrôle est incorrect.");
  });
  it("vide est facultatif (B-09)", () => {
    expect(validateClientSiren("")).toBeNull();
    expect(validateClientSiren("  ")).toBeNull();
  });
  it("SIREN et SIRET valides", () => {
    expect(validateClientSiren(VALID_SIREN)).toBeNull();
    expect(validateClientSiren(VALID_SIRET)).toBeNull();
  });
});

describe("clientOrgEditSchema", () => {
  const base = {
    name: "Acme",
    siren: "",
    country: "FR",
    street: "",
    postalCode: "",
    city: "",
    isPublicEntity: false,
    routingAddress: "",
  };
  it("nom vide -> Nom requis.", () => {
    const r = clientOrgEditSchema.safeParse({ ...base, name: "  " });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0].message).toBe("Nom requis.");
  });
  it("adresse vide acceptée (B-09)", () => {
    expect(clientOrgEditSchema.safeParse(base).success).toBe(true);
  });
  it("SIREN invalide bloque", () => {
    const r = clientOrgEditSchema.safeParse({ ...base, siren: "123" });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0].path).toEqual(["siren"]);
  });
  it("pays invalide bloque", () => {
    expect(clientOrgEditSchema.safeParse({ ...base, country: "FRA" }).success).toBe(false);
  });
  it("routage préfixé par le SIREN accepté", () => {
    expect(clientOrgEditSchema.safeParse({ ...base, siren: VALID_SIREN, routingAddress: "552100554_A" }).success).toBe(
      true,
    );
  });
  it("routage au mauvais préfixe refusé", () => {
    const r = clientOrgEditSchema.safeParse({ ...base, siren: VALID_SIREN, routingAddress: "999999999" });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues[0].path).toEqual(["routingAddress"]);
      expect(r.error.issues[0].message).toBe(ROUTING_CLIENT_MESSAGE);
    }
  });
  it("routage sans SIREN refusé", () => {
    const r = clientOrgEditSchema.safeParse({ ...base, routingAddress: "552100554_A" });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0].message).toBe(ROUTING_CLIENT_MESSAGE);
  });
});

describe("issuableClientErrors", () => {
  const empty = { country: "FR", siren: "", street: "", postalCode: "", city: "", isPublicEntity: false };
  it("client français incomplet", () => {
    expect(issuableClientErrors(empty, true)).toEqual({
      siren: "SIREN/SIRET requis pour un client français.",
      street: "Champ requis.",
      postalCode: "Champ requis.",
      city: "Champ requis.",
    });
  });
  it("pays étranger : SIREN non requis", () => {
    expect(issuableClientErrors({ ...empty, country: "BE" }, true)).not.toHaveProperty("siren");
  });
  it("SIREN saisi mais invalide signalé", () => {
    expect(issuableClientErrors({ ...empty, country: "BE", siren: "12" }, true).siren).toBe(
      "Saisissez 9 chiffres (SIREN) ou 14 chiffres (SIRET).",
    );
  });
  it("complet : aucune erreur", () => {
    expect(
      issuableClientErrors(
        { country: "FR", siren: VALID_SIREN, street: "1 rue X", postalCode: "75001", city: "Paris", isPublicEntity: false },
        true,
      ),
    ).toEqual({});
  });
  const publicFr = { ...empty, street: "1 rue X", postalCode: "75001", city: "Paris", isPublicEntity: true };
  it("strict : entité publique FR avec SIREN 9 chiffres exige un SIRET", () => {
    expect(issuableClientErrors({ ...publicFr, siren: VALID_SIREN }, true)).toEqual({ siren: PUBLIC_SIRET_MESSAGE });
  });
  it("strict : entité publique FR sans SIREN, message public prioritaire", () => {
    expect(issuableClientErrors(publicFr, true).siren).toBe(PUBLIC_SIRET_MESSAGE);
  });
  it("strict : entité publique FR avec SIRET 14 chiffres, pas d'erreur", () => {
    expect(issuableClientErrors({ ...publicFr, siren: "73282932000009" }, true)).not.toHaveProperty("siren");
  });
  it("strict : entité publique étrangère sans SIREN, pas d'erreur", () => {
    expect(issuableClientErrors({ ...publicFr, country: "BE" }, true)).not.toHaveProperty("siren");
  });
  it("non strict : jamais d'erreur d'entité publique", () => {
    expect(issuableClientErrors({ ...publicFr, siren: VALID_SIREN }, false)).not.toHaveProperty("siren");
  });
});

describe("validateSellerLegalForm", () => {
  const valid = {
    siret: "552 100 554 00005",
    legalStreet: "1 rue X",
    legalPostalCode: "75001",
    legalCity: "Paris",
    legalCountry: "FR",
    defaultOperationCategory: "SERVICES" as const,
    vatOnDebits: false,
    routingAddress: "",
  };
  it("tout vide", () => {
    expect(
      validateSellerLegalForm({
        ...valid,
        siret: "",
        legalStreet: "",
        legalPostalCode: "",
        legalCity: "",
        legalCountry: "",
      }),
    ).toEqual({
      siret: SIRET_MESSAGE,
      legalStreet: "Champ requis.",
      legalPostalCode: "Champ requis.",
      legalCity: "Champ requis.",
      legalCountry: "Champ requis.",
    });
  });
  it("formulaire valide", () => {
    expect(validateSellerLegalForm(valid)).toEqual({});
  });
  it("routage vide accepté, préfixé par le SIREN accepté", () => {
    expect(validateSellerLegalForm({ ...valid, routingAddress: "" })).toEqual({});
    expect(validateSellerLegalForm({ ...valid, siret: SELLER_SIRET, routingAddress: "552100554_X" })).toEqual({});
  });
  it("routage au mauvais préfixe refusé", () => {
    expect(validateSellerLegalForm({ ...valid, routingAddress: "732829320" }).routingAddress).toBe(
      ROUTING_SELLER_MESSAGE,
    );
  });

  describe("IN-01 : SIRET hérité à 9 chiffres non modifié", () => {
    const legacy = { ...valid, siret: "552100554" };
    it("ne bloque pas l'enregistrement d'autres champs", () => {
      expect(validateSellerLegalForm(legacy, "552100554")).toEqual({});
      expect(validateSellerLegalForm({ ...legacy, siret: "552 100 554" }, "552100554")).toEqual({});
    });
    it("sans SIRET enregistré et laissé vide : pas d'erreur sur le SIRET (la checklist bloque à l'émission)", () => {
      expect(validateSellerLegalForm({ ...valid, siret: "" }, null)).toEqual({});
    });
    it("un SIRET modifié est validé sur 14 chiffres", () => {
      expect(validateSellerLegalForm({ ...legacy, siret: "5521005540" }, "552100554").siret).toBe(SIRET_MESSAGE);
      expect(validateSellerLegalForm(legacy).siret).toBe(SIRET_MESSAGE);
    });
    it("garde la validation du routage sur le SIREN du SIRET hérité", () => {
      expect(validateSellerLegalForm({ ...legacy, routingAddress: "552100554_X" }, "552100554")).toEqual({});
      expect(validateSellerLegalForm({ ...legacy, routingAddress: "732829320" }, "552100554").routingAddress).toBe(
        ROUTING_SELLER_MESSAGE,
      );
    });
  });
});

describe("toSellerSettingsPatch", () => {
  const values = {
    siret: "552100554",
    legalStreet: " 1 rue X ",
    legalPostalCode: "75001",
    legalCity: "Paris",
    legalCountry: "fr",
    defaultOperationCategory: "SERVICES" as const,
    vatOnDebits: false,
    routingAddress: "",
  };
  it("IN-01 : omet le SIRET inchangé (le serveur le rejetterait à 9 chiffres)", () => {
    const patch = toSellerSettingsPatch(values, "552100554");
    expect(patch).not.toHaveProperty("siret");
    expect(patch).toMatchObject({ legalStreet: "1 rue X", legalCountry: "FR" });
  });
  it("omet le SIRET inchangé malgré des espaces de saisie", () => {
    expect(toSellerSettingsPatch({ ...values, siret: "552 100 554" }, "552100554")).not.toHaveProperty("siret");
  });
  it("envoie le SIRET normalisé quand il change", () => {
    expect(toSellerSettingsPatch({ ...values, siret: "552 100 554 00005" }, "552100554").siret).toBe("55210055400005");
  });
});

describe("toClientOrgPatch", () => {
  const input = {
    name: " Acme ",
    siren: "552 100 554",
    country: "fr",
    street: "",
    postalCode: " 75001 ",
    city: "",
    isPublicEntity: true,
    routingAddress: "",
  };
  it("normalise le SIREN, met le pays en majuscules et vide -> null", () => {
    expect(toClientOrgPatch(input)).toEqual({
      name: "Acme",
      siren: "552100554",
      country: "FR",
      street: null,
      postalCode: "75001",
      city: null,
      isPublicEntity: true,
      routingAddress: null,
    });
  });
  it("omet le SIREN vide", () => {
    expect(toClientOrgPatch({ ...input, siren: "" })).not.toHaveProperty("siren");
  });
  it("pays FR : transmet le routage", () => {
    expect(toClientOrgPatch({ ...input, routingAddress: " 552100554_A " }).routingAddress).toBe("552100554_A");
  });
  it("pays étranger : entité publique et routage remis à neutre (D-11)", () => {
    const patch = toClientOrgPatch({ ...input, country: "be", routingAddress: "552100554_A" });
    expect(patch.isPublicEntity).toBe(false);
    expect(patch.routingAddress).toBeNull();
  });
});

describe("code service Chorus Pro (D-15)", () => {
  const base = {
    name: "Mairie",
    siren: "21690123100011",
    country: "FR",
    street: "",
    postalCode: "",
    city: "",
    isPublicEntity: true,
    routingAddress: "",
  };
  it("envoie le code nettoyé quand il change", () => {
    expect(toClientOrgPatch({ ...base, serviceCode: " SERV-01 " }, null).serviceCode).toBe("SERV-01");
  });
  it("n'envoie rien quand le code est inchangé", () => {
    expect(toClientOrgPatch({ ...base, serviceCode: "SERV-01" }, "SERV-01")).not.toHaveProperty("serviceCode");
  });
  it("envoie null pour effacer un code stocké", () => {
    expect(toClientOrgPatch({ ...base, serviceCode: "  " }, "SERV-01").serviceCode).toBeNull();
  });
  it("n'envoie rien quand la case est décochée : la valeur stockée est conservée", () => {
    expect(toClientOrgPatch({ ...base, isPublicEntity: false, serviceCode: "" }, "SERV-01")).not.toHaveProperty("serviceCode");
  });
  it("n'envoie rien hors France", () => {
    expect(toClientOrgPatch({ ...base, country: "be", serviceCode: "X" }, null)).not.toHaveProperty("serviceCode");
  });
  it("un non-owner n'envoie jamais le code", () => {
    const patch = toClientOrgPatch({ ...base, serviceCode: "SERV-02" }, "SERV-01");
    expect(toNonOwnerClientOrgPatch(patch)).not.toHaveProperty("serviceCode");
  });
  it("le schéma refuse 101 caractères et accepte 100 ou l'absence de valeur", () => {
    expect(clientOrgEditSchema.safeParse({ ...base, serviceCode: "A".repeat(101) }).success).toBe(false);
    expect(clientOrgEditSchema.safeParse({ ...base, serviceCode: "A".repeat(100) }).success).toBe(true);
    expect(clientOrgEditSchema.safeParse(base).success).toBe(true);
  });
});

describe("toNonOwnerClientOrgPatch", () => {
  it("WR-04 : ne garde que nom et adresse, jamais siren, pays, entité publique ni routage (owner-only)", () => {
    const patch = toClientOrgPatch({
      name: "Acme",
      siren: "552100554",
      country: "be",
      street: "1 rue X",
      postalCode: "1000",
      city: "Bruxelles",
      isPublicEntity: true,
      routingAddress: "",
    });
    expect(toNonOwnerClientOrgPatch(patch)).toEqual({
      name: "Acme",
      street: "1 rue X",
      postalCode: "1000",
      city: "Bruxelles",
    });
  });
});

describe("isValidContactEmail", () => {
  it("accepte le vide (effacement) et une adresse valide", () => {
    expect(isValidContactEmail("")).toBe(true);
    expect(isValidContactEmail("  ")).toBe(true);
    expect(isValidContactEmail("a@b.fr")).toBe(true);
  });

  it("refuse une adresse mal formée", () => {
    expect(isValidContactEmail("x")).toBe(false);
    expect(isValidContactEmail("a@b")).toBe(false);
    expect(isValidContactEmail("a b@c.fr")).toBe(false);
  });
});

describe("contactEmailMissingHint", () => {
  it("reprend la copie de l'UI-SPEC", () => {
    expect(contactEmailMissingHint()).toBe(
      "Renseignez un email de contact : il apparaît sur la page de lien expiré et sert d'adresse de réponse aux emails.",
    );
  });
});

describe("sirenMismatchMessage", () => {
  it("409 SIREN_MISMATCH : message français lié au SIRET", () => {
    const message = sirenMismatchMessage({ status: 409, body: { code: "SIREN_MISMATCH", paSiren: "552100554", orgSiren: "732829320" } });

    expect(message).toContain("SIREN différent de celui de la plateforme agréée");
    expect(message).not.toContain("—");
  });

  it.each([
    ["autre code 409", { status: 409, body: { code: "OTHER" } }],
    ["autre statut", { status: 400, body: { code: "SIREN_MISMATCH" } }],
    ["sans corps", { status: 409 }],
    ["pas une erreur d'API", new Error("boom")],
    ["null", null],
  ])("autre erreur (%s) : null, toast générique", (_label, error) => {
    expect(sirenMismatchMessage(error)).toBeNull();
  });
});
