import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { WeekControl } from "./week-control";

// Navigation de semaine : libellés, numéro et mois suivent la langue active (I18N-01).

function render(monday: string, currentMonday: string): string {
  return renderToStaticMarkup(<WeekControl monday={monday} currentMonday={currentMonday} onChange={() => undefined} />);
}

describe("WeekControl en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("affiche les libellés de navigation, le mois et le numéro de semaine en anglais", () => {
    const html = render("2026-11-23", "2026-11-16");
    expect(html).toContain('aria-label="Previous week"');
    expect(html).toContain('aria-label="Next week"');
    expect(html).toContain("Today");
    expect(html).toContain("Week of 23 to 29 November 2026");
    expect(html).toContain("W48");
    expect(html).not.toContain("Semaine");
    expect(html).not.toContain("Aujourd");
  });

  it("revient au français quand la langue change", async () => {
    await i18n.changeLanguage("fr");
    const html = render("2026-11-23", "2026-11-16");
    expect(html).toContain('aria-label="Semaine précédente"');
    expect(html).toContain('aria-label="Semaine suivante"');
    expect(html).toContain("Aujourd&#x27;hui");
    expect(html).toContain("novembre 2026");
    expect(html).toContain("S48");
  });
});
