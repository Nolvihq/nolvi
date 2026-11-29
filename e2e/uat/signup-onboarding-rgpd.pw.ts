import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { UAT_PASSWORD } from "../fixtures/seed";

// UAT phase 04 (ONB-01, ONB-05, ONB-06, RGPD-01, RGPD-02) : un inconnu crée son compte par le formulaire, passe
// l'assistant en trois écrans et arrive sur la checklist « Premiers pas ». Sans SMTP (harnais), l'inscription ouvre
// la session directement. Compte et organisation sont créés par le parcours lui-même : contexte vierge, sans le
// storageState du seed, et le même compte sert aux tests suivants (mode serial).

const SLOW_UI_TIMEOUT_MS = 15_000;
const SCENARIO_TIMEOUT_MS = 120_000;
const EXPORT_READY_TIMEOUT_MS = 45_000;
const ACCOUNT_NAME = "Camille Rivière";
const ORG_NAME = "Atelier Rivière UAT";
const SIGNUP_TAB = "Créer un compte";
const SIGNUP_SUBMIT = "Créer le compte";
const READY_TOAST = "Votre espace est prêt.";
const CHECKLIST_COUNT = /^[01] sur 4$/;

// Adresse unique par exécution : l'instance du harnais garde ses comptes d'un test à l'autre.
const accountEmail = `camille.${Date.now()}@atelier-uat.test`;

let context: BrowserContext;
let page: Page;

async function openFreshContext(browser: Browser): Promise<void> {
  context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  page = await context.newPage();
}

async function toast(text: string): Promise<void> {
  const item = page.locator("[data-sonner-toast]").filter({ hasText: text }).first();
  await expect(item).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
}

