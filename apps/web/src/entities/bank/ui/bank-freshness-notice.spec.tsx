import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { InvoiceBankInfoDto } from "@nolvi/shared";
import { describe, expect, it } from "vitest";
import { BankFreshnessNotice } from "./bank-freshness-notice";

// Notice de fraîcheur du relevé bancaire, en français (langue par défaut des tests).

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

describe("BankFreshnessNotice, variante meta", () => {
  it("relevé connu : date au format JJ/MM/AAAA", () => {
    const html = render(bank({ statementUpTo: "2026-12-08" }), "meta");

    expect(html).toContain("Relevé bancaire pris en compte jusqu&#x27;au 08/12/2026");
    expect(html).not.toContain("Virement reçu");
  });

  it("aucun relevé : « Aucun relevé importé »", () => {
    expect(render(bank({}), "meta")).toContain("Aucun relevé importé");
  });

  it("virement en attente : phrase ambre et lien vers /banking", () => {
    const html = render(bank({ statementUpTo: "2026-12-08", transferPending: true }), "meta");

    expect(html).toContain("Virement reçu, à valider");
    expect(html).toContain('href="/banking"');
    expect(html).toContain("Ouvrir la page Banque");
  });

  it("la variante meta n'affiche jamais l'avertissement de relance", () => {
    const html = render(bank({ statementUpTo: "2026-12-01", statementBeforeDueDate: true }), "meta");

    expect(html).not.toContain("antérieur à l&#x27;échéance");
  });
});

describe("BankFreshnessNotice, variante reminder", () => {
  it("virement en attente : la phrase de relance vient avant la ligne de fraîcheur", () => {
    const html = render(bank({ statementUpTo: "2026-12-08", transferPending: true }), "reminder");
    const pending = html.indexOf("vérifiez la page Banque avant de relancer");
    const line = html.indexOf("Relevé bancaire pris en compte");

    expect(pending).toBeGreaterThan(-1);
    expect(line).toBeGreaterThan(pending);
    expect(html).toContain('href="/banking"');
  });

  it("relevé antérieur à l'échéance : avertissement d'antériorité", () => {
    const html = render(bank({ statementUpTo: "2026-12-01", statementBeforeDueDate: true }), "reminder");

    expect(html).toContain("Le relevé est antérieur à l&#x27;échéance");
    expect(html).not.toContain("Aucun relevé importé : le paiement");
  });

  it("aucun relevé : avertissement de paiement non vérifiable", () => {
    const html = render(bank({}), "reminder");

    expect(html).toContain("Aucun relevé importé");
    expect(html).toContain("le paiement n&#x27;a pas pu être vérifié");
  });

  it("relevé à jour et rien en attente : seulement la ligne de fraîcheur, sans avertissement", () => {
    const html = render(bank({ statementUpTo: "2026-12-09" }), "reminder");

    expect(html).toContain("Relevé bancaire pris en compte jusqu&#x27;au 09/12/2026");
    expect(html).not.toContain("antérieur");
    expect(html).not.toContain("n&#x27;a pas pu être vérifié");
    expect(html).not.toContain("Virement reçu");
  });
});

describe("BankFreshnessNotice, relance jamais bloquée", () => {
  it("n'émet aucun bouton ni attribut disabled, quel que soit l'état", () => {
    const states = [
      bank({}),
      bank({ statementUpTo: "2026-12-01", statementBeforeDueDate: true }),
      bank({ statementUpTo: "2026-12-08", transferPending: true }),
    ];

    for (const state of states) {
      const html = render(state, "reminder");
      expect(html).not.toContain("<button");
      expect(html).not.toContain("disabled");
    }
  });
});
