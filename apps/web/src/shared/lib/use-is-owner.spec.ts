import { describe, expect, it } from "vitest";
import { roleFlags } from "./use-is-owner";

describe("roleFlags", () => {
  it("owner -> isOwner uniquement", () => {
    expect(roleFlags("owner")).toEqual({ isOwner: true, isViewer: false });
  });

  it("viewer -> isViewer uniquement", () => {
    expect(roleFlags("viewer")).toEqual({ isOwner: false, isViewer: true });
  });

  it("member -> aucun drapeau", () => {
    expect(roleFlags("member")).toEqual({ isOwner: false, isViewer: false });
  });

  it("undefined (chargement) -> fail-closed", () => {
    expect(roleFlags(undefined)).toEqual({ isOwner: false, isViewer: false });
  });

  it("null (erreur) -> fail-closed", () => {
    expect(roleFlags(null)).toEqual({ isOwner: false, isViewer: false });
  });

  it("rôle inconnu ou casse différente -> aucun drapeau", () => {
    expect(roleFlags("Owner")).toEqual({ isOwner: false, isViewer: false });
  });
});
