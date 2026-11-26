import { describe, expect, it } from "vitest";
import { buyerChorusRefs, commitmentPatch, commitmentPayload, isCommitmentDirty } from "./chorus-references";

describe("buyerChorusRefs", () => {
  it("lit le drapeau public et le code service d'un snapshot complet", () => {
    expect(buyerChorusRefs({ isPublicEntity: true, serviceCode: "SERV-01" })).toEqual({
      isPublicEntity: true,
      serviceCode: "SERV-01",
    });
  });

  it("traite null, un scalaire ou un tableau comme un snapshot vide", () => {
    for (const bad of [null, undefined, "x", 3, []]) {
      expect(buyerChorusRefs(bad)).toEqual({ isPublicEntity: false, serviceCode: null });
    }
  });

  it("ignore un code service vide ou d'un autre type, et un drapeau non booléen", () => {
    expect(buyerChorusRefs({ isPublicEntity: "true", serviceCode: "  " })).toEqual({
      isPublicEntity: false,
      serviceCode: null,
    });
    expect(buyerChorusRefs({ isPublicEntity: true, serviceCode: 42 }).serviceCode).toBeNull();
  });
});

describe("commitmentPayload", () => {
  it("renvoie null pour une saisie vide ou blanche", () => {
    expect(commitmentPayload("")).toBeNull();
    expect(commitmentPayload("   ")).toBeNull();
  });

  it("rogne la valeur saisie", () => {
    expect(commitmentPayload("  EJ-1 ")).toBe("EJ-1");
  });
});

describe("isCommitmentDirty", () => {
  it("est modifié quand la saisie diffère de la valeur enregistrée", () => {
    expect(isCommitmentDirty(true, "EJ-2", "EJ-1")).toBe(true);
    expect(isCommitmentDirty(true, "EJ-1", "EJ-1")).toBe(false);
    expect(isCommitmentDirty(true, "", null)).toBe(false);
    expect(isCommitmentDirty(true, " ", null)).toBe(false);
  });

  it("n'est jamais modifié quand le champ est masqué", () => {
    expect(isCommitmentDirty(false, "EJ-2", "EJ-1")).toBe(false);
  });
});

describe("commitmentPatch", () => {
  it("met le n° d'engagement dans le corps quand le champ est visible, vide = null", () => {
    expect(commitmentPatch(true, " EJ-1 ")).toEqual({ commitmentNumber: "EJ-1" });
    expect(commitmentPatch(true, "")).toEqual({ commitmentNumber: null });
  });

  it("n'envoie rien quand le champ est masqué", () => {
    expect(commitmentPatch(false, "EJ-1")).toEqual({});
  });
});
