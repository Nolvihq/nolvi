import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { i18n } from "@/shared/i18n";
import { DEFAULT_FILTERS } from "@/entities/invoice/list";
import { INVOICE_STATUS_META } from "@/entities/invoice/status";
import { InvoiceListFilters } from "./invoice-list-filters";

// Les libellés sont lus à l'appel : la langue active au rendu fait foi.

const CLIENTS = [{ id: "c1", name: "Atelier Nord" }];

function render(): string {
  return renderToStaticMarkup(<InvoiceListFilters filters={DEFAULT_FILTERS} clients={CLIENTS} onChange={() => undefined} />);
}

describe("InvoiceListFilters en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("affiche les étiquettes de filtre en anglais", () => {
    const html = render();
    expect(html).toContain(">Status<");
    expect(html).toContain(">Client<");
    expect(html).toContain(">From<");
    expect(html).toContain(">To<");
    expect(html).not.toContain(">Statut<");
    expect(html).not.toContain(">Du<");
  });

  it("lit les statuts proposés dans les getters de l'entité, en anglais", () => {
    expect(INVOICE_STATUS_META.DRAFT.label).toBe("Draft");
    expect(INVOICE_STATUS_META.CREDIT_NOTE.label).toBe("Credit note");
    expect(i18n.t("invoice-list:filters.all_statuses")).toBe("All statuses");
    expect(i18n.t("invoice-list:filters.all_clients")).toBe("All clients");
  });

  it("revient au français après restauration de la langue", async () => {
    await i18n.changeLanguage("fr");
    const html = render();
    expect(html).toContain(">Statut<");
    expect(html).toContain(">Du<");
    expect(html).toContain(">Au<");
    expect(i18n.t("invoice-list:filters.all_statuses")).toBe("Tous les statuts");
    expect(INVOICE_STATUS_META.DRAFT.label).toBe("Brouillon");
  });
});
