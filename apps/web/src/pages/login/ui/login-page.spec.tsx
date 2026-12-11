import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LEGAL_VERSION, type PublicSignupConfigDto } from "@nolvi/shared";
import { i18n } from "@/shared/i18n";
import { LoginPage } from "./login-page";

// Condition d'affichage de l'encadré du compte de démo au niveau de la page (#74) : la spec du composant
// vérifie son rendu, celle-ci vérifie qu'il n'apparaît que si la config publique porte un compte, sur l'onglet
// connexion. Rendu statique : seule la réponse de GET /api/public/signup-config est simulée.

const signupConfig = vi.hoisted(() => ({ current: undefined as PublicSignupConfigDto | undefined }));

vi.mock("@/entities/auth/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/entities/auth/api")>()),
  usePublicSignupConfig: () => ({
    data: signupConfig.current,
    isPending: false,
    isError: false,
    refetch: () => Promise.resolve(),
  }),
}));

const DEMO = { email: "demo@example.com", password: "NolviDemo2026" };
const DEMO_TITLE = "Compte de démonstration";

function renderWith(overrides: Partial<PublicSignupConfigDto>): string {
  signupConfig.current = {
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
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={["/login"]}>
        <LoginPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(async () => {
  signupConfig.current = undefined;
  await i18n.changeLanguage("fr");
});

describe("LoginPage : encadré du compte de démo", () => {
  it("reste absent quand la config ne porte aucun compte de démo (instance auto-hébergée par défaut)", () => {
    const html = renderWith({ demoAccount: null });

    expect(html).toContain("Nolvi");
    expect(html).not.toContain(DEMO_TITLE);
  });

  it("s'affiche sur l'onglet connexion avec l'adresse et le mot de passe du compte", () => {
    const html = renderWith({ demoAccount: DEMO });

    expect(html).toContain(DEMO_TITLE);
    expect(html).toContain(DEMO.email);
    expect(html).toContain(DEMO.password);
  });

  it("reste absent quand l'onglet actif n'est pas la connexion (premier compte d'une instance fermée)", () => {
    const html = renderWith({ mode: "closed", firstAccount: true, demoAccount: DEMO });

    expect(html).not.toContain(DEMO_TITLE);
    expect(html).not.toContain(DEMO.password);
  });
});
