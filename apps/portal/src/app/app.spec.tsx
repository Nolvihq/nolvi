import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { BrandedShell } from "./app";
import * as api from "@/shared/lib/api";

vi.mock("@/shared/lib/api", () => ({
  portalApi: { branding: vi.fn() },
}));

function renderShell() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <BrandedShell>
        <p>contenu</p>
      </BrandedShell>
    </QueryClientProvider>,
  );
}

describe("BrandedShell : logo d'agence", () => {
  it("affiche le logo https", async () => {
    vi.mocked(api.portalApi.branding).mockResolvedValue({ orgName: "Agence", logo: "https://logos.example/l.png", brandColor: null });

    renderShell();

    expect(await screen.findByRole("img", { name: "Agence" })).toHaveAttribute("src", "https://logos.example/l.png");
  });

  it.each(["http://logos.example/l.png", "javascript:alert(1)"])("n'affiche pas le logo %s", async (logo) => {
    vi.mocked(api.portalApi.branding).mockResolvedValue({ orgName: "Agence", logo, brandColor: null });

    renderShell();

    await waitFor(() => expect(api.portalApi.branding).toHaveBeenCalled());
    expect(await screen.findByText("contenu")).toBeInTheDocument();
    expect(screen.queryByRole("img")).toBeNull();
  });
});
