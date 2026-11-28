import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import {
  apiAs,
  availableDepositRefs,
  createDraft,
  createProject,
  getSettings,
  patchSettings,
  restoreSettings,
  uniqueTitle,
  type OrgSettings,
} from "../fixtures/composition-data";
import { seedPaidDeposit, type SeededDeposit } from "../fixtures/deposit-data";
import { mails, resetMails, seed, storageStatePath } from "../fixtures/harness";
import { shotRef } from "../fixtures/shots";

// UAT phase 03 v1.3 (DEP-01 à DEP-04, D-02 à D-06, D-19, D-20, D-22) : facture d'acompte automatique à l'encaissement,
// reprise sur le solde, refus d'avoir sur un acompte cité, identité incomplète (brouillon verrouillé, bandeau, refus
// D-22, émission en un clic, refus CR-01 du solde puis émission avec la reprise), solde entièrement couvert, solde en
// attente masqué, rendu étroit à 768 px (G-03-7). Les acomptes sont encaissés par la route pay-deposit du harnais (même chemin que le webhook). Org en
// régime normal à 20 % pour montrer les taux, réglages restaurés en afterAll (org partagée avec les autres specs).

const SLOW_UI_TIMEOUT_MS = 15_000;
const SCENARIO_TIMEOUT_MS = 120_000;
const NORMAL_20 = { vatRegime: "NORMAL", defaultVatRate: 0.2 };
const INVOICE_NUMBER = /FA-\d{4}-\d{4}/;
const CITED_DEPOSIT_REASON = "Cet acompte est déduit sur une facture : créez d'abord un avoir sur celle-ci.";
const BANNER_TITLE = /factures? d'acompte attend(ent)? d'être émises?\./;
const DEDUCT_ERROR_TOAST = /^Impossible de déduire l'acompte\. Réessayez\.$/;
const SIMULATED_SERVER_ERROR = "ERREUR-SIMULEE-DU-SERVEUR-NE-DOIT-PAS-APPARAITRE";
const HTTP_INTERNAL_ERROR = 500;
const MIN_PDF_BYTES = 1_000;
// 768 px = plus petite largeur de l'espace connecté : en dessous de `md`, l'application affiche la page « version
// mobile à venir » (MobileNotice) à la place de l'interface, il n'y a donc plus de rendu à 375 px à contrôler.
const NARROW_VIEWPORTS = [{ width: 768, height: 1_024 }] as const;
// Une ligne de texte, avec la marge d'arrondi du moteur de rendu ; deux lignes dépasseraient 2 x la hauteur de ligne.
const SINGLE_LINE_MAX_RATIO = 1.5;
const PDF_MAGIC = "%PDF";
// PDF déposés pour le contrôle visuel humain (UAT 03, test 4), dossier gitignoré.
const ARTIFACT_DIR = resolve(__dirname, "../artifacts/uat");

interface InvoiceView {
  invoiceNumber: string | null;
  status: string;
  htTotal: string | null;
  ttcTotal: string | null;
}

// Totaux renvoyés en string sans zéros de fin ("50", "60.5") : comparés en nombres.
function amounts(view: InvoiceView): { ht: number; ttc: number } {
  return { ht: Number(view.htTotal), ttc: Number(view.ttcTotal) };
}

async function invoiceView(api: APIRequestContext, invoiceId: string): Promise<InvoiceView> {
  const res = await api.get(`/api/invoices/${invoiceId}`);
  expect(res.ok(), `GET facture ${res.status()}`).toBe(true);
  return (await res.json()) as InvoiceView;
}

async function toastText(page: Page, pattern: RegExp): Promise<string> {
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: pattern }).first();
  await expect(toast).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
  return (await toast.textContent()) ?? "";
}

async function confirmIssue(page: Page, title: string): Promise<void> {
  await page.getByRole("button", { name: "Émettre la facture" }).click();
  await page.getByRole("alertdialog", { name: title }).getByRole("button", { name: "Émettre la facture" }).click();
}

