import { expect, test, type Page } from "@playwright/test";
import {
  addApprovedTime,
  apiAs,
  availableDepositRefs,
  createCreditNote,
  createDraft,
  createProject,
  getSettings,
  issueInvoice,
  patchSettings,
  restoreSettings,
  uniqueTitle,
  type OrgSettings,
  type ProjectRef,
} from "../fixtures/composition-data";
import { storageStatePath } from "../fixtures/harness";
import { shotRef } from "../fixtures/shots";

// UAT v1.2 07 #4 (composition : budget déjà facturé, saisies à 0 €, TVA des lignes libres à 10 %) et 07 #5 (marquer
// payée hors Stripe, TVA par ligne sur brouillon, lignes « Reprise acompte versé »). L'org du seed est basculée en régime
// normal à 10 % par scénario et restaurée ensuite : les specs suivantes retrouvent l'état du seed.

const SLOW_UI_TIMEOUT_MS = 15_000;
const SETTINGS_DELAY_MS = 2_500;
const TIME_ENTRIES = [
  { date: "2026-03-09", minutes: 120, description: "Atelier de cadrage" },
  { date: "2026-03-10", minutes: 90, description: "Maquettes" },
];
const DEPOSIT_CENTS = 12_000;
const NORMAL_10 = { vatRegime: "NORMAL", defaultVatRate: 0.1 };

let before: OrgSettings;

async function toastText(page: Page, pattern: RegExp): Promise<string> {
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: pattern }).first();
  await expect(toast).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
  return (await toast.textContent()) ?? "";
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  const owner = await apiAs("owner");
  before = await getSettings(owner);
  await patchSettings(owner, NORMAL_10);
  await owner.dispose();
});

test.afterAll(async () => {
  const owner = await apiAs("owner");
  await restoreSettings(owner, before);
  await owner.dispose();
});

