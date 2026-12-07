import { ForbiddenException } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Tests unitaires de requireApiKeyCreator (INT-01) : aucun conteneur, la lecture du rôle est un faux.

vi.mock("../rbac/member-role", () => ({ getMemberRole: vi.fn() }));

import { getMemberRole } from "../rbac/member-role";
import { requireApiKeyCreator } from "./api-key-principal";

const getRole = vi.mocked(getMemberRole);
const ORG = "org-1";
const USER = "user-1";

async function i18nKeyOf(promise: Promise<unknown>): Promise<unknown> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ForbiddenException);
  return ((error as ForbiddenException).getResponse() as { i18nKey?: string }).i18nKey;
}

describe("requireApiKeyCreator", () => {
  beforeEach(() => {
    getRole.mockReset();
  });

  it("clé historique avec allowLegacy : accepte sans lire le rôle", async () => {
    const creator = await requireApiKeyCreator(ORG, null, { allowLegacy: true, allowViewer: false });

    expect(creator).toEqual({ userId: null, role: null });
    expect(getRole).not.toHaveBeenCalled();
  });

  it("clé historique sans allowLegacy : refuse avec api.v1.legacy_key_no_user", async () => {
    const key = await i18nKeyOf(requireApiKeyCreator(ORG, null, { allowLegacy: false, allowViewer: true }));

    expect(key).toBe("api.v1.legacy_key_no_user");
    expect(getRole).not.toHaveBeenCalled();
  });

  it.each([false, true])("créateur qui n'est plus membre (allowViewer %s) : api.v1.creator_not_member", async (allowViewer) => {
    getRole.mockResolvedValue(null);

    const key = await i18nKeyOf(requireApiKeyCreator(ORG, USER, { allowLegacy: true, allowViewer }));

    expect(key).toBe("api.v1.creator_not_member");
    expect(getRole).toHaveBeenCalledWith(ORG, USER);
  });

  it("créateur lecteur sans allowViewer : api.v1.viewer_creator", async () => {
    getRole.mockResolvedValue("viewer");

    const key = await i18nKeyOf(requireApiKeyCreator(ORG, USER, { allowLegacy: true, allowViewer: false }));

    expect(key).toBe("api.v1.viewer_creator");
  });

  it("créateur lecteur avec allowViewer : passe avec le rôle viewer", async () => {
    getRole.mockResolvedValue("viewer");

    const creator = await requireApiKeyCreator(ORG, USER, { allowLegacy: true, allowViewer: true });

    expect(creator).toEqual({ userId: USER, role: "viewer" });
  });

  it("créateur propriétaire : rôle owner", async () => {
    getRole.mockResolvedValue("owner");

    const creator = await requireApiKeyCreator(ORG, USER, { allowLegacy: true, allowViewer: false });

    expect(creator).toEqual({ userId: USER, role: "owner" });
  });

  it.each(["member", "admin"])("rôle %s : normalisé en member", async (role) => {
    getRole.mockResolvedValue(role);

    const creator = await requireApiKeyCreator(ORG, USER, { allowLegacy: true, allowViewer: false });

    expect(creator).toEqual({ userId: USER, role: "member" });
  });

  it("erreur de lecture du rôle : la même erreur se propage (fail closed)", async () => {
    const failure = new Error("base indisponible");
    getRole.mockRejectedValue(failure);

    await expect(requireApiKeyCreator(ORG, USER, { allowLegacy: true, allowViewer: true })).rejects.toBe(failure);
  });
});
