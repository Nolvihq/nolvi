import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { ORG_EXPORTS_KEY } from "@/entities/org-exports/api";
import { refreshOrgExports } from "./api";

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