test.describe("07 #4 : composition", () => {
  test.use({ storageState: storageStatePath("owner") });

  test("07-4 : budget déjà facturé verrouillé, saisies à 0 €, TVA des lignes libres à 10 %, budget libéré par l'avoir", async ({
    page,
  }) => {
    const owner = await apiAs("owner");
    const billed: ProjectRef = await createProject(owner, { title: uniqueTitle("Budget facturé"), budgetUnitPrice: 100, hourlyRate: "80.00" });
    const zero: ProjectRef = await createProject(owner, { title: uniqueTitle("Saisies à zéro"), budgetUnitPrice: 100 });
    await addApprovedTime(owner, zero.id, TIME_ENTRIES);
    const billedDraft = await createDraft(owner, { projectId: billed.id, budgetLines: true });

    // Budget déjà porté par un brouillon : case verrouillée, lien vers le brouillon, pas de double facturation.
    await page.goto(`/invoices/new?projectId=${billed.id}`);
    const budgetBox = page.getByRole("checkbox", { name: "Inclure les lignes du budget" });
    await expect(budgetBox).toBeDisabled();
    await expect(page.getByText("Le budget de ce projet est déjà facturé.")).toBeVisible();
    await expect(page.getByText("Supprimez ce brouillon pour facturer le budget autrement.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Voir le brouillon" })).toHaveAttribute("href", `/invoices/${billedDraft.id}`);
    await shotRef(page, "07-4", "budget-deja-facture");

    // Saisies à 0 € : avertissement taux horaire non défini, lien réservé à l'owner vers le projet.
    await page.goto(`/invoices/new?projectId=${zero.id}`);
    await expect(page.getByText("2 saisies sélectionnées à 0 € : taux horaire non défini.")).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByRole("link", { name: "Définir le taux dans le projet" })).toHaveAttribute("href", `/projects/${zero.id}`);
    await expect(page.getByRole("img", { name: "Taux horaire non défini" })).toHaveCount(2);
    await shotRef(page, "07-4", "saisies-a-zero");

    // Ligne libre vierge à 10 % pour une org à 10 % ; montants HT / TVA / TTC après émission.
    await page.getByRole("button", { name: "Ajouter une ligne libre" }).click();
    const vat = page.locator('[id^="free-vat-"]');
    await expect(vat).toHaveText("10 %");
    await page.getByLabel("Description", { exact: true }).fill("Frais de déplacement");
    await page.getByLabel("Prix unitaire HT").fill("45");
    await expect(page.getByText(/HT estimé 45,00\s€/)).toBeVisible();
    await shotRef(page, "07-4", "ligne-libre-10");
    await page.getByRole("button", { name: "Créer le brouillon" }).click();
    await expect(page).toHaveURL(/\/invoices\/[0-9a-f-]{36}$/);
    await toastText(page, /Brouillon créé\./);
    await page.getByRole("button", { name: "Émettre la facture" }).click();
    await page.getByRole("alertdialog", { name: "Émettre cette facture ?" }).getByRole("button", { name: "Émettre la facture" }).click();
    await toastText(page, /^Facture FA-\d{4}-\d{4} émise\.$/);
    await expect(page.locator("dd", { hasText: /45,00\s€/ }).first()).toBeVisible();
    await expect(page.locator("dd", { hasText: /4,50\s€/ })).toBeVisible();
    await expect(page.locator("dd", { hasText: /49,50\s€/ })).toBeVisible();
    await shotRef(page, "07-4", "facture-emise-10");

    // Hors régime normal : ligne libre à 0 % et sélecteur verrouillé (FRANCHISE puis INTRACOM).
    for (const regime of ["FRANCHISE", "INTRACOM"]) {
      await patchSettings(owner, { vatRegime: regime });
      await page.goto(`/invoices/new?projectId=${zero.id}`);
      await page.getByRole("button", { name: "Ajouter une ligne libre" }).click();
      await expect(page.locator('[id^="free-vat-"]')).toHaveText("0 %");
      await expect(page.locator('[id^="free-vat-"]')).toBeDisabled();
      await shotRef(page, "07-4", `ligne-libre-${regime.toLowerCase()}`);
    }
    await patchSettings(owner, NORMAL_10);

    // Arrivée tardive de l'identité légale : la ligne ajoutée avant la réponse suit ensuite le taux de l'org.
    await page.route("**/api/orgs/me/settings", async (route) => {
      await new Promise((done) => setTimeout(done, SETTINGS_DELAY_MS));
      await route.continue();
    });
    await page.goto(`/invoices/new?projectId=${zero.id}`);
    await page.getByRole("button", { name: "Ajouter une ligne libre" }).click();
    await expect(page.locator('[id^="free-vat-"]')).toHaveText("10 %", { timeout: SLOW_UI_TIMEOUT_MS });
    await page.unroute("**/api/orgs/me/settings");
    await shotRef(page, "07-4", "identite-tardive");

    // Budget libéré par un avoir : la case redevient cochable.
    await issueInvoice(owner, billedDraft.id);
    await createCreditNote(owner, billedDraft.id);
    await page.goto(`/invoices/new?projectId=${billed.id}`);
    await expect(budgetBox).toBeEnabled({ timeout: SLOW_UI_TIMEOUT_MS });
    await budgetBox.check();
    await expect(budgetBox).toBeChecked();
    await shotRef(page, "07-4", "budget-libere-par-avoir");
    await owner.dispose();
  });
});

