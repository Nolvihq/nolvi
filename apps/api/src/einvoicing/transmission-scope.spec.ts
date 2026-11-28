import { describe, expect, it } from "vitest";
import { classifyTransmissionScope, type TransmissionScopeBuyer } from "./transmission-scope";

// Filtre de périmètre pur (D-08, T-06-509) : seul un acheteur français à SIREN/SIRET, non public, est transmis.

const FRENCH_BUYER: TransmissionScopeBuyer = { siren: "552100554", isPublicEntity: false, country: "FR" };

describe("classifyTransmissionScope", () => {
  it("acheteur absent : PRIVATE_BUYER", () => {
    expect(
      classifyTransmissionScope({ buyer: null, correctsRejectedOrRefused: false, correctsUnaccepted: false }),
    ).toEqual({
      inScope: false,
      reason: "PRIVATE_BUYER",
    });
  });

  it("acheteur français à SIREN 9 chiffres : dans le périmètre", () => {
    expect(
      classifyTransmissionScope({ buyer: FRENCH_BUYER, correctsRejectedOrRefused: false, correctsUnaccepted: false }),
    ).toEqual({
      inScope: true,
    });
  });

  it("acheteur français à SIRET 14 chiffres : dans le périmètre", () => {
    const buyer = { ...FRENCH_BUYER, siren: "55210055400005" };
    expect(
      classifyTransmissionScope({ buyer, correctsRejectedOrRefused: false, correctsUnaccepted: false }),
    ).toEqual({ inScope: true });
  });

  it("pays hors FR : FOREIGN_BUYER", () => {
    const buyer = { ...FRENCH_BUYER, country: "BE" };
    expect(classifyTransmissionScope({ buyer, correctsRejectedOrRefused: false, correctsUnaccepted: false })).toEqual({
      inScope: false,
      reason: "FOREIGN_BUYER",
    });
  });

  it("pays saisi avec espaces et minuscules (' fr ') : dans le périmètre", () => {
    const buyer = { ...FRENCH_BUYER, country: " fr " };
    expect(
      classifyTransmissionScope({ buyer, correctsRejectedOrRefused: false, correctsUnaccepted: false }),
    ).toEqual({ inScope: true });
  });

  it("entité publique : PUBLIC_ENTITY", () => {
    const buyer = { ...FRENCH_BUYER, isPublicEntity: true };
    expect(classifyTransmissionScope({ buyer, correctsRejectedOrRefused: false, correctsUnaccepted: false })).toEqual({
      inScope: false,
      reason: "PUBLIC_ENTITY",
    });
  });

  it("entité publique avec la capacité B2G de la PA et un SIRET valide : dans le périmètre (D-14)", () => {
    const buyer = { ...FRENCH_BUYER, isPublicEntity: true, siren: "73282932000009" };
    expect(
      classifyTransmissionScope({
        buyer,
        correctsRejectedOrRefused: false,
        correctsUnaccepted: false,
        supportsB2G: true,
      }),
    ).toEqual({
      inScope: true,
    });
  });

  it("entité publique avec la capacité B2G mais sans identifiant : PRIVATE_BUYER (identifiant exigé)", () => {
    const buyer = { ...FRENCH_BUYER, isPublicEntity: true, siren: null };
    expect(
      classifyTransmissionScope({
        buyer,
        correctsRejectedOrRefused: false,
        correctsUnaccepted: false,
        supportsB2G: true,
      }),
    ).toEqual({
      inScope: false,
      reason: "PRIVATE_BUYER",
    });
  });

  it("entité publique avec supportsB2G explicitement faux : PUBLIC_ENTITY", () => {
    const buyer = { ...FRENCH_BUYER, isPublicEntity: true };
    expect(
      classifyTransmissionScope({
        buyer,
        correctsRejectedOrRefused: false,
        correctsUnaccepted: false,
        supportsB2G: false,
      }),
    ).toEqual({
      inScope: false,
      reason: "PUBLIC_ENTITY",
    });
  });

  it("acheteur étranger et public : l'étranger l'emporte (ordre de D-08)", () => {
    const buyer = { siren: null, isPublicEntity: true, country: "DE" };
    expect(classifyTransmissionScope({ buyer, correctsRejectedOrRefused: false, correctsUnaccepted: false })).toEqual({
      inScope: false,
      reason: "FOREIGN_BUYER",
    });
  });

  it.each([null, "12345", "", "55210055X", "5521005540000"])("SIREN %j : PRIVATE_BUYER", (siren) => {
    const buyer = { ...FRENCH_BUYER, siren };
    expect(classifyTransmissionScope({ buyer, correctsRejectedOrRefused: false, correctsUnaccepted: false })).toEqual({
      inScope: false,
      reason: "PRIVATE_BUYER",
    });
  });

  it("avoir d'une facture rejetée ou refusée : CORRECTS_REJECTED_OR_REFUSED", () => {
    expect(
      classifyTransmissionScope({ buyer: FRENCH_BUYER, correctsRejectedOrRefused: true, correctsUnaccepted: false }),
    ).toEqual({
      inScope: false,
      reason: "CORRECTS_REJECTED_OR_REFUSED",
    });
  });

  it("avoir d'une facture en échec jamais acceptée : CORRECTS_UNACCEPTED", () => {
    expect(
      classifyTransmissionScope({ buyer: FRENCH_BUYER, correctsRejectedOrRefused: false, correctsUnaccepted: true }),
    ).toEqual({ inScope: false, reason: "CORRECTS_UNACCEPTED" });
  });

  it("le périmètre d'abord : acheteur étranger d'un avoir de facture rejetée reste FOREIGN_BUYER", () => {
    const buyer = { ...FRENCH_BUYER, country: "BE" };
    expect(classifyTransmissionScope({ buyer, correctsRejectedOrRefused: true, correctsUnaccepted: false })).toEqual({
      inScope: false,
      reason: "FOREIGN_BUYER",
    });
  });
});
