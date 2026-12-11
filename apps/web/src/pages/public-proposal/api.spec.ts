import { MutationObserver, QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { publicApi } from "@/shared/api/public-client";
import { publicProposalKey, signProposalOptions, type PublicProposal, type SignInput } from "./api";

// Signature publique : après un succès, le cache de la proposition passe à SIGNED en local (le badge
// « Envoyée » devient « Signée » sans refetch). Environnement node, sans DOM : MutationObserver joue la
// mutation comme le ferait useMutation.

vi.mock("@/shared/api/public-client", () => ({
  publicApi: { get: vi.fn(), post: vi.fn(), getBlob: vi.fn() },
}));

const INPUT: SignInput = { signerName: "Jeanne Martin", signerEmail: "jeanne@example.com", consent: true, contentHash: "a".repeat(64) };

const SENT_PROPOSAL = { title: "Refonte", status: "SENT" } as PublicProposal;

function setup() {
  const queryClient = new QueryClient();
  const setQueryData = vi.spyOn(queryClient, "setQueryData");
  const observer = new MutationObserver(queryClient, signProposalOptions(queryClient, "tok-1"));
  return { queryClient, setQueryData, observer };
}

describe("publicProposalKey", () => {
  it("construit la clé [public-proposal, token]", () => {
    expect(publicProposalKey("tok-1")).toEqual(["public-proposal", "tok-1"]);
  });
});

describe("signProposalOptions", () => {
  beforeEach(() => {
    vi.mocked(publicApi.post).mockReset();
  });

  it("poste la signature puis passe la proposition en cache à SIGNED", async () => {
    const result = { signerName: "Jeanne Martin", signedAt: "2026-11-24T10:00:00.000Z", alreadySigned: false };
    vi.mocked(publicApi.post).mockResolvedValue(result);
    const { queryClient, setQueryData, observer } = setup();
    queryClient.setQueryData(publicProposalKey("tok-1"), SENT_PROPOSAL);
    setQueryData.mockClear();

    await expect(observer.mutate(INPUT)).resolves.toEqual(result);

    expect(publicApi.post).toHaveBeenCalledWith("/public/proposals/tok-1/sign", INPUT);
    expect(setQueryData).toHaveBeenCalledTimes(1);
    expect(setQueryData.mock.calls[0]?.[0]).toEqual(["public-proposal", "tok-1"]);
    expect(queryClient.getQueryData<PublicProposal>(publicProposalKey("tok-1"))).toEqual({
      title: "Refonte",
      status: "SIGNED",
    });
  });

  it("laisse un cache vide vide (le updater renvoie undefined)", async () => {
    vi.mocked(publicApi.post).mockResolvedValue({ signerName: "x", signedAt: "", alreadySigned: false });
    const { queryClient, setQueryData, observer } = setup();

    await observer.mutate(INPUT);

    const updater = setQueryData.mock.calls[0]?.[1] as (old: PublicProposal | undefined) => PublicProposal | undefined;
    expect(updater(undefined)).toBeUndefined();
    expect(queryClient.getQueryData(publicProposalKey("tok-1"))).toBeUndefined();
  });

  it("ne touche pas au cache quand la signature échoue", async () => {
    vi.mocked(publicApi.post).mockRejectedValue(new Error("503"));
    const { queryClient, setQueryData, observer } = setup();
    queryClient.setQueryData(publicProposalKey("tok-1"), SENT_PROPOSAL);
    setQueryData.mockClear();

    await expect(observer.mutate(INPUT)).rejects.toThrow("503");

    expect(setQueryData).not.toHaveBeenCalled();
    expect(queryClient.getQueryData<PublicProposal>(publicProposalKey("tok-1"))?.status).toBe("SENT");
  });
});
