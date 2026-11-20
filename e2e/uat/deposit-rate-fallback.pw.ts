import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { apiAs, getSettings, patchSettings, restoreSettings, type OrgSettings } from "../fixtures/composition-data";
import { seedPaidDeposit, type SeededDeposit } from "../fixtures/deposit-data";
import { storageStatePath } from "../fixtures/harness";
import { shotRef } from "../fixtures/shots";

// UAT phase 03, tests 5 et 6 (cycle 2, plans 03-24 et 03-26) : un acompte encaissé sur un budget illisible reste en
// brouillon de repli au taux par défaut de l'org. Test 5 : note « Taux de TVA à vérifier. » dans le dialogue
// d'émission, absente pour un acompte calculé sur le budget. Test 6 : « Corriger le taux » recalcule le HT depuis
// l'encaissé sans émettre ; tout autre brouillon d'acompte refuse lineVatRates (403 DEPOSIT_DRAFT_LOCKED).

const SLOW_UI_TIMEOUT_MS = 15_000;
const SCENARIO_TIMEOUT_MS = 120_000;
const HTTP_FORBIDDEN = 403;
const NORMAL_20 = { vatRegime: "NORMAL", defaultVatRate: 0.2 };
const RATE_FALLBACK_TITLE = "Taux de TVA à vérifier.";
const DEPOSIT_DIALOG_TITLE = "Émettre cette facture d'acompte ?";
const CORRECTED_TOAST = /^Taux corrigé\. Vérifiez le montant HT, puis émettez la facture\.$/;
const COMPLETE_IDENTITY = { siren: "552100554", country: "FR", street: "5 rue du Client", postalCode: "69003", city: "Lyon" };

interface InvoiceLineView {
  id: string;
  sourceType: string;
  vatRate: string;
  unitPrice: string;
}

interface InvoiceView {
  invoiceNumber: string | null;
  status: string;
  lines: InvoiceLineView[];
}

function requireInvoiceId(deposit: SeededDeposit): string {
  if (!deposit.invoiceId) throw new Error("UAT 03 tests 5-6 : aucune facture d'acompte créée par le harnais");
  return deposit.invoiceId;
}

async function invoiceView(api: APIRequestContext, invoiceId: string): Promise<InvoiceView> {
  const res = await api.get(`/api/invoices/${invoiceId}`);
  expect(res.ok(), `GET facture ${res.status()}`).toBe(true);
  return (await res.json()) as InvoiceView;
}

function depositLine(view: InvoiceView): InvoiceLineView {
  const line = view.lines.find((l) => l.sourceType === "DEPOSIT");
  if (!line) throw new Error("UAT 03 tests 5-6 : ligne DEPOSIT absente");
  return line;
}

async function completeIdentity(api: APIRequestContext, deposit: SeededDeposit): Promise<void> {
  const client = deposit.incompleteClient;
  if (!client) throw new Error("UAT 03 tests 5-6 : client incomplet absent");
  const res = await api.patch(`/api/client-orgs/${client.id}`, { data: COMPLETE_IDENTITY });
  expect(res.ok(), `PATCH client ${res.status()}`).toBe(true);
}

