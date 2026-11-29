import { expect, test, type Locator, type Page } from "@playwright/test";
import { apiAs, createDraft } from "../fixtures/composition-data";
import { storageStatePath } from "../fixtures/harness";
import { shotRef } from "../fixtures/shots";

// Gap G-07-20 (UAT 07, test 12) : la ligne libre du brouillon débordait de sa carte à 768 px (scrollWidth 794).
// 768 px est la plus petite largeur servie par l'application connectée : en dessous, MobileGate affiche l'avis
// « version mobile ». On mesure ici, sur /invoices/:id d'un brouillon, que la ligne et le `main` visible tiennent
// (scrollWidth <= clientWidth), que le bouton « Retirer la ligne » reste dans la carte et le viewport et fonctionne
// à 768 px, et qu'à 1280 px la ligne reste unique (description, quantité, bouton à la même hauteur).
// Captures : e2e/artifacts/uat/07-27-free-lines-<largeur>.png.

const LONG_DESCRIPTION =
  "Refonte complète du site institutionnel et de l'espace client avec migration des contenus historiques 2019-2026";
const SLOW_UI_TIMEOUT_MS = 15_000;
const SAME_ROW_TOLERANCE_PX = 4;
const REMOVE_LABEL = "Retirer la ligne";

let draftId = "";

test.beforeAll(async () => {
  const owner = await apiAs("owner");
  draftId = (
    await createDraft(owner, { freeLines: [{ description: LONG_DESCRIPTION, quantity: "1", unitPrice: "200", vatRate: 0.2 }] })
  ).id;
  await owner.dispose();
});

test.use({ storageState: storageStatePath("owner") });

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function boxOf(locator: Locator, name: string): Promise<Box> {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`${name} sans boîte englobante`);
  return box;
}

async function expectNoHorizontalOverflow(block: Locator, name: string): Promise<void> {
  const { scrollWidth, clientWidth } = await block.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
  expect(scrollWidth, `${name} déborde horizontalement (scrollWidth ${scrollWidth} > clientWidth ${clientWidth})`).toBeLessThanOrEqual(
    clientWidth,
  );
}

async function openDraft(page: Page, width: number, height: number): Promise<{ row: Locator; card: Locator; description: Locator }> {
  await page.setViewportSize({ width, height });
  await page.goto(`/invoices/${draftId}`);
  const description = page.locator('main:visible input[id^="free-desc-"]').first();
  await expect(description).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
  await expect(description).toHaveValue(LONG_DESCRIPTION);
  const row = description.locator("xpath=ancestor::div[contains(@class,'grid')][1]");
  // L'éditeur n'a pas de boîte propre : la « carte » est le bloc de la ligne (bordure basse), pleine largeur de l'éditeur.
  const card = description.locator("xpath=ancestor::div[contains(@class,'border-b')][1]");
  return { row, card, description };
}

test.describe("07-27 : ligne libre du brouillon (G-07-20)", () => {
  test("768 px : la ligne tient dans sa carte et le bouton Retirer la ligne est atteignable", async ({ page }) => {
    const { row, card, description } = await openDraft(page, 768, 1024);
    await shotRef(page, "07-27", "free-lines-768");

    await expectNoHorizontalOverflow(row, "la ligne libre");
    await expectNoHorizontalOverflow(page.locator("main:visible"), "main");

    const remove = page.getByRole("button", { name: REMOVE_LABEL });
    await expect(remove).toBeEnabled();
    const cardBox = await boxOf(card, "la carte");
    const buttonBox = await boxOf(remove, "le bouton Retirer la ligne");
    expect(buttonBox.x, "bouton à gauche de la carte").toBeGreaterThanOrEqual(cardBox.x);
    expect(buttonBox.x + buttonBox.width, "bouton à droite de la carte").toBeLessThanOrEqual(cardBox.x + cardBox.width);
    expect(buttonBox.x + buttonBox.width, "bouton hors du viewport").toBeLessThanOrEqual(768);

    // UI-REVIEW 07 : le tableau des lignes en lecture laissait ~80 px (17 %) à la description à 768 px ; les colonnes
    // numériques sans retour à la ligne en prennent ~290 px, la description garde au moins 30 % de la largeur.
    const table = page.locator("main:visible table").first();
    const descriptionCell = table.locator("tbody tr").first().locator("td").first();
    const tableBox = await boxOf(table, "le tableau des lignes");
    const cellBox = await boxOf(descriptionCell, "la cellule description");
    expect(cellBox.width, `description ${cellBox.width}px sur ${tableBox.width}px`).toBeGreaterThanOrEqual(tableBox.width * 0.3);
    await expectNoHorizontalOverflow(table.locator("xpath=.."), "le tableau des lignes");

    await remove.click();
    await expect(description).toHaveCount(0);
  });

  test("1024 px : aucun débordement de la ligne ni de la page", async ({ page }) => {
    const { row } = await openDraft(page, 1024, 900);
    await shotRef(page, "07-27", "free-lines-1024");

    await expectNoHorizontalOverflow(row, "la ligne libre");
    await expectNoHorizontalOverflow(page.locator("main:visible"), "main");

    // UI-REVIEW 07 : le bouton Retirer la ligne reste collé au sélecteur de TVA, pas rejeté au bout de la rangée.
    const vatBox = await boxOf(row.getByRole("combobox").last(), "le sélecteur de TVA");
    const removeBox = await boxOf(page.getByRole("button", { name: REMOVE_LABEL }), "le bouton Retirer la ligne");
    expect(removeBox.x - (vatBox.x + vatBox.width), "écart TVA / bouton").toBeLessThanOrEqual(24);
  });

  test("1280 px : une seule rangée, aucun débordement", async ({ page }) => {
    const { row, description } = await openDraft(page, 1280, 900);
    await shotRef(page, "07-27", "free-lines-1280");

    await expectNoHorizontalOverflow(row, "la ligne libre");
    await expectNoHorizontalOverflow(page.locator("main:visible"), "main");

    const descriptionTop = (await boxOf(description, "la description")).y;
    const quantityTop = (await boxOf(row.locator('input[id^="free-qty-"]'), "la quantité")).y;
    const buttonTop = (await boxOf(page.getByRole("button", { name: REMOVE_LABEL }), "le bouton")).y;
    expect(Math.abs(descriptionTop - quantityTop), "description et quantité sur la même rangée").toBeLessThanOrEqual(SAME_ROW_TOLERANCE_PX);
    expect(Math.abs(descriptionTop - buttonTop), "description et bouton sur la même rangée").toBeLessThanOrEqual(
      SAME_ROW_TOLERANCE_PX + 28,
    );
  });
});
