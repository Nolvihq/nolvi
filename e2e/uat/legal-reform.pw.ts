import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import {
  apiAs,
  createDraft,
  createClientOrg,
  getSettings,
  issueInvoice,
  patchSettings,
  restoreSettings,
  uniqueTitle,
  type InvoiceRef,
  type OrgSettings,
} from "../fixtures/composition-data";
import { storageStatePath } from "../fixtures/harness";
import { shotRef } from "../fixtures/shots";

// UAT phase 02 v1.3 (LEGAL-03, LEGAL-04, D-06, D-13, D-14) : catégorie d'opération et livraison au brouillon,
// checklist d'émission étendue au SIRET du client public, catégorie héritée par l'avoir, refus légal puis création
// de l'avoir en un clic, PDF de facture. Réglages relevés en beforeAll et restaurés en afterAll (org partagée).
// Les PDF produits sont déposés dans e2e/artifacts/uat/ (gitignoré) pour la relecture humaine des libellés légaux.

const SLOW_UI_TIMEOUT_MS = 15_000;
const SCENARIO_TIMEOUT_MS = 120_000;
const MIN_PDF_BYTES = 1_000;
const PDF_MAGIC = "%PDF";
const PUBLIC_CLIENT_SIREN = "552100554";
const PUBLIC_CLIENT_SIRET = "73282932000009";
const CHECKLIST_PUBLIC_SIRET = "SIRET du client (14 chiffres, entité publique)";
const CREDIT_NOTE_REFUSED = "Identité légale incomplète : l'avoir ne peut pas être créé.";
const DELIVERY_ADDRESS_ERROR = "Complétez la rue, le code postal et la ville, ou videz l'adresse.";
const ARTIFACT_DIR = resolve(__dirname, "../artifacts/uat");

const LIVRAISON_BIENS = "Livraison de biens";
const PRESTATION_SERVICES = "Prestation de services";
const DELIVERY = { street: "8 quai des Livraisons", postalCode: "33000", city: "Bordeaux", country: "FR" };

async function toastText(page: Page, pattern: RegExp): Promise<string> {
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: pattern }).first();
  await expect(toast).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
  return (await toast.textContent()) ?? "";
}

interface LegalClientInput {
  siren: string;
  isPublicEntity: boolean;
}

/** Client français à l'adresse complète ; le SIREN et l'entité publique sont owner-only (PATCH par l'owner). */
async function createLegalClient(owner: APIRequestContext, input: LegalClientInput): Promise<{ id: string; name: string }> {
  const client = await createClientOrg(owner, uniqueTitle("Client réforme"));
  const res = await owner.patch(`/api/client-orgs/${client.id}`, {
    data: {
      siren: input.siren,
      country: "FR",
      street: "5 rue du Client",
      postalCode: "69003",
      city: "Lyon",
      isPublicEntity: input.isPublicEntity,
    },
  });
  expect(res.ok(), `PATCH client ${res.status()}`).toBe(true);
  return client;
}

async function draftFor(owner: APIRequestContext, clientOrgId: string, description: string): Promise<InvoiceRef> {
  return createDraft(owner, {
    clientOrgId,
    freeLines: [{ description, quantity: "1", unitPrice: "100", vatRate: 0.2 }],
  });
}

async function savePdf(owner: APIRequestContext, invoiceId: string, name: string): Promise<void> {
  const res = await owner.get(`/api/invoices/${invoiceId}/pdf`);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("application/pdf");
  const body = await res.body();
  expect(body.length).toBeGreaterThan(MIN_PDF_BYTES);
  expect(body.subarray(0, PDF_MAGIC.length).toString("latin1")).toBe(PDF_MAGIC);
  mkdirSync(ARTIFACT_DIR, { recursive: true });
  writeFileSync(resolve(ARTIFACT_DIR, `legal-reform-${name}.pdf`), body);
}

