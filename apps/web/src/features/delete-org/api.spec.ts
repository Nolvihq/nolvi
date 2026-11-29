import { MutationObserver, QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { ORG_EXPORTS_KEY } from "@/entities/org-exports/api";
import { deleteOrgMutationOptions, refreshOrgExports } from "./api";

// `refetchOnWindowFocus` est désactivé et la liste ne se rafraîchit que pendant un export en cours : sans
// invalidation explicite, « export téléchargé » ne passerait jamais au vert dans le dialogue ouvert (plan 22).
describe("refreshOrgExports", () => {
  it("invalide la liste des exports et relit celle qui est observée", async () => {
    const queryClient = new QueryClient();
    let reads = 0;
    const observer = queryClient.getQueryCache().build(queryClient, {
      queryKey: ORG_EXPORTS_KEY,
      queryFn: () => Promise.resolve(++reads),
    });
    await observer.fetch();
    expect(reads).toBe(1);
    expect(queryClient.getQueryState(ORG_EXPORTS_KEY)?.isInvalidated).toBe(false);

    await refreshOrgExports(queryClient);

    expect(queryClient.getQueryState(ORG_EXPORTS_KEY)?.isInvalidated).toBe(true);
  });

  it("ne touche pas aux autres requêtes", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["session"], { ok: true });

    await refreshOrgExports(queryClient);

    expect(queryClient.getQueryState(["session"])?.isInvalidated).toBe(false);
  });
});

// Le mot de passe est la variable de la mutation : TanStack la garde dans le MutationCache après un échec
// (gcTime par défaut : 5 min). Avec `gcTime: 0` et un `reset()` à la fermeture du dialogue, rien ne subsiste.
describe("useDeleteOrg : le mot de passe ne survit pas dans le MutationCache (W10-46)", () => {
  const PASSWORD = "Mot-de-passe-secret-1";
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const cachedVariables = (queryClient: QueryClient): string =>
    JSON.stringify(queryClient.getMutationCache().getAll().map((mutation) => mutation.state.variables ?? null));

  async function failDeletion(queryClient: QueryClient): Promise<MutationObserver<void, Error, never>> {
    const observer = new MutationObserver<void, Error, never>(queryClient, {
      ...deleteOrgMutationOptions,
      mutationFn: () => Promise.reject(new Error("refusé")),
    });
    await observer
      .mutate({ password: PASSWORD, orgName: "agence", keepInvoices: true } as never)
      .catch(() => undefined);
    return observer;
  }

  it("ne garde aucune mutation une fois l'observateur détaché (gcTime 0)", async () => {
    const queryClient = new QueryClient();
    const observer = await failDeletion(queryClient);
    expect(cachedVariables(queryClient)).toContain(PASSWORD);

    observer.reset();
    await tick();

    expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
    expect(cachedVariables(queryClient)).not.toContain(PASSWORD);
  });

  it("n'a pas le délai de conservation par défaut de TanStack (5 min)", () => {
    expect(deleteOrgMutationOptions.gcTime).toBe(0);
  });
});
