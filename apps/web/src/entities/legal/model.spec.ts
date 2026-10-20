import { describe, expect, it } from "vitest";
import {
  CONTACT_EMAIL_MISSING_HINT,
  clientOrgEditSchema,
  isValidContactEmail,
  issuableClientErrors,
  normalizeSiren,
  toClientOrgPatch,
  validateClientSiren,
  validateSellerLegalForm,
  validateSellerSiren,
} from "./model";

const VALID_SIREN = "552100554";
const VALID_SIRET = "73282932000074";

describe("normalizeSiren", () => {
  it("retire espaces, points, tirets", () => {
    expect(normalizeSiren("552 100.554")).toBe("552100554");
    expect(normalizeSiren("552-100-554")).toBe("552100554");
  });
});

describe("validateSellerSiren", () => {
  it("longueur incorrecte", () => {
    expect(validateSellerSiren("55210055")).toBe("SIREN invalide : 9 chiffres attendus.");
    expect(validateSellerSiren("")).toBe("SIREN invalide : 9 chiffres attendus.");
  });
  it("Luhn incorrect", () => {
    expect(validateSellerSiren("552100555")).toBe("SIREN invalide : le numéro de contrôle est incorrect.");
  });
  it("valide avec séparateurs", () => {
    expect(validateSellerSiren("552 100 554")).toBeNull();
  });
  it("un SIRET est refusé pour le vendeur", () => {
    expect(validateSellerSiren(VALID_SIRET)).toBe("SIREN invalide : 9 chiffres attendus.");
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
  const base = { name: "Acme", siren: "", country: "FR", street: "", postalCode: "", city: "" };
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
});

describe("issuableClientErrors", () => {
  const empty = { country: "FR", siren: "", street: "", postalCode: "", city: "" };
  it("client français incomplet", () => {
    expect(issuableClientErrors(empty)).toEqual({
      siren: "SIREN/SIRET requis pour un client français.",
      street: "Champ requis.",
      postalCode: "Champ requis.",
      city: "Champ requis.",
    });
  });
  it("pays étranger : SIREN non requis", () => {
    expect(issuableClientErrors({ ...empty, country: "BE" })).not.toHaveProperty("siren");
  });
  it("SIREN saisi mais invalide signalé", () => {
    expect(issuableClientErrors({ ...empty, country: "BE", siren: "12" }).siren).toBe(
      "Saisissez 9 chiffres (SIREN) ou 14 chiffres (SIRET).",
    );
  });
  it("complet : aucune erreur", () => {
    expect(
      issuableClientErrors({ country: "FR", siren: VALID_SIREN, street: "1 rue X", postalCode: "75001", city: "Paris" }),
    ).toEqual({});
  });
});

describe("validateSellerLegalForm", () => {
  it("tout vide", () => {
    expect(
      validateSellerLegalForm({ siren: "", legalStreet: "", legalPostalCode: "", legalCity: "", legalCountry: "" }),
    ).toEqual({
      siren: "SIREN invalide : 9 chiffres attendus.",
      legalStreet: "Champ requis.",
      legalPostalCode: "Champ requis.",
      legalCity: "Champ requis.",
      legalCountry: "Champ requis.",
    });
  });
  it("formulaire valide", () => {
    expect(
      validateSellerLegalForm({
        siren: "552 100 554",
        legalStreet: "1 rue X",
        legalPostalCode: "75001",
        legalCity: "Paris",
        legalCountry: "FR",
      }),
    ).toEqual({});
  });
});

describe("toClientOrgPatch", () => {
  it("normalise le SIREN, met le pays en majuscules et vide -> null", () => {
    expect(
      toClientOrgPatch({ name: " Acme ", siren: "552 100 554", country: "fr", street: "", postalCode: " 75001 ", city: "" }),
    ).toEqual({ name: "Acme", siren: "552100554", country: "FR", street: null, postalCode: "75001", city: null });
  });
  it("omet le SIREN vide", () => {
    expect(toClientOrgPatch({ name: "A", siren: "", country: "FR" })).not.toHaveProperty("siren");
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

describe("CONTACT_EMAIL_MISSING_HINT", () => {
  it("reprend la copie de l'UI-SPEC", () => {
    expect(CONTACT_EMAIL_MISSING_HINT).toBe(
      "Renseignez un email de contact : il apparaît sur la page de lien expiré et sert d'adresse de réponse aux emails.",
    );
  });
});
