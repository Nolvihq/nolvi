import { expect, test, type Browser, type Page } from "@playwright/test";
import { expirePayLink, seed, storageStatePath } from "../fixtures/harness";
import { shot } from "../fixtures/shots";

// UAT v1.2 06 #3 (page publique /pay/:token jusqu'au rendu) + D-03 (lien régénéré ou expiré -> « Ce lien a expiré »).
// Limite connue (Pitfall 8) : Stripe Elements ne se charge pas avec un client_secret factice ; le paiement carte réel
// est vérifié par l'humain (plan 01-20).

const AMOUNT_TTC = /120,00\s*€/;
const STRIPE_JS = "https://js.stripe.com/**";

test.use({ storageState: storageStatePath("owner") });

// Visiteur anonyme (client final) : aucune session, Stripe.js bloqué pour un rendu déterministe.
async function openAsAnonymous(browser: Browser, url: string): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({ locale: "fr-FR", timezoneId: "Europe/Paris" });
  await context.route(STRIPE_JS, (route) => route.abort());
  const page = await context.newPage();
  await page.goto(url);
  return { page, close: () => context.close() };
}

test("06 #3 : la page /pay/:token se rend avec le montant et le numéro de la facture", async ({ page, browser }) => {
  const { payable } = seed().invoices;
  const created = await page.request.post(`/api/invoices/${payable.id}/pay-link`);
  expect(created.ok()).toBe(true);
  const { url } = (await created.json()) as { url: string };

  const anon = await openAsAnonymous(browser, url);
  try {
    await expect(anon.page.getByRole("heading", { name: "Montant à régler" })).toBeVisible();
    await expect(anon.page.getByText(`Facture ${payable.number}`)).toBeVisible();
    await expect(anon.page.getByText(AMOUNT_TTC).first()).toBeVisible();
    await expect(anon.page.getByText("Agence UAT")).toBeVisible();
    await shot(anon.page, 3, "page-publique-rendue");
  } finally {
    await anon.close();
  }
});

test("06 #3 / D-03 : régénérer le lien désactive l'ancien (« Ce lien a expiré »)", async ({ page, browser }) => {
  const { payable } = seed().invoices;
  const data = seed();
  await page.goto(`/invoices/${payable.id}`);
  await page.getByRole("button", { name: "Créer le lien de paiement" }).click();

  const dialog = page.getByRole("dialog", { name: "Lien de paiement" });
  const linkInput = dialog.getByLabel("Lien de paiement");
  await expect(linkInput).toHaveValue(/\/pay\//);
  await expect(dialog.getByText(/^Valable jusqu'au \d{2}\/\d{2}\/\d{4}\.$/)).toBeVisible();
  const oldUrl = await linkInput.inputValue();
  await shot(page, 3, "dialogue-lien-valable");

  await dialog.getByRole("button", { name: "Régénérer le lien" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Régénérer le lien de paiement ?" });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Régénérer le lien" }).click();
  await expect(page.getByText("Nouveau lien créé. L'ancien lien est désactivé.")).toBeVisible();
  await expect(linkInput).not.toHaveValue(oldUrl);
  const newUrl = await linkInput.inputValue();
  await shot(page, 3, "dialogue-lien-regenere");

  const old = await openAsAnonymous(browser, oldUrl);
  try {
    await expect(old.page.getByRole("heading", { name: "Ce lien a expiré" })).toBeVisible();
    await expect(old.page.getByText(data.orgName)).toBeVisible();
    await expect(old.page.getByRole("link", { name: data.contactEmail })).toHaveAttribute(
      "href",
      `mailto:${data.contactEmail}`,
    );
    await expect(old.page.getByText(payable.number)).toHaveCount(0);
    await expect(old.page.getByText(AMOUNT_TTC)).toHaveCount(0);
    await shot(old.page, 3, "ancien-lien-expire");
  } finally {
    await old.close();
  }

  const fresh = await openAsAnonymous(browser, newUrl);
  try {
    await expect(fresh.page.getByRole("heading", { name: "Montant à régler" })).toBeVisible();
    await expect(fresh.page.getByText(`Facture ${payable.number}`)).toBeVisible();
  } finally {
    await fresh.close();
  }
});

test("D-03 : un lien arrivé à expiration affiche « Ce lien a expiré » sans montant ni numéro", async ({ page, browser }) => {
  const data = seed();
  const { expirable } = data.invoices;
  const created = await page.request.post(`/api/invoices/${expirable.id}/pay-link`);
  expect(created.ok()).toBe(true);
  const { url } = (await created.json()) as { url: string };
  await expirePayLink(expirable.id);

  const anon = await openAsAnonymous(browser, url);
  try {
    await expect(anon.page.getByRole("heading", { name: "Ce lien a expiré" })).toBeVisible();
    await expect(anon.page.getByText(data.orgName)).toBeVisible();
    await expect(anon.page.getByText(expirable.number)).toHaveCount(0);
    await expect(anon.page.getByText(AMOUNT_TTC)).toHaveCount(0);
    await shot(anon.page, 3, "lien-expire-par-date");
  } finally {
    await anon.close();
  }
});

test("D-03 : un token inventé affiche « Lien indisponible » sans nom d'agence", async ({ browser }) => {
  const data = seed();
  const anon = await openAsAnonymous(browser, "http://localhost:5173/pay/jeton-invente-uat");
  try {
    await expect(anon.page.getByRole("heading", { name: "Lien indisponible" })).toBeVisible();
    await expect(anon.page.getByText(data.orgName)).toHaveCount(0);
    await expect(anon.page.getByRole("link", { name: data.contactEmail })).toHaveCount(0);
    await shot(anon.page, 3, "lien-indisponible");
  } finally {
    await anon.close();
  }
});
