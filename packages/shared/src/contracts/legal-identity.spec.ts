import { describe, expect, it } from "vitest";
import {
  computeLegalChecklist,
  deriveRoutingAddress,
  deriveSiren,
  isFrenchLegalCountry,
  isValidRoutingAddress,
  isVatOnDebitsApplicable,
  LEGAL_IDENTITY_INCOMPLETE_MESSAGE,
  legalIdentityIncompleteBody,
} from "./legal-identity";

const FULL_SELLER = {
  siret: "55210055400005",
  legalStreet: "1 rue de la Paix",
  legalPostalCode: "75002",
  legalCity: "Paris",
  legalCountry: "FR",
};

const FULL_FR_BUYER = {
  siren: "732829320",
  country: "FR",
  street: "10 avenue des Champs",
  postalCode: "75008",
  city: "Paris",
};

describe("computeLegalChecklist (D-08, D-09)", () => {
  it("retourne [] pour une org complète et un client FR complet avec siren", () => {
    expect(computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER)).toEqual([]);
  });

  it("org null : 5 champs vendeur manquants dans l'ordre", () => {
    const missing = computeLegalChecklist(null, FULL_FR_BUYER);
    expect(missing).toEqual([
      { scope: "seller", field: "siret" },
      { scope: "seller", field: "legalStreet" },
      { scope: "seller", field: "legalPostalCode" },
      { scope: "seller", field: "legalCity" },
      { scope: "seller", field: "legalCountry" },
    ]);
  });

  it("D-02 : ancien SIREN à 9 chiffres côté vendeur = siret manquant", () => {
    const missing = computeLegalChecklist({ ...FULL_SELLER, siret: "552100554" }, FULL_FR_BUYER);
    expect(missing).toEqual([{ scope: "seller", field: "siret" }]);
  });

  it("siret vendeur avec espaces accepté comme 14 chiffres", () => {
    expect(computeLegalChecklist({ ...FULL_SELLER, siret: "552 100 554 00005" }, FULL_FR_BUYER)).toEqual([]);
  });

  it("champ composé d'espaces = manquant", () => {
    const missing = computeLegalChecklist({ ...FULL_SELLER, legalCity: "   " }, FULL_FR_BUYER);
    expect(missing).toContainEqual({ scope: "seller", field: "legalCity" });
  });

  it("client null : une seule entrée buyer client", () => {
    const missing = computeLegalChecklist(FULL_SELLER, null);
    expect(missing).toEqual([{ scope: "buyer", field: "client" }]);
  });

  it("client FR sans siren : siren manquant", () => {
    const missing = computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, siren: null });
    expect(missing).toEqual([{ scope: "buyer", field: "siren" }]);
  });

  it("pays 'fr' en minuscules avec espaces sans siren : siren manquant", () => {
    const missing = computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, country: " fr ", siren: null });
    expect(missing).toContainEqual({ scope: "buyer", field: "siren" });
  });

  it("WR-09 : pays 'France' ou 'FRA' (libellé / ISO3) sans siren : siren manquant", () => {
    expect(computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, country: "France", siren: null })).toContainEqual({
      scope: "buyer",
      field: "siren",
    });
    expect(computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, country: "FRA", siren: null })).toContainEqual({
      scope: "buyer",
      field: "siren",
    });
  });

  it("pays null sans siren : siren manquant (défaut FR)", () => {
    const missing = computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, country: null, siren: null });
    expect(missing).toContainEqual({ scope: "buyer", field: "siren" });
  });

  it("client étranger (BE) sans siren, adresse complète : aucun manquant", () => {
    const missing = computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, country: "BE", siren: null });
    expect(missing).toEqual([]);
  });

  it("client FR sans street/postalCode/city : 3 entrées buyer", () => {
    const missing = computeLegalChecklist(FULL_SELLER, {
      ...FULL_FR_BUYER,
      street: null,
      postalCode: "",
      city: "  ",
    });
    expect(missing).toEqual([
      { scope: "buyer", field: "street" },
      { scope: "buyer", field: "postalCode" },
      { scope: "buyer", field: "city" },
    ]);
  });

  it("pays vide : country manquant et siren exigé", () => {
    const missing = computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, country: "", siren: null });
    expect(missing).toContainEqual({ scope: "buyer", field: "country" });
    expect(missing).toContainEqual({ scope: "buyer", field: "siren" });
  });

  it("ne mute pas les entrées", () => {
    const seller = Object.freeze({ ...FULL_SELLER });
    const buyer = Object.freeze({ ...FULL_FR_BUYER });
    expect(() => computeLegalChecklist(seller, buyer)).not.toThrow();
  });
});

describe("computeLegalChecklist : entité publique (D-04, D-11)", () => {
  it("client FR public avec SIREN 9 chiffres : siret manquant (et pas siren)", () => {
    const missing = computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, isPublicEntity: true, siren: "552100554" });
    expect(missing).toEqual([{ scope: "buyer", field: "siret" }]);
  });

  it("client FR public avec siren vide : siret seul", () => {
    const missing = computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, isPublicEntity: true, siren: "" });
    expect(missing).toEqual([{ scope: "buyer", field: "siret" }]);
  });

  it("client FR public avec SIRET 14 chiffres : rien", () => {
    expect(
      computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, isPublicEntity: true, siren: "73282932000009" }),
    ).toEqual([]);
  });

  it("client BE public sans siren : dispensé (D-11)", () => {
    expect(
      computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, country: "BE", isPublicEntity: true, siren: null }),
    ).toEqual([]);
  });
});

