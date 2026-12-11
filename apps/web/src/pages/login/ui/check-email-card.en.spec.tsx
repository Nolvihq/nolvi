import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/shared/i18n";
import { CheckEmailCard } from "./check-email-card";

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

afterEach(async () => {
  await i18n.changeLanguage("fr");
});

function render(isOAuthFlow: boolean): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <CheckEmailCard email="ana@example.com" isOAuthFlow={isOAuthFlow} onUseAnotherAddress={vi.fn()} />
    </QueryClientProvider>,
  );
}

describe("CheckEmailCard en anglais", () => {
  it("affiche le titre, le corps avec l'adresse et les actions en anglais", () => {
    const html = render(false);
    expect(html).toContain("Check your inbox");
    expect(html).toContain('<span class="break-all">ana@example.com</span>');
    expect(html).toContain("Resend the email (60 s)");
    expect(html).toContain("Use another address");
  });

  it("ne contient aucune lettre accentuée française", () => {
    expect(render(true)).not.toMatch(/[éèêàçùôî]/);
  });

  it("le rappel de reprise OAuth est en anglais", () => {
    expect(render(true)).toContain("start the Nolvi connection again from your assistant");
  });
});
