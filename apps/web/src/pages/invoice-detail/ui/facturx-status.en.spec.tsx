import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { InvoiceDetailDto } from "@nolvi/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { FACTURX_STORED_TEXT } from "../lib/facturx-error";
import { FacturxStatusCard } from "./facturx-status";

// Le diagnostic persisté par l'API est français : un utilisateur anglais le lit en anglais, via la carte de clés.

const STORED_SERVICE = FACTURX_STORED_TEXT.service;

function render(facturxError: string | null): string {
  const invoice = {
    id: "inv-1",
    status: "ISSUED",
    facturxStatus: "FAILED",
    facturxError,
    bank: { statementUpTo: null, transferPending: false, statementBeforeDueDate: false },
  } as unknown as InvoiceDetailDto;
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <FacturxStatusCard invoice={invoice} isOwner />
    </QueryClientProvider>,
  );
}

describe("FacturxStatusCard en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("affiche le diagnostic connu en anglais, jamais le texte français stocké", () => {
    const html = render(STORED_SERVICE);

    expect(html).toContain("The Factur-X service is unavailable or refused the generation");
    expect(html).toContain("Generation failed. Issuing the invoice is not affected.");
    expect(html).toContain("Regenerate the Factur-X file");
    expect(html).not.toContain("indisponible");
  });

  it("affiche une phrase générique anglaise pour un diagnostic inconnu", () => {
    const html = render("Raison persistée imprévue");

    expect(html).toContain("The Factur-X file could not be generated.");
    expect(html).not.toContain("imprévue");
  });

  it("rend le texte stocké tel quel en français", async () => {
    await i18n.changeLanguage("fr");
    const html = render(STORED_SERVICE).replaceAll("&#x27;", "'");

    expect(html).toContain(STORED_SERVICE);
    expect(html).toContain("Régénérer le Factur-X");
  });
});
