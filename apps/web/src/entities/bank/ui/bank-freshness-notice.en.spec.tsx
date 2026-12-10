import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { InvoiceBankInfoDto } from "@nolvi/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { BankFreshnessNotice } from "./bank-freshness-notice";

// Notice de fraîcheur du relevé bancaire en anglais : aucun texte français.

function bank(over: Partial<InvoiceBankInfoDto>): InvoiceBankInfoDto {
  return { statementUpTo: null, transferPending: false, statementBeforeDueDate: false, ...over };
}

function render(value: InvoiceBankInfoDto, variant: "meta" | "reminder"): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <BankFreshnessNotice bank={value} variant={variant} />
    </MemoryRouter>,
  );
}

describe("BankFreshnessNotice en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("relevé connu : date en anglais", () => {
    const html = render(bank({ statementUpTo: "2026-12-08" }), "meta");

    expect(html).toContain("Bank statement taken into account up to 08/12/2026");
    expect(html).not.toContain("Relevé");
  });

  it("aucun relevé", () => {
    const html = render(bank({}), "meta");

    expect(html).toContain("No statement imported");
    expect(html).not.toContain("Aucun");
  });

  it("virement en attente : phrase et lien en anglais", () => {
    const html = render(bank({ statementUpTo: "2026-12-08", transferPending: true }), "meta");

    expect(html).toContain("Transfer received, to be confirmed");
    expect(html).toContain("Open the Bank page");
    expect(html).toContain('href="/banking"');
    expect(html).not.toContain("Virement");
  });

  it("variante reminder : phrase de relance et avertissement en anglais", () => {
    const html = render(bank({ statementUpTo: "2026-12-01", statementBeforeDueDate: true, transferPending: true }), "reminder");

    expect(html).toContain("check the Bank page before sending a reminder");
    expect(html).toContain("The statement predates the due date");
    expect(html).not.toContain("relancer");
  });
});
