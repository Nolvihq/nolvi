import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/shared/api/client";
import { toast } from "@/shared/ui/sonner";
import { MCP_CONNECTIONS_KEY, handleRevokeError } from "./api";

vi.mock("@/shared/ui/sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

describe("handleRevokeError (WR-06)", () => {
  let queryClient: QueryClient;
  let invalidate: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    queryClient = new QueryClient();
    invalidate = vi.fn(async () => undefined);
    queryClient.invalidateQueries = invalidate as unknown as QueryClient["invalidateQueries"];
  });

  it("404 : connexion déjà révoquée, liste rafraîchie, dialogue fermé, pas de toast d'erreur", () => {
    const onGone = vi.fn();

    handleRevokeError(new ApiError(404), queryClient, onGone);

    expect(invalidate).toHaveBeenCalledWith({ queryKey: MCP_CONNECTIONS_KEY });
    expect(onGone).toHaveBeenCalledTimes(1);
    expect(toast.info).toHaveBeenCalledWith("Connexion déjà révoquée.");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("autre échec : liste rafraîchie, toast d'erreur, dialogue laissé ouvert", () => {
    const onGone = vi.fn();

    handleRevokeError(new ApiError(500), queryClient, onGone);
    handleRevokeError(new Error("réseau"), queryClient, onGone);

    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(toast.error).toHaveBeenCalledTimes(2);
    expect(onGone).not.toHaveBeenCalled();
  });
});
