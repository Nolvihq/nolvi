import { QueryClient, useQueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useUpdateOrgLegalIdentity } from "@/entities/legal/api";
import { EINVOICING_READINESS_KEY, invalidateEInvoicingReadiness } from "./readiness-api";

// G-07-17 : toute mutation web qui change une entrée de GET /api/einvoicing/readiness relit l'état de préparation.
// Le web tourne en environnement node (pas de DOM) : les hooks ne se rendent pas. On remplace useQueryClient par un
// client réel partagé et useMutation par l'identité, puis on appelle le hook comme une fonction et on rejoue son
// onSuccess.

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  const client = new actual.QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    ...actual,
    useQueryClient: () => client,
    useMutation: (options: unknown) => options,
  };
});

interface MutationOptions {
  onSuccess: (...args: unknown[]) => unknown;
}

// Espionne invalidateQueries ; la lecture des clés est différée pour voir les appels faits après l'espionnage.
function spyInvalidatedKeys(client: QueryClient): () => unknown[] {
  const spy = vi.spyOn(client, "invalidateQueries");
  return () => spy.mock.calls.map(([filters]) => filters?.queryKey);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("invalidateEInvoicingReadiness", () => {
  it("marque la requête de préparation comme invalidée", async () => {
    // Arrange
    const client = new QueryClient();
    client.setQueryData(EINVOICING_READINESS_KEY, { verdict: "ready" });

    // Act
    await invalidateEInvoicingReadiness(client);

    // Assert
    expect(client.getQueryState(EINVOICING_READINESS_KEY)?.isInvalidated).toBe(true);
  });

  it("laisse une clé sans rapport intacte", async () => {
    // Arrange
    const client = new QueryClient();
    client.setQueryData(["org-settings"], { siret: null });

    // Act
    await invalidateEInvoicingReadiness(client);

    // Assert
    expect(client.getQueryState(["org-settings"])?.isInvalidated).toBe(false);
  });
});

describe("câblage des mutations sur l'état de préparation", () => {
  it("useUpdateOrgLegalIdentity invalide l'état de préparation", async () => {
    // Arrange
    const client = useQueryClient();
    const invalidatedKeys = spyInvalidatedKeys(client);
    const options = useUpdateOrgLegalIdentity() as unknown as MutationOptions;

    // Act
    await options.onSuccess({}, {}, undefined);

    // Assert
    expect(invalidatedKeys()).toContainEqual(EINVOICING_READINESS_KEY);
  });
});