async function pickCategory(page: Page, label: string): Promise<void> {
  await page.locator("#invoice-operation-category").click();
  await page.getByRole("option", { name: label, exact: true }).click();
}

async function saveDraft(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Enregistrer les modifications" }).click();
  await toastText(page, /Brouillon enregistré\./);
}

async function issueFromUi(page: Page): Promise<string> {
  await page.getByRole("button", { name: "Émettre la facture" }).click();
  await page
    .getByRole("alertdialog", { name: "Émettre cette facture ?" })
    .getByRole("button", { name: "Émettre la facture" })
    .click();
  const issued = await toastText(page, /^Facture FA-\d{4}-\d{4} émise\.$/);
  return issued.match(/FA-\d{4}-\d{4}/)?.[0] ?? "";
}

test.describe.configure({ mode: "serial" });

test.describe("phase 02 : parcours facture de la réforme", () => {
  test.use({ storageState: storageStatePath("owner") });
  let before: OrgSettings;
  // Facture émise au scénario LEGAL-04, réutilisée par l'avoir hérité (D-06) et le PDF (D-13).
  let issuedInvoice: { id: string; number: string };

  test.beforeAll(async () => {
    const owner = await apiAs("owner");
    before = await getSettings(owner);
    await patchSettings(owner, { vatRegime: "NORMAL", defaultVatRate: 0.2 });
    await patchSettings(owner, { vatOnDebits: true, defaultOperationCategory: "SERVICES" });
    await owner.dispose();
  });

  test.afterAll(async () => {
    const owner = await apiAs("owner");
    await restoreSettings(owner, before);
    await owner.dispose();
  });

  test("LEGAL-03 : catégorie par défaut, adresse de livraison affichée, effacée en repassant en services", async ({
    page,
  }) => {
    const owner = await apiAs("owner");
    await patchSettings(owner, { defaultOperationCategory: "GOODS" });
    const draft = await createDraft(owner, {
      freeLines: [{ description: "Livraison catégorie par défaut", quantity: "1", unitPrice: "100", vatRate: 0.2 }],
    });

    await page.goto(`/invoices/${draft.id}`);
    await expect(page.locator("#invoice-operation-category")).toHaveText(LIVRAISON_BIENS, { timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByText("Adresse de livraison", { exact: true })).toBeVisible();
    await shotRef(page, "02-LEGAL-03", "categorie-par-defaut-livraison");

    await page.locator("#delivery-street").fill(DELIVERY.street);
    await page.locator("#delivery-postal-code").fill(DELIVERY.postalCode);
    await page.locator("#delivery-city").fill(DELIVERY.city);
    await saveDraft(page);
    await page.reload();
    await expect(page.locator("#delivery-street")).toHaveValue(DELIVERY.street, { timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.locator("#delivery-postal-code")).toHaveValue(DELIVERY.postalCode);
    await expect(page.locator("#delivery-city")).toHaveValue(DELIVERY.city);

    // Services : section masquée, adresse effacée côté serveur ; retour en biens, champs vides.
    await pickCategory(page, PRESTATION_SERVICES);
    await expect(page.getByText("Adresse de livraison", { exact: true })).toHaveCount(0);
    await saveDraft(page);
    await page.reload();
    await expect(page.locator("#invoice-operation-category")).toHaveText(PRESTATION_SERVICES, {
      timeout: SLOW_UI_TIMEOUT_MS,
    });
    await pickCategory(page, LIVRAISON_BIENS);
    await expect(page.locator("#delivery-street")).toHaveValue("");
    await expect(page.locator("#delivery-postal-code")).toHaveValue("");
    await expect(page.locator("#delivery-city")).toHaveValue("");
    const stored = (await (await owner.get(`/api/invoices/${draft.id}`)).json()) as { deliveryAddress: unknown };
    expect(stored.deliveryAddress).toBeNull();
    await owner.dispose();
  });

  test("LEGAL-03 : adresse de livraison tout-ou-rien, rue seule refusée", async ({ page }) => {
    const owner = await apiAs("owner");
    await patchSettings(owner, { defaultOperationCategory: "GOODS" });
    const draft = await createDraft(owner, {
      freeLines: [{ description: "Livraison adresse partielle", quantity: "1", unitPrice: "100", vatRate: 0.2 }],
    });
    await page.goto(`/invoices/${draft.id}`);
    await expect(page.locator("#delivery-street")).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await page.locator("#delivery-street").fill(DELIVERY.street);
    await page.getByRole("button", { name: "Enregistrer les modifications" }).click();
    await expect(page.locator("#delivery-address-error")).toHaveText(DELIVERY_ADDRESS_ERROR);
    await shotRef(page, "02-LEGAL-03", "livraison-tout-ou-rien");
    const stored = (await (await owner.get(`/api/invoices/${draft.id}`)).json()) as { deliveryAddress: unknown };
    expect(stored.deliveryAddress).toBeNull();
    await owner.dispose();
  });

  test("LEGAL-04 : client public sans SIRET 14 bloque l'émission, corrigé via la checklist puis émis", async ({ page }) => {
    test.setTimeout(SCENARIO_TIMEOUT_MS);
    const owner = await apiAs("owner");
    await patchSettings(owner, { defaultOperationCategory: "SERVICES" });
    const client = await createLegalClient(owner, { siren: PUBLIC_CLIENT_SIREN, isPublicEntity: true });
    const draft = await draftFor(owner, client.id, "Prestation client public");

    await page.goto(`/invoices/${draft.id}`);
    const issueButton = page.getByRole("button", { name: "Émettre la facture" });
    await expect(issueButton).toBeDisabled({ timeout: SLOW_UI_TIMEOUT_MS });
    const checklist = page.getByRole("region", { name: "Avant d'émettre" });
    await expect(checklist.getByText(CHECKLIST_PUBLIC_SIRET)).toBeVisible();
    await shotRef(page, "02-LEGAL-04", "checklist-siret-client-public");

    await checklist.getByRole("button", { name: "Modifier le client" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Modifier l'organisation" });
    await dialog.getByLabel("SIREN / SIRET").fill(PUBLIC_CLIENT_SIRET);
    await dialog.getByRole("button", { name: "Enregistrer l'organisation" }).click();
    await toastText(page, /Organisation mise à jour\./);
    await expect(page.getByText(CHECKLIST_PUBLIC_SIRET)).toHaveCount(0);
    await expect(issueButton).toBeEnabled({ timeout: SLOW_UI_TIMEOUT_MS });

    const number = await issueFromUi(page);
    expect(number).not.toBe("");
    issuedInvoice = { id: draft.id, number };
    // Émise : catégorie figée, lecture seule, plus de sélecteur.
    await expect(page.locator("#invoice-operation-category")).toHaveCount(0);
    await expect(page.getByText("Catégorie", { exact: true })).toBeVisible();
    await expect(page.getByText(PRESTATION_SERVICES, { exact: true })).toBeVisible();
    await shotRef(page, "02-LEGAL-04", "facture-emise-categorie-lecture-seule");
    await owner.dispose();
  });

  test("D-06 : l'avoir reprend la catégorie de la facture d'origine en lecture seule", async ({ page }) => {
    const owner = await apiAs("owner");
    const res = await owner.post(`/api/invoices/${issuedInvoice.id}/credit-note`);
    expect(res.ok(), `avoir ${res.status()}`).toBe(true);
    const creditNote = (await res.json()) as { id: string; invoiceNumber: string | null; operationCategory: string };
    expect(creditNote.operationCategory).toBe("SERVICES");

    await page.goto(`/invoices/${creditNote.id}`);
    await expect(page.getByText(creditNote.invoiceNumber ?? "AV-").first()).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.locator("#invoice-operation-category")).toHaveCount(0);
    await expect(page.getByText("Catégorie", { exact: true })).toBeVisible();
    await expect(page.getByText(PRESTATION_SERVICES, { exact: true })).toBeVisible();
    await shotRef(page, "02-D-06", "avoir-categorie-heritee");
    await owner.dispose();
  });

  test("D-14 : avoir refusé (SIRET client public manquant), corrigé depuis le dialogue puis créé en un clic", async ({
    page,
  }) => {
    test.setTimeout(SCENARIO_TIMEOUT_MS);
    const owner = await apiAs("owner");
    const client = await createLegalClient(owner, { siren: PUBLIC_CLIENT_SIREN, isPublicEntity: false });
    const draft = await draftFor(owner, client.id, "Prestation avoir refusé");
    const invoice = await issueInvoice(owner, draft.id);
    // Le client devient entité publique avec un SIREN à 9 chiffres : la garde légale refuse l'avoir.
    const flip = await owner.patch(`/api/client-orgs/${client.id}`, { data: { isPublicEntity: true } });
    expect(flip.ok(), `PATCH client ${flip.status()}`).toBe(true);

    await page.goto(`/invoices/${invoice.id}`);
    await page.getByRole("button", { name: "Créer un avoir" }).click();
    const dialog = page.getByRole("alertdialog");
    await dialog.getByRole("button", { name: "Créer l'avoir", exact: true }).click();

    const refusal = dialog.getByRole("alert");
    await expect(refusal.getByText(CREDIT_NOTE_REFUSED)).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(refusal.getByText(CHECKLIST_PUBLIC_SIRET)).toBeVisible();
    await expect(refusal.getByRole("button", { name: "Modifier le client" })).toBeVisible();
    await shotRef(page, "02-D-14", "avoir-refuse-manques-legaux");
    const afterRefusal = (await (await owner.get(`/api/invoices/${invoice.id}`)).json()) as { creditNoteId: string | null };
    expect(afterRefusal.creditNoteId).toBeNull();

    await refusal.getByRole("button", { name: "Modifier le client" }).click();
    const clientDialog = page.getByRole("dialog", { name: "Modifier l'organisation" });
    await clientDialog.getByLabel("SIREN / SIRET").fill(PUBLIC_CLIENT_SIRET);
    await clientDialog.getByRole("button", { name: "Enregistrer l'organisation" }).click();
    await toastText(page, /Organisation mise à jour\./);
    await expect(clientDialog).toHaveCount(0);

    await dialog.getByRole("button", { name: "Créer l'avoir", exact: true }).click();
    await toastText(page, /^Avoir AV-\d{4}-\d{4} créé\./);
    await expect(dialog).toHaveCount(0);
    await shotRef(page, "02-D-14", "avoir-cree-apres-correction");
    const afterCreation = (await (await owner.get(`/api/invoices/${invoice.id}`)).json()) as { creditNoteId: string | null };
    expect(afterCreation.creditNoteId).not.toBeNull();
    await owner.dispose();
  });

  test("D-13 : PDF de la facture de services avec option débits, PDF d'une livraison de biens", async () => {
    const owner = await apiAs("owner");
    await savePdf(owner, issuedInvoice.id, "services-debits");

    await patchSettings(owner, { defaultOperationCategory: "GOODS" });
    const client = await createLegalClient(owner, { siren: PUBLIC_CLIENT_SIREN, isPublicEntity: false });
    const draft = await draftFor(owner, client.id, "Livraison de matériel");
    const update = await owner.patch(`/api/invoices/${draft.id}`, { data: { deliveryAddress: DELIVERY } });
    expect(update.ok(), `PATCH brouillon ${update.status()}`).toBe(true);
    const goods = await issueInvoice(owner, draft.id);
    await savePdf(owner, goods.id, "biens-livraison");
    await owner.dispose();
  });
});