async function savePdf(api: APIRequestContext, invoiceId: string, name: string): Promise<void> {
  const res = await api.get(`/api/invoices/${invoiceId}/pdf`);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("application/pdf");
  const body = await res.body();
  expect(body.length).toBeGreaterThan(MIN_PDF_BYTES);
  expect(body.subarray(0, PDF_MAGIC.length).toString("latin1")).toBe(PDF_MAGIC);
  mkdirSync(ARTIFACT_DIR, { recursive: true });
  writeFileSync(resolve(ARTIFACT_DIR, `deposit-${name}.pdf`), body);
}

function requireInvoiceId(deposit: SeededDeposit): string {
  if (!deposit.invoiceId) throw new Error("UAT 03-14 : aucune facture d'acompte créée par le harnais");
  return deposit.invoiceId;
}

// Hauteur de la boîte du lien contre la hauteur de ligne calculée : une seule ligne de texte (G-03-7, numéro insécable).
async function expectSingleLine(link: Locator): Promise<void> {
  const { height, lineHeight } = await link.evaluate((el) => {
    const style = getComputedStyle(el);
    const parsed = Number.parseFloat(style.lineHeight);
    return {
      height: el.getBoundingClientRect().height,
      lineHeight: Number.isNaN(parsed) ? Number.parseFloat(style.fontSize) * 1.2 : parsed,
    };
  });
  expect(height, `numéro sur ${Math.round(height / lineHeight)} lignes`).toBeLessThanOrEqual(lineHeight * SINGLE_LINE_MAX_RATIO);
}

async function expectNoHorizontalOverflow(block: Locator, name: string): Promise<void> {
  const { scrollWidth, clientWidth } = await block.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
  expect(scrollWidth, `${name} déborde horizontalement`).toBeLessThanOrEqual(clientWidth);
}

async function expectNumberBesideBadge(row: Locator, number: string): Promise<void> {
  await expect(row).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
  const cell = row.getByRole("cell").first();
  await expectSingleLine(cell.getByRole("link", { name: number }));
  await expect(cell.getByText("Acompte", { exact: true })).toBeVisible();
}

test.describe.configure({ mode: "serial" });

