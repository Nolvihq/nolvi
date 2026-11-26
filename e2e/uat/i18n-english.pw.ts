import { expect, test, type Page } from "@playwright/test";
import { seed, storageStatePath } from "../fixtures/harness";

// Fumée anglaise (I18N-01, 06-45) : le propriétaire du seed choisit l'anglais (kessel_lang=en dans localStorage, posé
// avant la première navigation) et parcourt les contacts, la liste des factures, une fiche facture et les réglages de
// TVA. Sur chaque page : html lang="en", un libellé anglais du catalogue, aucune lettre accentuée dans le contenu
// principal. Les noms de langue du sélecteur (« Français ») sont des endonymes voulus, ils sont retirés avant le test.
// La config Playwright garde locale fr-FR : le reste de l'UAT reste en français.

const SLOW_UI_TIMEOUT_MS = 15_000;
const FRENCH_ACCENT = /[àâäçéèêëîïôöûùüÿœÀÂÇÉÈÊËÎÏÔÛÙÜŒ]/;
const LANGUAGE_ENDONYM = /Français/g;

async function expectEnglishPage(page: Page, label: string | RegExp): Promise<void> {
  await expect(page.locator("html")).toHaveAttribute("lang", "en", { timeout: SLOW_UI_TIMEOUT_MS });
  await expect(page.getByText(label).first()).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
  const content = (await page.locator("main").first().innerText()).replace(LANGUAGE_ENDONYM, "");
  expect(content.match(FRENCH_ACCENT)?.[0] ?? null, `lettre accentuée dans le contenu principal :\n${content}`).toBeNull();
}

test.describe("interface en anglais", () => {
  test.use({ storageState: storageStatePath("owner") });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("kessel_lang", "en"));
  });

  test("contacts, factures, fiche facture et réglages de TVA", async ({ page }) => {
    await page.goto("/");
    await expectEnglishPage(page, "New contact");

    await page.goto("/invoices");
    await expectEnglishPage(page, "New invoice");
    await expect(page.getByRole("heading", { name: "Invoices" })).toBeVisible();

    const { overdue } = seed().invoices;
    await page.goto(`/invoices/${overdue.id}`);
    await expectEnglishPage(page, "Due date");
    await expect(page.getByText("Overdue").first()).toBeVisible();

    await page.goto("/settings/vat");
    await expectEnglishPage(page, "Default VAT rate");
    await expect(page.getByRole("heading", { name: "VAT & localisation" })).toBeVisible();
    await expect(page.locator("#vat-locale-helper")).toHaveText("This language also applies to your organisation's emails and documents.");
  });
});
