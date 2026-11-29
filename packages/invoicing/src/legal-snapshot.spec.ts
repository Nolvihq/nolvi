import { describe, expect, it } from "vitest";
import { readBuyerLegal, readSellerLegal } from "./legal-snapshot";

describe("readSellerLegal", () => {
  it("dérive le SIREN du SIRET et le routage du SIREN nu", () => {
    expect(readSellerLegal({ siret: "55210055400005", routingAddress: null, vatOnDebits: true })).toEqual({
      siret: "55210055400005",
      siren: "552100554",
      routingAddress: "552100554",
      vatOnDebits: true,
    });
  });

  it("garde la surcharge de routage", () => {
    expect(readSellerLegal({ siret: "55210055400005", routingAddress: "552100554_FACT" }).routingAddress).toBe(
      "552100554_FACT",
    );
  });

  it("surcharge de routage périmée (autre SIREN) : repli sur le SIREN nu (02 WR-03)", () => {
    // Arrange
    const snapshot = { siret: "55210055400005", routingAddress: "999999999_OLD" };

    // Act
    const view = readSellerLegal(snapshot);

    // Assert
    expect(view.routingAddress).toBe("552100554");
  });

  it("snapshot v1.2 siren 9 chiffres : SIREN seul", () => {
    expect(readSellerLegal({ siren: "552100554" })).toEqual({
      siret: null,
      siren: "552100554",
      routingAddress: "552100554",
      vatOnDebits: false,
    });
  });

  it("snapshot v1.2 siren 14 chiffres : lu comme SIRET", () => {
    const view = readSellerLegal({ siren: "55210055400005" });
    expect(view.siret).toBe("55210055400005");
    expect(view.siren).toBe("552100554");
  });

  it("sans identifiant : tout null, vatOnDebits chaîne ignoré", () => {
    expect(readSellerLegal({ vatOnDebits: "true" })).toEqual({
      siret: null,
      siren: null,
      routingAddress: null,
      vatOnDebits: false,
    });
    expect(readSellerLegal(null).siren).toBeNull();
  });
});

describe("snapshot historique sans identifiant (G-07-16)", () => {
  it("routingAddress renseignée sans SIRET ni SIREN : routingAddress null, aucune adresse inventée ni exception", () => {
    // Arrange
    const snapshot = { routingAddress: "552100554_FACT" };

    // Act
    const seller = readSellerLegal(snapshot);
    const buyer = readBuyerLegal(snapshot);

    // Assert
    expect(seller.routingAddress).toBeNull();
    expect(buyer.routingAddress).toBeNull();
  });
});

describe("readBuyerLegal", () => {
  it("SIRET 14 chiffres dans la clé siren", () => {
    expect(readBuyerLegal({ siren: "73282932000009", isPublicEntity: true })).toEqual({
      siret: "73282932000009",
      siren: "732829320",
      routingAddress: "732829320",
      isPublicEntity: true,
    });
  });

  it("surcharge de routage acheteur périmée : repli sur le SIREN nu (02 WR-03)", () => {
    // Arrange
    const snapshot = { siren: "732829320", routingAddress: "552100554_OLD" };

    // Act
    const view = readBuyerLegal(snapshot);

    // Assert
    expect(view.routingAddress).toBe("732829320");
  });

  it("client étranger sans SIREN : pas de routage inventé", () => {
    expect(readBuyerLegal({ siren: null, country: "BE" })).toEqual({
      siret: null,
      siren: null,
      routingAddress: null,
      isPublicEntity: false,
    });
  });
});
