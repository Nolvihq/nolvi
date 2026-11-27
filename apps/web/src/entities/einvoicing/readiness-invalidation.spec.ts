import { QueryClient, useQueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useUpdateOrgName, usePatchOrgSettings } from "@/entities/access/api";
import { CLIENT_ORGS_KEY, useCreateClientOrg, useUpdateClientOrg } from "@/entities/client-org/api";
import { INVOICES_KEY } from "@/entities/invoice/api";
import { ORG_SETTINGS_KEY, useUpdateOrgLegalIdentity } from "@/entities/legal/api";
import { useUpdateOrgSettings } from "@/pages/settings-vat/api";
import { toast } from "@/shared/ui/sonner";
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

vi.mock("@/shared/ui/sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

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

  it("useUpdateOrgSettings (TVA) invalide l'état de préparation et garde l'écriture du cache", async () => {
    // Arrange
    const client = useQueryClient();
    const invalidatedKeys = spyInvalidatedKeys(client);
    const options = useUpdateOrgSettings() as unknown as MutationOptions;
    const saved = { vatRegime: "NORMAL", vatNumber: "FR12345678901" };

    // Act
    await options.onSuccess(saved, {}, undefined);

    // Assert
    expect(invalidatedKeys()).toContainEqual(EINVOICING_READINESS_KEY);
    expect(client.getQueryData(ORG_SETTINGS_KEY)).toEqual(saved);
  });

  it("usePatchOrgSettings (assistant) invalide l'état de préparation", async () => {
    // Arrange
    const client = useQueryClient();
    const invalidatedKeys = spyInvalidatedKeys(client);
    const options = usePatchOrgSettings() as unknown as MutationOptions;

    // Act
    await options.onSuccess({}, {}, undefined);

    // Assert
    expect(invalidatedKeys()).toContainEqual(EINVOICING_READINESS_KEY);
    expect(invalidatedKeys()).toContainEqual(ORG_SETTINGS_KEY);
  });

  it("useUpdateClientOrg invalide l'état de préparation et garde ses autres invalidations", async () => {
    // Arrange
    const client = useQueryClient();
    const invalidatedKeys = spyInvalidatedKeys(client);
    const options = useUpdateClientOrg("client-1") as unknown as MutationOptions;

    // Act
    await options.onSuccess({}, {}, undefined);

    // Assert
    expect(invalidatedKeys()).toEqual(
      expect.arrayContaining([
        EINVOICING_READINESS_KEY,
        CLIENT_ORGS_KEY,
        [...CLIENT_ORGS_KEY, "client-1", "overview"],
        INVOICES_KEY,
      ]),
    );
  });

  it("useCreateClientOrg invalide l'état de préparation, garde son toast et son callback", async () => {
    // Arrange
    const client = useQueryClient();
    const invalidatedKeys = spyInvalidatedKeys(client);
    const onCreated = vi.fn();
    const options = useCreateClientOrg(onCreated) as unknown as MutationOptions;

    // Act
    await options.onSuccess({}, {}, undefined);

    // Assert
    expect(invalidatedKeys()).toEqual(expect.arrayContaining([EINVOICING_READINESS_KEY, CLIENT_ORGS_KEY]));
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it("useUpdateOrgName n'invalide pas l'état de préparation (le nom n'en est pas une entrée)", async () => {
    // Arrange
    const client = useQueryClient();
    const invalidatedKeys = spyInvalidatedKeys(client);
    const options = useUpdateOrgName() as unknown as MutationOptions;

    // Act
    await options.onSuccess({}, "Agence Test", undefined);

    // Assert
    expect(invalidatedKeys()).not.toContainEqual(EINVOICING_READINESS_KEY);
  });
});