async function openIssueDialog(page: Page, invoiceId: string): Promise<ReturnType<Page["getByRole"]>> {
  await page.goto(`/invoices/${invoiceId}`);
  const issue = page.getByRole("button", { name: "Émettre la facture" });
  await expect(issue).toBeEnabled({ timeout: SLOW_UI_TIMEOUT_MS });
  await issue.click();
  const dialog = page.getByRole("alertdialog", { name: DEPOSIT_DIALOG_TITLE });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe.configure({ mode: "serial" });

test.describe("phase 03, tests 5 et 6 : brouillon d'acompte de repli", () => {
  test.use({ storageState: storageStatePath("owner") });
  test.setTimeout(SCENARIO_TIMEOUT_MS);

  let before: OrgSettings;
  let fallback: SeededDeposit;
  let ordinary: SeededDeposit;

  test.beforeAll(async () => {
    const owner = await apiAs("owner");
    before = await getSettings(owner);
    await patchSettings(owner, NORMAL_20);
    fallback = await seedPaidDeposit(owner, { unreadableBudget: true });
    // Acompte calculé sur le budget, gardé en brouillon par l'identité incomplète, puis identité complétée.
    ordinary = await seedPaidDeposit(owner, { incompleteIdentity: true });
    await completeIdentity(owner, ordinary);
    await owner.dispose();
  });

  test.afterAll(async () => {
    const owner = await apiAs("owner");
    await restoreSettings(owner, before);
    await owner.dispose();
  });

  test("test 5 : note « Taux de TVA à vérifier. » sur le repli, absente sur un acompte calculé sur le budget", async ({
    page,
  }) => {
    const owner = await apiAs("owner");
    const fallbackId = requireInvoiceId(fallback);
    const view = await invoiceView(owner, fallbackId);
    // Repli : jamais émis d'office, même avec une identité complète.
    expect(view.invoiceNumber).toBeNull();
    expect(Number(depositLine(view).vatRate)).toBe(0.2);

    const dialog = await openIssueDialog(page, fallbackId);
    const note = dialog.getByRole("status").filter({ hasText: RATE_FALLBACK_TITLE });
    await expect(note).toBeVisible();
    await expect(note).toContainText("la TVA de cet acompte a été calculée au taux de 20 %");
    await shotRef(page, "03-t5", "dialogue-repli-note-taux");
    await dialog.getByRole("button", { name: "Ne pas émettre" }).click();

    const ordinaryDialog = await openIssueDialog(page, requireInvoiceId(ordinary));
    await expect(ordinaryDialog.getByText(RATE_FALLBACK_TITLE)).toHaveCount(0);
    await shotRef(page, "03-t5", "dialogue-acompte-calcule-sans-note");
    await ordinaryDialog.getByRole("button", { name: "Ne pas émettre" }).click();
    await owner.dispose();
  });

  test("test 6 : « Corriger le taux » recalcule le HT sans émettre ; 403 DEPOSIT_DRAFT_LOCKED ailleurs", async ({ page }) => {
    const owner = await apiAs("owner");
    const fallbackId = requireInvoiceId(fallback);

    await page.goto(`/invoices/${fallbackId}`);
    const select = page.getByLabel("Taux de TVA de l'acompte");
    await expect(select).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    const correct = page.getByRole("button", { name: "Corriger le taux" });
    // Désactivé tant que le taux choisi est le taux actuel.
    await expect(correct).toBeDisabled();
    await shotRef(page, "03-t6", "selecteur-taux-repli");
    await select.click();
    await page.getByRole("option", { name: "10 %" }).click();
    await expect(correct).toBeEnabled();
    await correct.click();
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: CORRECTED_TOAST })).toBeVisible({
      timeout: SLOW_UI_TIMEOUT_MS,
    });
    // 60,00 € TTC encaissés à 10 % (D-23) : 54,54 € HT (TTC 59,99 €) et 54,55 € HT (TTC 60,01 €) sont à 0,01 € de
    // l'encaissé ; le serveur retient le plus bas. Détail rafraîchi, toujours un brouillon (D-05).
    await expect(page.getByRole("row", { name: /\(TVA 10 %\).*54,54\s€/ })).toBeVisible({
      timeout: SLOW_UI_TIMEOUT_MS,
    });
    await expect(correct).toBeDisabled();
    await shotRef(page, "03-t6", "taux-corrige-detail-rafraichi");
    const corrected = await invoiceView(owner, fallbackId);
    expect(corrected.invoiceNumber).toBeNull();
    expect(corrected.status).toBe("DRAFT");
    expect(Number(depositLine(corrected).vatRate)).toBe(0.1);
    expect(Number(depositLine(corrected).unitPrice)).toBe(54.54);

    // Brouillon d'acompte ordinaire : aucun sélecteur, et le serveur refuse lineVatRates.
    const ordinaryId = requireInvoiceId(ordinary);
    await page.goto(`/invoices/${ordinaryId}`);
    await expect(page.getByRole("heading", { name: "Brouillon de facture d'acompte" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByLabel("Taux de TVA de l'acompte")).toHaveCount(0);
    const line = depositLine(await invoiceView(owner, ordinaryId));
    const refused = await owner.patch(`/api/invoices/${ordinaryId}`, {
      data: { lineVatRates: [{ lineId: line.id, vatRate: 0.1 }] },
    });
    expect(refused.status()).toBe(HTTP_FORBIDDEN);
    expect(((await refused.json()) as { code: string }).code).toBe("DEPOSIT_DRAFT_LOCKED");
    expect(Number(depositLine(await invoiceView(owner, ordinaryId)).vatRate)).toBe(0.2);
    await owner.dispose();
  });
});
