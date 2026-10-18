import { describe, expect, it } from "vitest";
import { computeLegalChecklist } from "./legal-identity";

const FULL_SELLER = {
  siren: "552100554",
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
      { scope: "seller", field: "siren" },
      { scope: "seller", field: "legalStreet" },
      { scope: "seller", field: "legalPostalCode" },
      { scope: "seller", field: "legalCity" },
      { scope: "seller", field: "legalCountry" },
    ]);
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
