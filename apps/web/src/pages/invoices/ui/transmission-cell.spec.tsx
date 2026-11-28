import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { InvoiceTransmissionBadgeDto } from "@kessel/shared";
import { TransmissionCell, TransmissionHead } from "./transmission-cell";

// Colonne « Transmission » de la liste des factures (06-UI-SPEC S3, EINV-03) : rendu statique (environnement node),
// langue forcée en fr par test-setup.ts. Le but est de prouver ce que l'utilisateur lit dans la cellule, pas la table de
// correspondance (déjà couverte par transmission-model.spec.ts).

const badge = (overrides: Partial<InvoiceTransmissionBadgeDto> = {}): InvoiceTransmissionBadgeDto => ({
  status: "PENDING",
  lifecycleCode: null,
  reasonCode: null,
  connectionBlocked: false,
  ...overrides,
});

const inRow = (node: React.ReactElement): string =>
  renderToStaticMarkup(
    <table>
      <thead>
        <tr>{node}</tr>
      </thead>
      <tbody>
        <tr>{node}</tr>
      </tbody>
    </table>,
  );

afterEach(async () => {
  const { i18n } = await import("@/shared/i18n");
  await i18n.changeLanguage("fr");
});

describe("colonne Transmission de la liste des factures", () => {
  it("une facture déposée affiche la pastille Déposée dans la cellule", () => {
    const html = inRow(<TransmissionCell transmission={badge({ status: "DEPOSITED", lifecycleCode: "200" })} />);

    expect(html).toContain("Déposée");
    expect(html).toContain("whitespace-nowrap");
  });

  it("une facture rejetée affiche Rejetée, une facture échouée avant la PA ne l'affiche jamais", () => {
    const rejected = inRow(<TransmissionCell transmission={badge({ status: "REJECTED", lifecycleCode: "213" })} />);
    const failed = inRow(<TransmissionCell transmission={badge({ status: "FAILED", reasonCode: "PRECHECK" })} />);

    expect(rejected).toContain("Rejetée");
    expect(failed).not.toContain("Rejetée");
  });

  it("une facture sans transmission (null ou absente) affiche un tiret, jamais de pastille", () => {
    for (const transmission of [null, undefined]) {
      const html = inRow(<TransmissionCell transmission={transmission} />);

      expect(html).toContain("text-slate-400");
      expect(html).not.toContain("whitespace-nowrap");
      expect(html).not.toContain("Déposée");
    }
  });

  it("l'en-tête de colonne est Transmission en français", () => {
    const html = inRow(<TransmissionHead />);

    expect(html).toContain('scope="col"');
    expect(html).toContain("Transmission");
  });

  it("en anglais, la pastille d'une facture déposée est Submitted et le motif français a disparu", async () => {
    const { i18n } = await import("@/shared/i18n");
    await i18n.changeLanguage("en");

    const html = inRow(<TransmissionCell transmission={badge({ status: "DEPOSITED", lifecycleCode: "200" })} />);

    expect(html).toContain("Submitted");
    expect(html).not.toContain("Déposée");
  });
});
