import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { apiAs, createDraft, getSettings, patchSettings, restoreSettings, type OrgSettings } from "../fixtures/composition-data";
import { seedPaidDeposit, type SeededDeposit } from "../fixtures/deposit-data";
import { storageStatePath } from "../fixtures/harness";
import { shotRef } from "../fixtures/shots";

// UAT phase 03, test 4 (cycle 2) : états de 03-UI-SPEC encore en « backstop » : chargement, erreur réseau réelle,
// texte long et clavier, sur la composition (section Acomptes à déduire), le détail d'un acompte, le bandeau et le
// refus CR-01 du dialogue d'émission. Le lecteur d'écran reste un contrôle humain. Captures : e2e/artifacts/uat/03-s*.

const SLOW_UI_TIMEOUT_MS = 15_000;
// TanStack Query refait une tentative (retry: 1) avant d'afficher l'erreur.
const ERROR_UI_TIMEOUT_MS = 20_000;
const SCENARIO_TIMEOUT_MS = 120_000;
const MAX_TAB_PRESSES = 40;
const NORMAL_20 = { vatRegime: "NORMAL", defaultVatRate: 0.2 };
const DEPOSITS_URL = "**/api/invoices/available-deposits**";
const DEPOSITS_LOAD_ERROR = "Impossible de charger les acomptes du projet.";
const DEPOSITS_NOT_LOADED = "Le brouillon ne peut pas être créé tant que les acomptes ne sont pas chargés.";
// Tailwind v4 : red-600 est rendu en oklch.
const RED_600 = "oklch(0.577 0.245 27.325)";
const BANNER_TITLE = /factures? d'acompte attend(ent)? d'être émises?\./;
// Libellés longs : un titre de projet v1.1 va jusqu'à environ 110 caractères (03-UI-SPEC, long-text).
const LONG_PROJECT_TITLE =
  "Refonte complète du site institutionnel et de l'espace client avec migration des contenus historiques 2019-2026";
const LONG_CLIENT_NAME = "Société Coopérative d'Intérêt Collectif des Producteurs Indépendants de la Vallée du Rhône";

function requireInvoiceId(deposit: SeededDeposit): string {
  if (!deposit.invoiceId) throw new Error("UAT 03 test 4 : aucune facture d'acompte créée par le harnais");
  return deposit.invoiceId;
}

function invoiceUrl(invoiceId: string): RegExp {
  return new RegExp(`/api/invoices/${invoiceId}$`);
}

async function expectNoHorizontalOverflow(block: Locator, name: string): Promise<void> {
  const { scrollWidth, clientWidth } = await block.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
  expect(scrollWidth, `${name} déborde horizontalement`).toBeLessThanOrEqual(clientWidth);
}

async function expectPageWithoutOverflow(page: Page, name: string): Promise<void> {
  // MobileGate garde AppShell et MobileNotice montés tous deux : seul le `main` visible compte.
  await expectNoHorizontalOverflow(page.locator("main:visible"), name);
}

/** Tabule jusqu'à l'élément visé : échoue s'il n'est pas atteignable au clavier. */
async function tabTo(page: Page, target: Locator, name: string): Promise<void> {
  for (let press = 0; press < MAX_TAB_PRESSES; press += 1) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`${name} non atteint après ${MAX_TAB_PRESSES} tabulations`);
}

/** Retient une requête GET jusqu'à `release()`, pour photographier l'état de chargement. */
function holdGet(): { handler: (route: Route) => Promise<void>; release: () => void } {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolveHeld) => {
    release = resolveHeld;
  });
  return {
    handler: async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      await held;
      await route.continue();
    },
    release: () => release(),
  };
}

async function abortGet(route: Route): Promise<void> {
  if (route.request().method() !== "GET") {
    await route.continue();
    return;
  }
  await route.abort("internetdisconnected");
}

test.describe.configure({ mode: "serial" });