describe("computeLegalChecklist : facture (D-12, D-14)", () => {
  it("sans 3e argument : aucun item invoice", () => {
    expect(computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER)).toEqual([]);
  });

  it("catégorie nulle : invoice operationCategory en dernier", () => {
    const missing = computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, siren: null }, { operationCategory: null });
    expect(missing).toEqual([
      { scope: "buyer", field: "siren" },
      { scope: "invoice", field: "operationCategory" },
    ]);
  });

  it("client null + catégorie nulle : items facture ajoutés quand même", () => {
    expect(computeLegalChecklist(FULL_SELLER, null, { operationCategory: null })).toEqual([
      { scope: "buyer", field: "client" },
      { scope: "invoice", field: "operationCategory" },
    ]);
  });

  it("catégorie SERVICES : aucun item invoice", () => {
    expect(computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER, { operationCategory: "SERVICES" })).toEqual([]);
  });
});

describe("deriveSiren / deriveRoutingAddress (D-01, D-10)", () => {
  it("deriveSiren prend les 9 premiers chiffres", () => {
    expect(deriveSiren("55210055400005")).toBe("552100554");
    expect(deriveSiren("552 100 554")).toBe("552100554");
    expect(deriveSiren("1234")).toBeNull();
    expect(deriveSiren(null)).toBeNull();
    expect(deriveSiren(undefined)).toBeNull();
  });

  it("deriveRoutingAddress : SIREN nu par défaut, surcharge sinon", () => {
    expect(deriveRoutingAddress({ siren: "55210055400005" })).toBe("552100554");
    expect(deriveRoutingAddress({ siren: "552100554", override: "  552100554_FACT  " })).toBe("552100554_FACT");
    expect(deriveRoutingAddress({ siren: "552100554", override: "" })).toBe("552100554");
    expect(deriveRoutingAddress({ siren: null })).toBeNull();
  });
});

describe("isValidRoutingAddress (BR-FR-21/22/23)", () => {
  it("accepte SIREN_suffixes (2 max)", () => {
    expect(isValidRoutingAddress("552100554_55210055400005", "552100554")).toBe(true);
    expect(isValidRoutingAddress("552100554_a_b", "552100554")).toBe(true);
    expect(isValidRoutingAddress("552100554", "552100554")).toBe(true);
  });

  it("refuse 3 suffixes, préfixe Peppol, autre SIREN, trop long, siren null", () => {
    expect(isValidRoutingAddress("552100554_a_b_c", "552100554")).toBe(false);
    expect(isValidRoutingAddress("iso6523-actorid-upis::0225:552100554", "552100554")).toBe(false);
    expect(isValidRoutingAddress("732829320_X", "552100554")).toBe(false);
    expect(isValidRoutingAddress(`552100554_${"a".repeat(116)}`, "552100554")).toBe(false);
    expect(isValidRoutingAddress("552100554_X", null)).toBe(false);
  });
});

describe("isFrenchLegalCountry", () => {
  it("vide/null = FR, alias FR/FRA/FRANCE", () => {
    expect(isFrenchLegalCountry(null)).toBe(true);
    expect(isFrenchLegalCountry("")).toBe(true);
    expect(isFrenchLegalCountry("fra")).toBe(true);
    expect(isFrenchLegalCountry("BE")).toBe(false);
  });
});

describe("isVatOnDebitsApplicable (D-09)", () => {
  const base = { vatOnDebits: true, vatRegime: "NORMAL", operationCategory: "SERVICES" };

  it("vrai pour SERVICES et MIXED en NORMAL avec option active", () => {
    expect(isVatOnDebitsApplicable(base)).toBe(true);
    expect(isVatOnDebitsApplicable({ ...base, operationCategory: "MIXED" })).toBe(true);
  });

  it("faux pour GOODS, catégorie nulle, autre régime, option inactive", () => {
    expect(isVatOnDebitsApplicable({ ...base, operationCategory: "GOODS" })).toBe(false);
    expect(isVatOnDebitsApplicable({ ...base, operationCategory: null })).toBe(false);
    expect(isVatOnDebitsApplicable({ ...base, vatRegime: "FRANCHISE" })).toBe(false);
    expect(isVatOnDebitsApplicable({ ...base, vatRegime: "INTRACOM" })).toBe(false);
    expect(isVatOnDebitsApplicable({ ...base, vatRegime: null })).toBe(false);
    expect(isVatOnDebitsApplicable({ ...base, vatOnDebits: false })).toBe(false);
    expect(isVatOnDebitsApplicable({ ...base, vatOnDebits: null })).toBe(false);
  });
});

describe("legalIdentityIncompleteBody", () => {
  it("construit le corps 400 structuré", () => {
    const missing = [{ scope: "seller" as const, field: "siret" as const }];
    expect(legalIdentityIncompleteBody(missing)).toEqual({
      statusCode: 400,
      error: "Bad Request",
      message: LEGAL_IDENTITY_INCOMPLETE_MESSAGE,
      code: "LEGAL_IDENTITY_INCOMPLETE",
      missing,
    });
  });
});