test.describe("phase 03 : factures d'acompte", () => {
  test.use({ storageState: storageStatePath("owner") });
  test.setTimeout(SCENARIO_TIMEOUT_MS);

  let before: OrgSettings;
  // Acompte du scénario 1, repris par le solde du scénario 2 puis cité au scénario 3.
  let composed: { deposit: SeededDeposit; number: string };

  test.beforeAll(async () => {
    const owner = await apiAs("owner");
    before = await getSettings(owner);
    await patchSettings(owner, NORMAL_20);
    await owner.dispose();
  });

  test.afterAll(async () => {
    const owner = await apiAs("owner");
    await restoreSettings(owner, before);
    await owner.dispose();
  });

  test("03-1 : identité complète, facture d'acompte émise, payée et envoyée au contact", async ({ page }) => {
    const owner = await apiAs("owner");
    await resetMails();
    const deposit = await seedPaidDeposit(owner);
    const invoiceId = requireInvoiceId(deposit);
    const view = await invoiceView(owner, invoiceId);
    expect(view.invoiceNumber).toMatch(INVOICE_NUMBER);
    expect(view.status).toBe("PAID");
    // 60,00 € TTC encaissés à 20 % : 50,00 € HT.
    expect(amounts(view)).toEqual({ ht: 50, ttc: 60 });
    const number = view.invoiceNumber as string;
    composed = { deposit, number };

    // D-19 : une facture d'acompte part par email au contact du deal, sans aucune action.
    const sent = (await mails()).filter((mail) => mail.resourceId === invoiceId && mail.kind === "invoice");
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toMatch(/@client-uat\.test$/);
    // G-03-6 : l'email dit que l'acompte est déjà réglé.
    expect(sent[0].subject).toMatch(/^Facture d'acompte /);
    expect(sent[0].subject).toContain(number);
    expect(sent[0].text).toContain("Aucun paiement n'est attendu.");

    await page.goto("/invoices");
    const row = page.getByRole("row", { name: new RegExp(number) });
    await expect(row).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(row.getByText("Acompte", { exact: true })).toBeVisible();
    await shotRef(page, "03-1", "liste-badge-acompte");

    await page.goto(`/invoices/${invoiceId}`);
    await expect(page.getByRole("heading", { name: `Facture d'acompte ${number}` })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByText("Payée", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Pas encore déduit sur une facture.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Créer le lien de paiement" })).toHaveCount(0);
    await shotRef(page, "03-1", "detail-acompte-paye");
    await savePdf(owner, invoiceId, "03-1-acompte-paye");
    await owner.dispose();
  });

  test("03-2 : solde composé avec l'acompte coché, reprise et totaux nets, déduit sur côté acompte", async ({ page }) => {
    const owner = await apiAs("owner");
    const { deposit, number } = composed;
    const projectId = deposit.project.id;

    await page.goto(`/invoices/new?projectId=${projectId}`);
    await expect(page.getByRole("heading", { name: "Acomptes à déduire" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    const budgetBox = page.getByRole("checkbox", { name: "Inclure les lignes du budget" });
    const depositBox = page.getByRole("checkbox", { name: `Déduire l'acompte ${number}` });
    // Case non touchée : elle suit le budget, cochée avec lui, décochée sans lui (D-09).
    await expect(depositBox).not.toBeChecked();
    await budgetBox.check();
    await expect(depositBox).toBeChecked();
    await budgetBox.uncheck();
    await expect(depositBox).not.toBeChecked();
    // Case touchée : elle garde son choix quand le budget bascule.
    await depositBox.check();
    await budgetBox.check();
    await budgetBox.uncheck();
    await expect(depositBox).toBeChecked();
    await depositBox.uncheck();
    await budgetBox.check();
    await expect(depositBox).not.toBeChecked();
    await depositBox.check();
    await shotRef(page, "03-2", "composition-acompte-coche");

    await page.getByRole("button", { name: "Créer le brouillon" }).click();
    await expect(page).toHaveURL(/\/invoices\/[0-9a-f-]{36}$/);
    await toastText(page, /Brouillon créé\./);
    const balanceId = page.url().split("/").pop() as string;

    // Brouillon : reprise verrouillée (aucun sélecteur), ligne de budget au taux modifiable, aide de recalcul.
    const reprise = page.getByRole("row", { name: /Reprise acompte/ });
    await expect(reprise).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(reprise.getByText("Acompte déduit")).toBeVisible();
    await expect(reprise.getByRole("combobox")).toHaveCount(0);
    await expect(page.getByText("Les acomptes déduits sont recalculés à chaque modification du brouillon.")).toBeVisible();
    await shotRef(page, "03-2", "brouillon-solde-reprise");

    await confirmIssue(page, "Émettre cette facture ?");
    await toastText(page, /^Facture FA-\d{4}-\d{4} émise\.$/);
    const balance = await invoiceView(owner, balanceId);
    // Budget 100,00 € HT moins la reprise de 50,00 € HT : net 50,00 € HT, 60,00 € TTC.
    expect(amounts(balance)).toEqual({ ht: 50, ttc: 60 });
    await expect(page.getByRole("row", { name: new RegExp(`Reprise acompte ${number}`) })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.locator("dd", { hasText: /50,00\s€/ }).first()).toBeVisible();
    await expect(page.locator("dd", { hasText: /60,00\s€/ })).toBeVisible();
    await shotRef(page, "03-2", "solde-emis-totaux-nets");
    await savePdf(owner, balanceId, "03-2-solde-avec-reprise");

    // Côté acompte : « Déduit sur » le solde émis.
    await page.goto(`/invoices/${requireInvoiceId(deposit)}`);
    await expect(page.getByText(/Déduit sur :/)).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByRole("link", { name: balance.invoiceNumber as string })).toBeVisible();
    await shotRef(page, "03-2", "acompte-deduit-sur");
    await owner.dispose();
  });

  test("03-3 : avoir sur l'acompte cité refusé, bouton désactivé et raison annoncée (D-20)", async ({ page }) => {
    await page.goto(`/invoices/${requireInvoiceId(composed.deposit)}`);
    const button = page.getByRole("button", { name: "Créer un avoir" });
    await expect(button).toBeDisabled({ timeout: SLOW_UI_TIMEOUT_MS });
    const wrapper = page.locator('[aria-describedby="credit-note-disabled-reason"]');
    await expect(wrapper).toHaveCount(1);
    await expect(page.locator("#credit-note-disabled-reason")).toHaveText(CITED_DEPOSIT_REASON);
    await wrapper.focus();
    await expect(page.getByRole("tooltip").first()).toContainText(CITED_DEPOSIT_REASON);
    await shotRef(page, "03-3", "avoir-acompte-cite-desactive");
  });

  test("03-4 : identité incomplète, refus D-22, acompte émis, refus CR-01 puis solde émis avec la reprise", async ({ page, browser }) => {
    const owner = await apiAs("owner");
    await resetMails();
    const deposit = await seedPaidDeposit(owner, { incompleteIdentity: true });
    const draftId = requireInvoiceId(deposit);
    const client = deposit.incompleteClient;
    if (!client) throw new Error("UAT 03-14 : client incomplet absent");
    expect((await invoiceView(owner, draftId)).invoiceNumber).toBeNull();
    // D-04 : seul l'owner est prévenu (une alerte), la facture n'est pas envoyée au client.
    const draftMails = (await mails()).filter((mail) => mail.resourceId === draftId);
    expect(draftMails.map((mail) => mail.kind)).toEqual(["deposit-draft-alert"]);
    expect(draftMails[0].to).toBe(seed().users.owner.email);

    // Solde du même projet pour un client complet : son émission se heurte au brouillon d'acompte (D-22).
    const balance = await createDraft(owner, { projectId: deposit.project.id, budgetLines: true });

    await page.goto("/invoices");
    const banner = page.getByRole("status").filter({ hasText: BANNER_TITLE });
    await expect(banner).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(banner.getByRole("link", { name: "Voir le brouillon" })).toHaveAttribute("href", `/invoices/${draftId}`);
    await shotRef(page, "03-4", "bandeau-owner");

    const memberContext = await browser.newContext({ storageState: storageStatePath("member") });
    const memberPage = await memberContext.newPage();
    await memberPage.goto("/invoices");
    await expect(memberPage.getByRole("heading", { name: "Factures", level: 1 })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(memberPage.getByRole("status").filter({ hasText: BANNER_TITLE })).toHaveCount(0);
    await memberContext.close();

    // Brouillon verrouillé : titre dédié, notice, aucune suppression, émission bloquée par la checklist légale.
    await page.goto(`/invoices/${draftId}`);
    await expect(page.getByRole("heading", { name: "Brouillon de facture d'acompte" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByText(/Brouillon verrouillé : le montant et les lignes viennent du paiement encaissé le/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Supprimer le brouillon" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Émettre la facture" })).toBeDisabled();
    await shotRef(page, "03-4", "brouillon-verrouille");

    // D-22 : émettre le solde tant que l'acompte attend sa facture ouvre le bloc de refus, dialogue maintenu.
    await page.goto(`/invoices/${balance.id}`);
    await page.getByRole("button", { name: "Émettre la facture" }).click();
    const dialog = page.getByRole("alertdialog", { name: "Émettre cette facture ?" });
    await dialog.getByRole("button", { name: "Émettre la facture" }).click();
    const refusal = dialog.getByRole("alert");
    await expect(refusal.getByText("Un acompte du projet attend sa facture.")).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    // Un solde : la phrase annonce la déduction ensuite, elle ne conduit plus à une émission sans reprise.
    await expect(
      refusal.getByText("Émettez d'abord la facture d'acompte. Vous la déduirez ensuite de ce solde avant de l'émettre."),
    ).toBeVisible();
    await expect(refusal.getByRole("link", { name: "Voir le brouillon d'acompte" })).toHaveAttribute("href", `/invoices/${draftId}`);
    await shotRef(page, "03-4", "refus-d22");
    await refusal.getByRole("link", { name: "Voir le brouillon d'acompte" }).click();
    await expect(page).toHaveURL(new RegExp(`/invoices/${draftId}$`));

    // Complétion de l'identité du client, puis émission de l'acompte en un clic.
    const patched = await owner.patch(`/api/client-orgs/${client.id}`, {
      data: { siren: "552100554", country: "FR", street: "5 rue du Client", postalCode: "69003", city: "Lyon" },
    });
    expect(patched.ok(), `PATCH client ${patched.status()}`).toBe(true);
    await page.reload();
    await expect(page.getByRole("button", { name: "Émettre la facture" })).toBeEnabled({ timeout: SLOW_UI_TIMEOUT_MS });
    await confirmIssue(page, "Émettre cette facture d'acompte ?");
    await toastText(page, /^Facture FA-\d{4}-\d{4} émise\.$/);
    expect((await invoiceView(owner, draftId)).status).toBe("PAID");

    // Bandeau disparu.
    await page.goto("/invoices");
    await expect(page.getByRole("row").first()).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByRole("status").filter({ hasText: BANNER_TITLE })).toHaveCount(0);
    await shotRef(page, "03-4", "bandeau-disparu");
    const depositNumber = (await invoiceView(owner, draftId)).invoiceNumber as string;
    expect(depositNumber).toMatch(INVOICE_NUMBER);

    // CR-01 : l'acompte est émis mais le solde, créé sans reprise, ne l'a pas déduit : l'émission est refusée avant
    // tout numéro, le dialogue reste ouvert avec l'acompte non déduit et une issue en un clic.
    await page.goto(`/invoices/${balance.id}`);
    await page.getByRole("button", { name: "Émettre la facture" }).click();
    const issueDialog = page.getByRole("alertdialog", { name: "Émettre cette facture ?" });
    await issueDialog.getByRole("button", { name: "Émettre la facture" }).click();
    const undeducted = issueDialog.getByRole("alert");
    await expect(undeducted.getByText("Un acompte du projet n'est pas déduit de ce solde.")).toBeVisible({
      timeout: SLOW_UI_TIMEOUT_MS,
    });
    await expect(undeducted.getByText("Le client l'a déjà payé : déduisez-le de ce solde avant d'émettre.")).toBeVisible();
    await expect(undeducted.getByText(new RegExp(`^Acompte ${depositNumber} · `))).toBeVisible();
    expect((await invoiceView(owner, balance.id)).invoiceNumber).toBeNull();
    await shotRef(page, "03-4", "refus-acompte-non-deduit");

    // WR-05 : le premier PATCH de déduction est retenu, puis relâché en 500. Attente : bouton « Déduction… » et
    // « Émettre la facture » désactivés. Échec non 409 : toast générique, bloc ouvert, bouton actif, aucun texte du serveur.
    const balanceUrl = new RegExp(`/api/invoices/${balance.id}$`);
    let releasePatch: () => void = () => undefined;
    const patchHeld = new Promise<void>((resolveHeld) => {
      releasePatch = resolveHeld;
    });
    let isFirstPatch = true;
    await page.route(balanceUrl, async (route) => {
      if (route.request().method() !== "PATCH" || !isFirstPatch) {
        await route.continue();
        return;
      }
      isFirstPatch = false;
      await patchHeld;
      await route.fulfill({
        status: HTTP_INTERNAL_ERROR,
        contentType: "application/json",
        body: JSON.stringify({ message: SIMULATED_SERVER_ERROR }),
      });
    });
    // Le finally libère le PATCH retenu et retire la route même si une assertion échoue : sans lui, la route
    // retenue ferait pendre le test sériel suivant (03 IN-11). releasePatch est idempotent (promesse déjà résolue).
    try {
      await undeducted.getByRole("button", { name: "Déduire de cette facture" }).click();
      await expect(undeducted.getByRole("button", { name: "Déduction…" })).toBeDisabled({ timeout: SLOW_UI_TIMEOUT_MS });
      await expect(issueDialog.getByRole("button", { name: "Émettre la facture" })).toBeDisabled();
      releasePatch();
      await toastText(page, DEDUCT_ERROR_TOAST);
      await expect(undeducted.getByRole("button", { name: "Déduire de cette facture" })).toBeEnabled({
        timeout: SLOW_UI_TIMEOUT_MS,
      });
      await expect(issueDialog.getByRole("button", { name: "Émettre la facture" })).toBeEnabled();
      await expect(page.getByText(SIMULATED_SERVER_ERROR)).toHaveCount(0);
      await shotRef(page, "03-4", "deduction-en-echec");
    } finally {
      releasePatch();
      await page.unroute(balanceUrl);
    }

    // La déduction ajoute la reprise, ferme le dialogue et n'émet rien : l'owner voit le net avant de numéroter.
    await undeducted.getByRole("button", { name: "Déduire de cette facture" }).click();
    await toastText(page, /^Acompte déduit\. Vérifiez le net à payer, puis émettez la facture\.$/);
    await expect(page.getByRole("row", { name: new RegExp(`Reprise acompte ${depositNumber}`) })).toBeVisible({
      timeout: SLOW_UI_TIMEOUT_MS,
    });
    await expect(issueDialog).toHaveCount(0);
    expect((await invoiceView(owner, balance.id)).invoiceNumber).toBeNull();

    await confirmIssue(page, "Émettre cette facture ?");
    await toastText(page, /^Facture FA-\d{4}-\d{4} émise\.$/);
    const issued = await invoiceView(owner, balance.id);
    expect(issued.invoiceNumber).toMatch(INVOICE_NUMBER);
    // Budget 100,00 € HT moins l'acompte de 50,00 € HT (60,00 € TTC encaissés à 20 %) : net 50,00 € HT, 60,00 € TTC.
    expect(amounts(issued)).toEqual({ ht: 50, ttc: 60 });
    await expect(page.getByRole("row", { name: new RegExp(`Reprise acompte ${depositNumber}`) })).toBeVisible({
      timeout: SLOW_UI_TIMEOUT_MS,
    });
    await shotRef(page, "03-4", "solde-emis-avec-reprise");
    await savePdf(owner, balance.id, "03-4-solde-apres-deduction");
    await owner.dispose();
  });

  test("03-5 : solde entièrement couvert par l'acompte, payé d'office, sans lien de paiement", async ({ page }) => {
    const owner = await apiAs("owner");
    // 120,00 € TTC à 20 % : 100,00 € HT, la totalité du budget.
    const deposit = await seedPaidDeposit(owner, { amountCents: 12_000 });
    const depositNumber = (await invoiceView(owner, requireInvoiceId(deposit))).invoiceNumber as string;
    const refs = await availableDepositRefs(owner, deposit.project.id);
    expect(refs).toHaveLength(1);
    const balance = await createDraft(owner, { projectId: deposit.project.id, budgetLines: true, depositRefs: refs });

    await page.goto(`/invoices/${balance.id}`);
    await expect(page.getByRole("row", { name: new RegExp(`Reprise acompte ${depositNumber}`) })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await confirmIssue(page, "Émettre cette facture ?");
    await toastText(page, /^Facture FA-\d{4}-\d{4} émise\.$/);
    await expect(page.getByText("Entièrement couvert par les acomptes déduits.")).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByText("Payée", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("En retard", { exact: true })).toHaveCount(0);
    // G-03-7 (D-11) : rien n'était dû, donc ni relance ni « déjà payée » ; la mention dit pourquoi.
    await expect(page.getByText(/Payée le \d{2}\/\d{2}\/\d{4} · Couverte par les acomptes/)).toBeVisible();
    await expect(page.getByText("Aucune relance enregistrée.")).toHaveCount(0);
    await expect(page.getByText("Facture déjà payée.")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Créer le lien de paiement" })).toHaveCount(0);
    await shotRef(page, "03-5", "solde-entierement-couvert");
    const view = await invoiceView(owner, balance.id);
    expect(view.status).toBe("PAID");
    expect(amounts(view).ttc).toBe(0);
    await savePdf(owner, balance.id, "03-5-solde-entierement-couvert");
    await owner.dispose();
  });

  test("03-6 : solde en attente absent de la fiche projet, acompte payé visible (D-17)", async ({ page }) => {
    const owner = await apiAs("owner");
    const project = await createProject(owner, {
      title: uniqueTitle("Paiements masqués"),
      budgetUnitPrice: 100,
      deposits: [
        { kind: "DEPOSIT", amountCents: 3_000 },
        { kind: "BALANCE", amountCents: 5_000, status: "PENDING" },
      ],
    });
    await page.goto(`/projects/${project.id}`);
    await expect(page.getByRole("heading", { name: "Paiements", exact: true })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    const payments = page.locator("section").filter({ has: page.getByRole("heading", { name: "Paiements", exact: true }) });
    await expect(payments.getByText(/^Acompte · 30,00\s€$/)).toBeVisible();
    await expect(payments.getByText("Payé", { exact: true })).toBeVisible();
    // Le Payment DEPOSIT en attente créé à la signature reste affiché ; seul le BALANCE en attente est masqué.
    await expect(payments.getByText(/Solde/)).toHaveCount(0);
    await shotRef(page, "03-6", "paiements-solde-masque");
    await owner.dispose();
  });

  test("03-7 : rendu étroit (768 px), numéro d'acompte sur une ligne, blocs sans débordement", async ({ page }) => {
    const owner = await apiAs("owner");
    const deposit = await seedPaidDeposit(owner);
    const invoiceId = requireInvoiceId(deposit);
    const number = (await invoiceView(owner, invoiceId)).invoiceNumber as string;

    for (const viewport of NARROW_VIEWPORTS) {
      await page.setViewportSize(viewport);
      const width = String(viewport.width);

      await page.goto("/invoices");
      await expectNumberBesideBadge(page.getByRole("row", { name: new RegExp(number) }), number);
      await shotRef(page, "03-7", `liste-${width}`);

      await page.goto(`/projects/${deposit.project.id}`);
      await expectNumberBesideBadge(page.getByRole("row", { name: new RegExp(number) }), number);
      await shotRef(page, "03-7", `fiche-projet-${width}`);

      await page.goto(`/invoices/new?projectId=${deposit.project.id}`);
      const depositsHeading = page.getByRole("heading", { name: "Acomptes à déduire" });
      await expect(depositsHeading).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
      await expectNoHorizontalOverflow(page.locator("section").filter({ has: depositsHeading }), "section Acomptes à déduire");
      await shotRef(page, "03-7", `composition-${width}`);

      await page.goto(`/invoices/${invoiceId}`);
      await expect(page.getByRole("heading", { name: `Facture d'acompte ${number}` })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
      const headerCard = page.locator("section").filter({ has: page.getByText("Date d'émission", { exact: true }) });
      await expectNoHorizontalOverflow(headerCard, "carte d'en-tête de l'acompte");
      await shotRef(page, "03-7", `detail-acompte-${width}`);
    }
    await owner.dispose();
  });
});
