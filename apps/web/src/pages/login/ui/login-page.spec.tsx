import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_LEGAL_VERSION, type PublicSignupConfigDto } from "@nolvi/shared";
import { LoginPage } from "./login-page";

const mocks = vi.hoisted(() => ({
  configQuery: {
    data: undefined as PublicSignupConfigDto | undefined,
    isPending: false,
    isError: false,
    refetch: () => Promise.resolve(),
  },
}));

vi.mock("@/entities/auth/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/entities/auth/api")>()),
  usePublicSignupConfig: () => mocks.configQuery,
}));

const ACCOUNT = { email: "demo@example.com", password: "NolviDemo2026" };

function config(overrides: Partial<PublicSignupConfigDto> = {}): PublicSignupConfigDto {
  return {
    mode: "open",
    signupOpen: true,
    firstAccount: false,
    smtpConfigured: false,
    captchaEnabled: false,
    termsVersion: DEFAULT_LEGAL_VERSION,
    privacyVersion: DEFAULT_LEGAL_VERSION,
    ai: null,
    demoAccount: null,
    ...overrides,
  };
}

function renderLoginPage(data: PublicSignupConfigDto): string {
  mocks.configQuery = {
    data,
    isPending: false,
    isError: false,
    refetch: () => Promise.resolve(),
  };
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("LoginPage DemoAccountBox", () => {
  it("n'affiche pas l'encadré de démonstration quand demoAccount vaut null", () => {
    const html = renderLoginPage(config({ demoAccount: null }));

    expect(html).not.toContain("Compte de démonstration");
    expect(html).not.toContain(ACCOUNT.email);
  });

  it("affiche l'encadré de démonstration sur l'onglet connexion quand demoAccount est présent", () => {
    const html = renderLoginPage(config({ demoAccount: ACCOUNT }));

    expect(html).toContain("Compte de démonstration");
    expect(html).toContain(ACCOUNT.email);
    expect(html).toContain(ACCOUNT.password);
  });

  it("n'affiche pas l'encadré de démonstration hors de l'onglet connexion", () => {
    const html = renderLoginPage(
      config({
        mode: "closed",
        firstAccount: true,
        demoAccount: ACCOUNT,
      }),
    );

    expect(html).not.toContain("Compte de démonstration");
    expect(html).not.toContain(ACCOUNT.email);
  });
});
