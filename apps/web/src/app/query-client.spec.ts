import { QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { ACCOUNT_ERROR_CODE } from "@kessel/shared";
import { ApiError } from "@/shared/api/client";
import { ACCESS_STATE_KEY } from "@/entities/access/api";
import { createQueryClient } from "./query-client";

// Un 403 TERMS_PENDING (garde API des CGU) invalide l'état d'accès : AccessGate le relit et rend l'écran
// bloquant au lieu d'une page vide ou d'une erreur de liste.

const termsPending = (): ApiError => new ApiError(403, { code: ACCOUNT_ERROR_CODE.TERMS_PENDING });

function watchAccessState() {
  const client = createQueryClient();
  const fetchAccess = vi.fn().mockResolvedValue({ pendingTerms: [] });
  const observer = new QueryObserver(client, { queryKey: ACCESS_STATE_KEY, queryFn: fetchAccess });
  const unsubscribe = observer.subscribe(() => undefined);
  return { client, fetchAccess, unsubscribe };
}

describe("createQueryClient : TERMS_PENDING", () => {
  it("invalide l'état d'accès quand une requête métier reçoit 403 TERMS_PENDING", async () => {
    const { client, fetchAccess, unsubscribe } = watchAccessState();
    await vi.waitFor(() => expect(fetchAccess).toHaveBeenCalledTimes(1));

    await client
      .fetchQuery({ queryKey: ["contacts"], queryFn: () => Promise.reject(termsPending()), retry: false })
      .catch(() => undefined);

    await vi.waitFor(() => expect(fetchAccess).toHaveBeenCalledTimes(2));
    unsubscribe();
  });

  it("invalide aussi l'état d'accès quand une mutation reçoit 403 TERMS_PENDING", async () => {
    const { client, fetchAccess, unsubscribe } = watchAccessState();
    await vi.waitFor(() => expect(fetchAccess).toHaveBeenCalledTimes(1));

    await client
      .getMutationCache()
      .build(client, { mutationFn: () => Promise.reject(termsPending()) })
      .execute(undefined)
      .catch(() => undefined);

    await vi.waitFor(() => expect(fetchAccess).toHaveBeenCalledTimes(2));
    unsubscribe();
  });

  it("n'invalide pas l'état d'accès pour un autre 403 ni pour une autre erreur", async () => {
    const { client, fetchAccess, unsubscribe } = watchAccessState();
    await vi.waitFor(() => expect(fetchAccess).toHaveBeenCalledTimes(1));

    for (const error of [new ApiError(403, { code: "FORBIDDEN" }), new ApiError(403), new ApiError(500), new Error("réseau")]) {
      await client.fetchQuery({ queryKey: ["x", String(error)], queryFn: () => Promise.reject(error), retry: false }).catch(() => undefined);
    }

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetchAccess).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("ne rejoue pas une requête refusée pour TERMS_PENDING, mais rejoue une fois les autres erreurs", () => {
    const retry = createQueryClient().getDefaultOptions().queries?.retry as (count: number, error: Error) => boolean;

    expect(retry(0, termsPending())).toBe(false);
    expect(retry(0, new ApiError(500))).toBe(true);
    expect(retry(1, new ApiError(500))).toBe(false);
  });
});
