import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DepositRateEditor } from "./deposit-rate-editor";

// Rendu HTML statique du sélecteur de taux d'un brouillon d'acompte de repli (G-03-10). Le libellé du taux
// présélectionné n'est pas asserté : le sélecteur Radix ne l'émet pas forcément côté serveur. Le clic et le
// rafraîchissement du détail sont joués dans un vrai navigateur par l'UAT.

const LINES = [{ id: "line-1", sourceType: "DEPOSIT", vatRate: "0.2" }] as const;

function renderEditor(): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <DepositRateEditor invoiceId="inv-1" lines={LINES} />
    </QueryClientProvider>,
  );
}

describe("DepositRateEditor", () => {
  it("affiche le libellé, l'aide et le bouton verbatim", () => {
    const html = renderEditor();

    expect(html).toContain("Taux de TVA de l&#x27;acompte");
    expect(html).toContain(
      "Le budget du projet est illisible : choisissez le taux de TVA de cet acompte. Le montant encaissé ne change pas.",
    );
    expect(html).toContain("Corriger le taux");
  });

  it("à l'état initial, le choix égale le taux actuel : le bouton est désactivé", () => {
    const html = renderEditor();

    expect(html).toMatch(/<button[^>]*\sdisabled=""[^>]*>Corriger le taux<\/button>/);
  });
});
