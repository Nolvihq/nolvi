import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { GridFooter } from "./grid-footer";

// Pied de grille : pluriels, durée et bandeau des saisies rejetées suivent la langue active (I18N-01).

function render(draftCount: number, rejectedCount: number): string {
  return renderToStaticMarkup(
    <GridFooter
      summary={{ draftCount, draftMinutes: 150, rejectedCount }}
      submitAction={null}
      locked={false}
      addDisabled={false}
      onAddRow={() => undefined}
    />,
  );
}

describe("GridFooter en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("accorde le singulier et le pluriel des brouillons", () => {
    expect(render(1, 0)).toContain("1 draft entry this week · 2:30");
    expect(render(3, 0)).toContain("3 draft entries this week · 2:30");
    expect(render(1, 0)).toContain("Add a row");
  });

  it("affiche le bandeau des saisies rejetées en anglais", () => {
    expect(render(0, 1)).toContain("1 entry was rejected this week.");
    expect(render(0, 2)).toContain("2 entries were rejected this week.");
  });

  it("garde le français d'origine en fr", async () => {
    await i18n.changeLanguage("fr");
    expect(render(1, 1)).toContain("1 saisie en brouillon cette semaine · 2:30");
    expect(render(2, 2)).toContain("2 saisies en brouillon cette semaine · 2:30");
    expect(render(0, 1)).toContain("1 saisie rejetée cette semaine. Modifiez-la pour la repasser en brouillon, puis soumettez-la à nouveau.");
    expect(render(0, 2)).toContain("2 saisies rejetées cette semaine. Modifiez-les pour les repasser en brouillon, puis soumettez à nouveau.");
  });
});