test.describe("07 #5 : détail facture", () => {
  test.use({ storageState: storageStatePath("owner") });

  test("07-5 : TVA par ligne sur brouillon, lignes « Reprise acompte versé », verrouillage hors régime normal", async ({ page }) => {
    const owner = await apiAs("owner");
    const project = await createProject(owner, {
      title: uniqueTitle("Acompte versé"),
      budgetUnitPrice: 1000,
      hourlyRate: "80.00",
      deposits: [{ kind: "DEPOSIT", amountCents: DEPOSIT_CENTS }],
    });
    const timeIds = await addApprovedTime(owner, project.id, TIME_ENTRIES);
    // Reprise explicite (D-09) : l'acompte v1.1 sans facture est repris par sa référence de paiement.
    const depositRefs = await availableDepositRefs(owner, project.id);
    expect(depositRefs).toHaveLength(1);
    const draft = await createDraft(owner, { projectId: project.id, budgetLines: true, timeEntryIds: timeIds, depositRefs });

    await page.goto(`/invoices/${draft.id}`);
    await expect(page.getByRole("heading", { name: "Modifier le brouillon" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    const deduction = page.getByRole("row", { name: /Reprise acompte versé le \d{2}\/\d{2}\/\d{4}/ });
    await expect(deduction).toBeVisible();
    await expect(deduction.getByText("Acompte déduit")).toBeVisible();
    // Reprise recalculée par le serveur (texte, pas de sélecteur) ; budget et lignes de temps éditables.
    await expect(deduction.getByRole("combobox")).toHaveCount(0);
    await expect(page.getByRole("row", { name: /Conception/ }).getByRole("combobox")).toBeEnabled();
    await expect(page.getByText("Les acomptes déduits sont recalculés à chaque modification du brouillon.")).toBeVisible();
    const timeVat = page.getByRole("combobox", { name: "TVA de la ligne « Atelier de cadrage »" });
    await expect(timeVat).toBeEnabled();
    await shotRef(page, "07-5", "brouillon-acompte");

    await timeVat.click();
    await page.getByRole("option", { name: "5,5 %" }).click();
    await page.getByRole("button", { name: "Enregistrer les modifications" }).click();
    await toastText(page, /Brouillon enregistré\./);
    await expect(timeVat).toHaveText("5,5 %");
    await shotRef(page, "07-5", "tva-ligne-enregistree");

    // Hors régime normal : sélecteurs verrouillés à 0 %, un brouillon se réenregistre sans erreur 400.
    await patchSettings(owner, { vatRegime: "FRANCHISE" });
    await page.goto(`/invoices/${draft.id}`);
    const lockedVat = page.getByRole("combobox", { name: "TVA de la ligne « Atelier de cadrage »" });
    await expect(lockedVat).toBeDisabled({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByText("Le régime de TVA de l'organisation impose un taux de 0 %.")).toBeVisible();
    await page.locator("#draft-due-date").fill("2035-02-01");
    await page.getByRole("button", { name: "Enregistrer les modifications" }).click();
    await toastText(page, /Brouillon enregistré\./);
    await shotRef(page, "07-5", "franchise-verrouille");
    await patchSettings(owner, NORMAL_10);
    await owner.dispose();
  });

  test("07-5 : marquer payée hors Stripe (owner), irréversible ; refusé au member", async ({ page, browser }) => {
    const owner = await apiAs("owner");
    const payable = await issueInvoice(
      owner,
      (await createDraft(owner, { freeLines: [{ description: "Prestation hors Stripe", quantity: "1", unitPrice: "200", vatRate: 0.2 }] })).id,
    );
    const memberOnly = await issueInvoice(
      owner,
      (await createDraft(owner, { freeLines: [{ description: "Prestation member", quantity: "1", unitPrice: "100", vatRate: 0.2 }] })).id,
    );

    // Member : bouton visible mais désactivé (réservé au propriétaire).
    const memberContext = await browser.newContext({ storageState: storageStatePath("member") });
    const memberPage = await memberContext.newPage();
    await memberPage.goto(`/invoices/${memberOnly.id}`);
    await expect(memberPage.getByRole("button", { name: "Marquer comme payée" })).toBeDisabled({ timeout: SLOW_UI_TIMEOUT_MS });
    await shotRef(memberPage, "07-5", "member-marquer-payee-desactive");
    await memberContext.close();

    // Owner : dialogue avec date et moyen, irréversible, confirmation par toast, plus d'action de paiement.
    await page.goto(`/invoices/${payable.id}`);
    await page.getByRole("button", { name: "Marquer comme payée" }).click();
    const dialog = page.getByRole("alertdialog", { name: `Marquer ${payable.number} comme payée ?` });
    await expect(dialog.getByText("Cette action est irréversible")).toBeVisible();
    await expect(dialog.getByLabel("Date de paiement")).not.toHaveValue("");
    const confirm = dialog.getByRole("button", { name: "Marquer comme payée", exact: true });
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel("Moyen de paiement").click();
    await page.getByRole("option", { name: "Virement" }).click();
    await shotRef(page, "07-5", "dialogue-marquer-payee");
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await toastText(page, new RegExp(`^Facture ${payable.number} marquée comme payée\\.$`));
    await expect(page.getByText("Payée", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Marquer comme payée" })).toHaveCount(0);
    await shotRef(page, "07-5", "facture-payee");
  });
});