test.describe.serial("UAT inscription, onboarding et RGPD", () => {
  test.setTimeout(SCENARIO_TIMEOUT_MS);

  test.beforeAll(async ({ browser }) => {
    await openFreshContext(browser);
  });

  test.afterAll(async () => {
    await context.close();
  });

  test("inscription par le formulaire, assistant en 3 écrans, checklist Premiers pas", async () => {
    await page.goto("/login");
    await page.getByRole("button", { name: SIGNUP_TAB }).click();

    await page.getByLabel("Nom", { exact: true }).fill(ACCOUNT_NAME);
    await page.getByLabel("Email").fill(accountEmail);
    await page.getByLabel("Mot de passe").fill(UAT_PASSWORD);

    // Les conditions doivent être acceptées : le bouton reste inactif tant que la case n'est pas cochée.
    const submit = page.getByRole("button", { name: SIGNUP_SUBMIT });
    await expect(submit).toBeDisabled();
    await page.getByRole("checkbox", { name: /J'accepte les/ }).check();
    await expect(submit).toBeEnabled();
    await submit.click();

    // Écran 1 : nom de l'organisation (sans SMTP, la session est ouverte aussitôt, sans écran « Vérifiez votre boîte »).
    await expect(page).toHaveURL(/\/onboarding$/, { timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByRole("heading", { name: "Comment s'appelle votre organisation ?" })).toBeVisible();
    await page.getByLabel("Nom de l'organisation").fill(ORG_NAME);
    await page.getByRole("button", { name: "Enregistrer et continuer" }).click();

    // Écran 2 : informations légales, passées.
    await expect(page.getByRole("heading", { name: "Vos informations légales" })).toBeVisible();
    await page.getByRole("button", { name: "Passer cette étape" }).click();

    // Écran 3 : branding, enregistrement de fin d'assistant.
    await expect(page.getByRole("heading", { name: "Votre logo et votre couleur" })).toBeVisible();
    await page.getByRole("button", { name: "Enregistrer et terminer" }).click();
    await toast(READY_TOAST);

    // Arrivée sur / : la carte suit l'état réel de l'espace, aucune case n'est à cocher.
    await expect(page).toHaveURL(/\/$/);
    const card = page.getByRole("region", { name: "Premiers pas" });
    await expect(card).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(card.getByText(CHECKLIST_COUNT)).toBeVisible();
    await expect(card.getByRole("checkbox")).toHaveCount(0);
  });

  test("IA & quotas : désactivation, notice et bouton de génération inactif sur /deals", async () => {
    // Un deal est nécessaire : le bouton de génération est une action par ligne.
    const contact = await page.request.post("/api/contacts", { data: { name: "Contact UAT", email: "contact@client-uat.test" } });
    expect(contact.ok(), `contact ${contact.status()}`).toBe(true);
    const { id: contactId } = (await contact.json()) as { id: string };
    const deal = await page.request.post("/api/deals", { data: { title: "Deal onboarding", contactId, status: "LEAD" } });
    expect(deal.ok(), `deal ${deal.status()}`).toBe(true);

    await page.goto("/settings/ai");
    await expect(page.getByRole("heading", { name: "IA & quotas" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    const aiSwitch = page.getByRole("switch", { name: "Activer l'IA pour mon organisation" });
    await expect(aiSwitch).toBeEnabled();
    await expect(aiSwitch).toBeChecked();
    await aiSwitch.click();
    await toast("IA désactivée pour votre organisation.");
    await expect(aiSwitch).not.toBeChecked();

    await page.goto("/deals");
    await expect(page.getByText("IA désactivée pour votre org.").first()).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByRole("button", { name: "Nouvelle proposition depuis un brief" })).toBeDisabled();
  });

  test("export RGPD prêt sans rechargement, téléchargement du ZIP, suppression de l'organisation", async () => {
    await page.goto("/settings/data");
    await page.getByRole("button", { name: "Demander un export" }).click();

    // Le badge passe à Prêt sans rechargement de la page (la liste est relue par l'application).
    const exportCard = page.locator("section").filter({ has: page.getByRole("heading", { name: "Export de vos données" }) });
    await expect(exportCard.getByText("Prêt", { exact: true })).toBeVisible({ timeout: EXPORT_READY_TIMEOUT_MS });

    const downloadPromise = page.waitForEvent("download");
    await exportCard.getByRole("link", { name: /^Télécharger l'export demandé le/ }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.zip$/);
    // path() attend la fin du transfert : le serveur n'inscrit « téléchargé » qu'à ce moment.
    expect(await download.path()).toBeTruthy();

    // Le serveur inscrit « téléchargé » à la fin du transfert : on attend la preuve côté API avant d'ouvrir le dialogue,
    // qui ne relit la liste qu'à son ouverture.
    await expect
      .poll(async () => ((await (await page.request.get("/api/orgs/me/exports")).json()) as { deletionExportReady: boolean }).deletionExportReady, {
        timeout: SLOW_UI_TIMEOUT_MS,
      })
      .toBe(true);

    await page.getByRole("button", { name: "Supprimer l'organisation…" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: `Supprimer ${ORG_NAME} ?` })).toBeVisible();
    // Le dialogue relit les exports à l'ouverture ; « Actualiser l'état » reste le recours si le transfert finit après.
    await expect(dialog.getByText(/^Export téléchargé/)).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });

    const confirm = dialog.getByRole("button", { name: "Supprimer définitivement" });
    await expect(confirm).toBeDisabled();
    await dialog.getByRole("checkbox", { name: "Je conserve mes factures moi-même." }).check();
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel("Votre mot de passe").fill(UAT_PASSWORD);
    await dialog.getByLabel(/^Tapez le nom de l'organisation/).fill(ORG_NAME);
    await expect(confirm).toBeEnabled();
    await confirm.click();

    await expect(page).toHaveURL(/\/login\?deleted=1$/, { timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByText("Votre organisation et votre compte ont été supprimés.")).toBeVisible();

    // L'ancien compte ne se connecte plus.
    await page.getByLabel("Email").fill(accountEmail);
    await page.getByLabel("Mot de passe").fill(UAT_PASSWORD);
    await page.getByRole("button", { name: "Se connecter" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Email ou mot de passe incorrect." })).toBeVisible({
      timeout: SLOW_UI_TIMEOUT_MS,
    });
  });
});