test.describe("phase 03, test 4 : états chargement, erreur, texte long, clavier", () => {
  test.use({ storageState: storageStatePath("owner") });
  test.setTimeout(SCENARIO_TIMEOUT_MS);

  let before: OrgSettings;
  let deposit: SeededDeposit;

  test.beforeAll(async () => {
    const owner = await apiAs("owner");
    before = await getSettings(owner);
    await patchSettings(owner, NORMAL_20);
    deposit = await seedPaidDeposit(owner);
    await owner.dispose();
  });

  test.afterAll(async () => {
    const owner = await apiAs("owner");
    await restoreSettings(owner, before);
    await owner.dispose();
  });

  test("s1 chargement : squelette des acomptes, création bloquée ; squelette du détail d'acompte", async ({ page }) => {
    const deposits = holdGet();
    await page.route(DEPOSITS_URL, deposits.handler);
    await page.goto(`/invoices/new?projectId=${deposit.project.id}`);
    await expect(page.locator(".animate-pulse").first()).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByRole("button", { name: "Créer le brouillon" })).toBeDisabled();
    await shotRef(page, "03-s1", "composition-chargement");
    deposits.release();
    await expect(page.getByRole("heading", { name: "Acomptes à déduire" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await page.unroute(DEPOSITS_URL);

    const invoiceId = requireInvoiceId(deposit);
    const detail = holdGet();
    await page.route(invoiceUrl(invoiceId), detail.handler);
    await page.goto(`/invoices/${invoiceId}`);
    await expect(page.locator(".animate-pulse").first()).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await shotRef(page, "03-s1", "detail-acompte-chargement");
    detail.release();
    await expect(page.getByRole("heading", { name: /^Facture d'acompte FA-/ })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await page.unroute(invoiceUrl(invoiceId));
  });

  test("s2 erreur réseau : acomptes non chargés (fail-closed puis Réessayer), détail et liste sans plantage", async ({ page }) => {
    await page.route(DEPOSITS_URL, abortGet);
    await page.goto(`/invoices/new?projectId=${deposit.project.id}`);
    await expect(page.getByText(DEPOSITS_LOAD_ERROR)).toBeVisible({ timeout: ERROR_UI_TIMEOUT_MS });
    // 03-UI-SPEC : le texte d'erreur de chargement est en red-600, comme PageError.
    await expect(page.getByText(DEPOSITS_LOAD_ERROR)).toHaveCSS("color", RED_600);
    await expect(page.getByRole("alert").filter({ hasText: DEPOSITS_NOT_LOADED })).toBeVisible();
    await expect(page.getByRole("button", { name: "Créer le brouillon" })).toBeDisabled();
    await shotRef(page, "03-s2", "composition-erreur-acomptes");
    await page.unroute(DEPOSITS_URL);
    await page.getByRole("button", { name: "Réessayer" }).click();
    await expect(page.getByRole("heading", { name: "Acomptes à déduire" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByText(DEPOSITS_NOT_LOADED)).toHaveCount(0);

    const invoiceId = requireInvoiceId(deposit);
    await page.route(invoiceUrl(invoiceId), abortGet);
    await page.goto(`/invoices/${invoiceId}`);
    await expect(page.getByText(/Impossible de charger/).first()).toBeVisible({
      timeout: ERROR_UI_TIMEOUT_MS,
    });
    await expect(page.getByRole("button", { name: "Réessayer" })).toBeVisible();
    await shotRef(page, "03-s2", "detail-acompte-erreur");
    await page.unroute(invoiceUrl(invoiceId));
    await page.getByRole("button", { name: "Réessayer" }).click();
    await expect(page.getByRole("heading", { name: /^Facture d'acompte FA-/ })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });

    // Liste en erreur : le bandeau d'acompte est une aide, il disparaît sans bloquer la page (03-UI-SPEC).
    await page.route("**/api/invoices?**", abortGet);
    await page.route("**/api/invoices", abortGet);
    await page.goto("/invoices");
    await expect(page.getByText(/Impossible de charger/).first()).toBeVisible({ timeout: ERROR_UI_TIMEOUT_MS });
    await expect(page.getByRole("status").filter({ hasText: BANNER_TITLE })).toHaveCount(0);
    await shotRef(page, "03-s2", "liste-erreur-sans-bandeau");
    await page.unrouteAll();
  });

  test("s3 texte long : titre de projet et client longs dans le bandeau, le brouillon verrouillé et la composition", async ({
    page,
  }) => {
    const owner = await apiAs("owner");
    const long = await seedPaidDeposit(owner, { title: LONG_PROJECT_TITLE, incompleteIdentity: true });
    const draftId = requireInvoiceId(long);
    const client = long.incompleteClient;
    if (!client) throw new Error("UAT 03 test 4 : client incomplet absent");
    const renamed = await owner.patch(`/api/client-orgs/${client.id}`, { data: { name: LONG_CLIENT_NAME } });
    expect(renamed.ok(), `PATCH client ${renamed.status()}`).toBe(true);

    await page.goto("/invoices");
    const banner = page.getByRole("status").filter({ hasText: BANNER_TITLE });
    await expect(banner).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expectNoHorizontalOverflow(banner, "bandeau d'acompte");
    await expectPageWithoutOverflow(page, "liste des factures");
    await shotRef(page, "03-s3", "liste-bandeau-texte-long");

    await page.goto(`/invoices/${draftId}`);
    await expect(page.getByRole("heading", { name: "Brouillon de facture d'acompte" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expectPageWithoutOverflow(page, "brouillon d'acompte verrouillé");
    await shotRef(page, "03-s3", "brouillon-verrouille-texte-long");

    // Identité complétée et acompte émis : il devient sélectionnable dans la composition du solde.
    const patched = await owner.patch(`/api/client-orgs/${client.id}`, {
      data: { siren: "552100554", country: "FR", street: "5 rue du Client", postalCode: "69003", city: "Lyon" },
    });
    expect(patched.ok(), `PATCH client ${patched.status()}`).toBe(true);
    const issued = await owner.post(`/api/invoices/${draftId}/issue`);
    expect(issued.ok(), `émission acompte ${issued.status()}`).toBe(true);

    await page.goto(`/invoices/new?projectId=${long.project.id}`);
    const heading = page.getByRole("heading", { name: "Acomptes à déduire" });
    await expect(heading).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    const section = page.locator("section").filter({ has: heading });
    await expectNoHorizontalOverflow(section, "section Acomptes à déduire");
    await expect(section.getByText(/Reste/).first()).toBeVisible();
    await shotRef(page, "03-s3", "composition-texte-long");
    await owner.dispose();
  });

  test("s4 clavier : case d'acompte cochée au clavier, refus CR-01 traité au clavier jusqu'à la déduction", async ({ page }) => {
    const owner = await apiAs("owner");
    const keyboard = await seedPaidDeposit(owner);
    const depositNumber = await (async () => {
      const res = await owner.get(`/api/invoices/${requireInvoiceId(keyboard)}`);
      return ((await res.json()) as { invoiceNumber: string }).invoiceNumber;
    })();

    await page.goto(`/invoices/new?projectId=${keyboard.project.id}`);
    await expect(page.getByRole("heading", { name: "Acomptes à déduire" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    const depositBox = page.getByRole("checkbox", { name: `Déduire l'acompte ${depositNumber}` });
    await page.locator("body").click({ position: { x: 1, y: 1 } });
    await tabTo(page, depositBox, "case de l'acompte");
    const wasChecked = await depositBox.isChecked();
    await page.keyboard.press("Space");
    await expect(depositBox).toBeChecked({ checked: !wasChecked });
    await shotRef(page, "03-s4", "composition-case-clavier");

    // Solde créé sans reprise : l'émission est refusée (CR-01), le bloc se traite au clavier.
    const balance = await createDraft(owner, { projectId: keyboard.project.id, budgetLines: true });
    await page.goto(`/invoices/${balance.id}`);
    const issueButton = page.getByRole("button", { name: "Émettre la facture" });
    await expect(issueButton).toBeEnabled({ timeout: SLOW_UI_TIMEOUT_MS });
    await issueButton.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("alertdialog", { name: "Émettre cette facture ?" });
    await expect(dialog).toBeVisible();
    const confirm = dialog.getByRole("button", { name: "Émettre la facture" });
    await tabTo(page, confirm, "confirmation d'émission");
    await page.keyboard.press("Enter");
    const deduct = dialog.getByRole("alert").getByRole("button", { name: "Déduire de cette facture" });
    await expect(deduct).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await tabTo(page, deduct, "bouton Déduire de cette facture");
    await shotRef(page, "03-s4", "refus-cr01-focus-deduire");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("row", { name: new RegExp(`Reprise acompte ${depositNumber}`) })).toBeVisible({
      timeout: SLOW_UI_TIMEOUT_MS,
    });
    await expect(dialog).toHaveCount(0);
    await shotRef(page, "03-s4", "reprise-ajoutee-au-clavier");
    await owner.dispose();
  });
});
